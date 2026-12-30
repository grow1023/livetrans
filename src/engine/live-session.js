import { arrayBufferToBase64 } from '../audio/resampler.js';
import {
  buildAudioEndMessage,
  buildAudioMessage,
  buildTextTurnMessage,
  decodeServerMessage,
} from './protocol.js';
import { buildSetupPayload, resolveRoute } from './model-router.js';

const FATAL_CLOSE_CODES = new Set([1007, 1008]);
const MAX_QUEUE = 150;
const MAX_UNSENT_CHARS = 220_000; // about 5 s of speech as base64, more than what a new connection got at once

export const DEFAULT_RECONNECT_TIMINGS = {
  softReconnectMs: 510_000, // 8m 30s
  hardReconnectMs: 585_000, // 9m 45s
  vadSilenceMs: 1_000, // 1.0s continuous silence
  silenceRmsThreshold: 0.01,
  drainMs: 8_000,
  connectTimeoutMs: 15_000,
};

export function resolveReconnectTimings(overrides = {}, env = {}) {
  const testSecRaw =
    overrides.testReconnectSec ??
    env.VITE_RECONNECT_TEST_SEC ??
    (typeof import.meta !== 'undefined' ? import.meta.env?.VITE_RECONNECT_TEST_SEC : undefined) ??
    (typeof process !== 'undefined' ? process.env?.VITE_RECONNECT_TEST_SEC : undefined);

  const testSec = Number(testSecRaw);
  if (Number.isFinite(testSec) && testSec > 0) {
    const softReconnectMs = Math.round(testSec * 1000);
    const hardReconnectMs = softReconnectMs + Math.min(75_000, Math.max(5_000, Math.round(softReconnectMs * 0.25)));
    return {
      ...DEFAULT_RECONNECT_TIMINGS,
      ...overrides,
      softReconnectMs,
      hardReconnectMs,
    };
  }
  return {
    ...DEFAULT_RECONNECT_TIMINGS,
    ...overrides,
  };
}

const CLOSE_REASONS = {
  1006: 'Connection lost',
  1007: 'Setup rejected by Gemini',
  1008: 'Access denied',
  1011: 'Gemini internal error',
};

export function describeClose(code, reason) {
  return `${CLOSE_REASONS[code] ?? 'Connection closed'} (${code}${reason ? `: ${reason}` : ''})`;
}

let connectionSeq = 0;

export class LiveConnection extends EventTarget {
  constructor(url, setupPayload, { timeoutMs = 15_000, WebSocketImpl = globalThis.WebSocket } = {}) {
    super();
    this.id = ++connectionSeq;
    this.url = url;
    this.setupPayload = setupPayload;
    this.timeoutMs = timeoutMs;
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.ready = false;
    this.leastUnsent = Infinity;
  }

  get isOpen() {
    return this.ready && this.ws?.readyState === 1;
  }

  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve();
      };
      const timer = setTimeout(() => {
        settle(new Error('Gemini Live setup handshake timed out'));
        this.close();
      }, this.timeoutMs);

      const ws = new this.WebSocketImpl(this.url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify(this.setupPayload));
      };

      ws.onmessage = async (event) => {
        const message = await decodeServerMessage(event.data);
        if (!message) return;
        if (this.ready) {
          this.dispatchEvent(new CustomEvent('message', { detail: message }));
        } else if (message.setupComplete) {
          this.ready = true;
          settle();
        }
      };

      ws.onerror = () => {
        /* handled by onclose */
      };

      ws.onclose = (event) => {
        const code = event?.code ?? 1006;
        const reason = event?.reason ?? '';
        if (!this.ready) {
          settle(
            Object.assign(new Error(describeClose(code, reason)), {
              code,
              fatal: FATAL_CLOSE_CODES.has(code),
            }),
          );
        }
        this.dispatchEvent(new CustomEvent('close', { detail: { code, reason } }));
      };
    });
  }

  send(message) {
    if (!this.isOpen) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  /** Speech only piles up. The queue of a reconnect, up to 15 s, is still going out on a socket that works. */
  stalls() {
    const unsent = this.ws?.bufferedAmount || 0;
    this.leastUnsent = Math.min(this.leastUnsent, unsent);
    return unsent - this.leastUnsent > MAX_UNSENT_CHARS;
  }

  close(code = 1000) {
    if (this.ws && this.ws.readyState <= 1) {
      this.ws.close(code);
    }
  }
}

export class LiveSession extends EventTarget {
  constructor({
    getUrl,
    getConfigSnapshot,
    buildSetup = (snap) => ({ setup: buildSetupPayload(snap).setup }),
    WebSocketImpl = globalThis.WebSocket,
    timings = {},
  }) {
    super();
    this.getUrl = getUrl;
    this.getConfigSnapshot = getConfigSnapshot;
    this.buildSetup = buildSetup;
    this.WebSocketImpl = WebSocketImpl;
    this.timings = resolveReconnectTimings(timings);

    this.state = 'DISCONNECTED';
    this.stopped = true;
    this.active = null;
    this.connecting = false;
    this.stale = false; // the settings changed while a connection was opening
    this.pendingConnect = null;
    this.handoffLock = false;
    this.fallbackActive = false;
    this.pendingSnapshot = null;
    this.silenceAccumMs = 0;
    this.sessionOpenedAt = 0;
    this.queue = [];
    this.timers = new Map();
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setState(state, message = '') {
    this.state = state;
    this.emit('status', { state, message });
  }

  _setTimer(name, ms, fn) {
    this._clearTimer(name);
    this.timers.set(
      name,
      setTimeout(() => {
        this.timers.delete(name);
        fn();
      }, ms),
    );
  }

  _clearTimer(name) {
    if (this.timers.has(name)) {
      clearTimeout(this.timers.get(name));
      this.timers.delete(name);
    }
  }

  _clearAllTimers() {
    for (const key of [...this.timers.keys()]) {
      this._clearTimer(key);
    }
  }

  async start() {
    if (!this.stopped) return this.pendingConnect;
    if (this.connecting) this.stale = true; // stopped and started again: the old settings may be wrong
    this.stopped = false;
    this.handoffLock = false;
    this.pendingSnapshot = null;
    this.silenceAccumMs = 0;
    await this.connect();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this._clearAllTimers();
    this.handoffLock = false;
    this.pendingSnapshot = null;
    this.silenceAccumMs = 0;
    if (this.active) {
      this._retireConnection(this.active, Math.min(1500, this.timings.drainMs));
    }
    this.active = null;
    this.queue = [];
    this.setState('DISCONNECTED');
  }

  async restart() {
    if (this.stopped) return;
    this._clearAllTimers();
    this.fallbackActive = false;
    this.pendingSnapshot = null;
    this.silenceAccumMs = 0;
    this.queue = [];
    if (this.connecting) {
      this.stale = true;
      return this.pendingConnect;
    }
    const prev = this.active;
    this.active = null;
    if (prev) {
      prev._discardedOnRestart = true;
      this._retireConnection(prev, Math.min(1500, this.timings.drainMs));
    }
    await this.connect();
  }

  _retireConnection(conn, drainMs = this.timings.drainMs) {
    conn.send(buildAudioEndMessage());
    setTimeout(() => conn.close(1000), drainMs);
  }

  endUtterance() {
    if (this.active) {
      return this.active.send(buildAudioEndMessage());
    }
    return false;
  }

  sendText(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed || this.stopped || !this.active) return false;
    return this.active.send(buildTextTurnMessage(trimmed));
  }

  pushAudio(pcmBuffer, rms = 1, durationMs = 100) {
    if (this.stopped) return false;
    const data = arrayBufferToBase64(pcmBuffer);

    if (this.state === 'PENDING_RECONNECT' && !this.handoffLock) {
      if (rms < this.timings.silenceRmsThreshold) {
        this.silenceAccumMs += durationMs;
        if (this.silenceAccumMs >= this.timings.vadSilenceMs) {
          void this._performHandoff('vad-silence');
        }
      } else {
        this.silenceAccumMs = 0;
      }
    }

    if (this.state !== 'RECONNECTING' && this.active?.stalls()) this._dropDeadConnection();

    if (this.state !== 'RECONNECTING' && this.active && this.active.send(buildAudioMessage(data))) {
      this.emit('audio-sent', { connId: this.active.id, ms: durationMs, rms });
      return true;
    }

    this.queue.push(data);
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
    return true;
  }

  /** In a tunnel the socket stays open and only collects speech. Its own close event comes minutes later. */
  _dropDeadConnection() {
    const conn = this.active;
    this.active = null;
    this.pendingSnapshot = null;
    this._clearAllTimers();
    conn.close(1000);
    this.setState('ERROR', describeClose(1006, ''));
  }

  _cloneSnapshot() {
    const snap = this.getConfigSnapshot ? this.getConfigSnapshot() : {};
    const cloned = typeof structuredClone === 'function' ? structuredClone(snap) : JSON.parse(JSON.stringify(snap));
    if (this.fallbackActive) cloned.forceFallback = true;
    return cloned;
  }

  _scheduleRotationTimers() {
    this.sessionOpenedAt = Date.now();
    this._setTimer('softReconnect', this.timings.softReconnectMs, () => {
      this.enterPendingReconnect('soft-timer');
    });
  }

  enterPendingReconnect(reason = 'soft-timer') {
    if (this.stopped || this.handoffLock || this.state !== 'CONNECTED') return;
    this.pendingSnapshot = this._cloneSnapshot();
    this.silenceAccumMs = 0;
    this.setState('PENDING_RECONNECT', reason);

    const remainingHardMs = Math.max(
      100,
      this.timings.hardReconnectMs - (Date.now() - this.sessionOpenedAt),
    );
    this._setTimer('hardReconnect', remainingHardMs, () => {
      void this._performHandoff('hard-timeout');
    });
  }

  async _openConnectionWithFallback(snapshot) {
    const route = resolveRoute(snapshot);
    try {
      return await this._openConnection(snapshot);
    } catch (err) {
      if (err?.code === 1007 && route.fallbackModel && !snapshot.forceFallback) {
        this.fallbackActive = true;
        this.emit('model-fallback', {
          from: route.model,
          to: route.fallbackModel,
          reason: err.message,
        });
        return await this._openConnection({ ...snapshot, forceFallback: true });
      }
      throw err;
    }
  }

  async _performHandoff(reason) {
    if (this.stopped || this.handoffLock) return;
    if (this.state !== 'PENDING_RECONNECT' && this.state !== 'CONNECTED') return;
    this.handoffLock = true;
    this._clearTimer('softReconnect');
    this._clearTimer('hardReconnect');

    const snapshot = this.pendingSnapshot || this._cloneSnapshot();
    this.setState('RECONNECTING', reason);

    const oldConn = this.active;
    try {
      const nextConn = await this._openConnectionWithFallback(snapshot);
      if (this.stopped) {
        nextConn.close(1000);
        return;
      }
      this.active = nextConn;
      this.pendingSnapshot = null;
      this.silenceAccumMs = 0;

      const queued = this.queue;
      this.queue = [];
      for (const b64 of queued) {
        nextConn.send(buildAudioMessage(b64));
      }

      this.setState('CONNECTED', nextConn.setupPayload.setup?.model || '');
      this._scheduleRotationTimers();
      this.emit('handoff', {
        reason,
        snapshot,
        oldConnId: oldConn?.id ?? null,
        newConnId: nextConn.id,
      });

      if (oldConn) {
        this._retireConnection(oldConn, this.timings.drainMs);
      }
    } catch (err) {
      if (this.stopped) return;
      if (oldConn && oldConn.isOpen) {
        this.pendingSnapshot = snapshot;
        this.setState('PENDING_RECONNECT', 'handoff-retry');
        this._setTimer('hardReconnect', 2000, () => void this._performHandoff('retry-timeout'));
      } else {
        this.active = null;
        this.setState('ERROR', err?.message || 'Reconnect failed');
      }
    } finally {
      this.handoffLock = false;
    }
  }

  async _openConnection(snapshot) {
    const url = await this.getUrl();
    const setupPayload = this.buildSetup(snapshot);
    const conn = new LiveConnection(url, setupPayload, {
      timeoutMs: this.timings.connectTimeoutMs,
      WebSocketImpl: this.WebSocketImpl,
    });
    conn.addEventListener('message', (e) => this._onMessage(conn, e.detail));
    conn.addEventListener('close', (e) => this._onClose(conn, e.detail));
    await conn.open();
    return conn;
  }

  /** Every caller waits for the same attempt. */
  connect() {
    if (this.connecting) return this.pendingConnect;
    if (this.stopped || this.active) return Promise.resolve();
    this.pendingConnect = this._connect();
    return this.pendingConnect;
  }

  async _connect() {
    this.connecting = true;
    this.setState('CONNECTING');
    try {
      let conn = null;
      do {
        conn?.close(1000);
        this.stale = false;
        conn = await this._openConnectionWithFallback(this._cloneSnapshot());
      } while (this.stale && !this.stopped);
      if (this.stopped) {
        conn.close(1000);
        return;
      }
      this.active = conn;
      const queued = this.queue;
      this.queue = [];
      for (const b64 of queued) {
        conn.send(buildAudioMessage(b64));
      }
      this.setState('CONNECTED', conn.setupPayload.setup?.model || '');
      this._scheduleRotationTimers();
    } catch (err) {
      if (!this.stopped) {
        this.setState('ERROR', err?.message || 'Connection failed');
      }
    } finally {
      this.connecting = false;
      this.stale = false;
      this.pendingConnect = null;
    }
  }

  _onMessage(conn, message) {
    if (conn._discardedOnRestart) return;
    const connId = conn.id;
    const sc = message.serverContent;
    if (sc) {
      if (sc.inputTranscription) {
        if (sc.inputTranscription.text) {
          this.emit('transcript', {
            connId,
            kind: 'input',
            text: sc.inputTranscription.text,
            lang: sc.inputTranscription.languageCode ?? '',
            finished: Boolean(sc.inputTranscription.finished),
          });
        } else if (sc.inputTranscription.finished || Boolean(sc.inputTranscription.languageCode)) {
          this.emit('transcript', {
            connId,
            kind: 'input',
            text: '',
            lang: sc.inputTranscription.languageCode ?? '',
            finished: true,
            boundary: true,
          });
        }
      }
      if (sc.interimInputTranscription?.text) {
        this.emit('transcript', {
          connId,
          kind: 'interim',
          text: sc.interimInputTranscription.text,
          lang: sc.interimInputTranscription.languageCode ?? '',
          finished: false,
        });
      }
      if (sc.outputTranscription) {
        if (sc.outputTranscription.text) {
          this.emit('transcript', {
            connId,
            kind: 'output',
            text: sc.outputTranscription.text,
            lang: sc.outputTranscription.languageCode ?? '',
            finished: Boolean(sc.outputTranscription.finished),
          });
        } else if (sc.outputTranscription.finished || Boolean(sc.outputTranscription.languageCode)) {
          this.emit('transcript', {
            connId,
            kind: 'output',
            text: '',
            lang: sc.outputTranscription.languageCode ?? '',
            finished: true,
            boundary: true,
          });
        }
      }
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) {
          this.emit('audio', {
            connId,
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
          });
        }
      }
      if (sc.interrupted) this.emit('interrupted', { connId });
      if (sc.turnComplete) this.emit('turn', { connId });
    }
    if (message.usageMetadata) {
      this.emit('usage', { connId, usageMetadata: message.usageMetadata });
    }
    if (message.goAway && conn === this.active) {
      this.emit('goAway', { connId, timeLeft: message.goAway.timeLeft || '' });
      this.enterPendingReconnect('goAway');
    }
  }

  _onClose(conn, { code, reason }) {
    this.emit('closed', { connId: conn.id, code, reason });
    if (this.stopped || conn !== this.active) return;
    if (this.handoffLock) return;
    this.active = null;
    this._clearAllTimers();
    this.setState('ERROR', describeClose(code, reason));
  }
}
