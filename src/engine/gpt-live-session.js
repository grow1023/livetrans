import { getSavedOpenAiKey } from './auth.js';
import { GPT_LIVE_AUDIO_USD_PER_MIN, GPT_LIVE_VIDEO_USD_PER_MIN } from './cost-tracker.js';
import { parseGptLiveEvent } from './gpt-live-events.js';
import { GPT_LIVE_MODEL, buildGptLiveInstruction, paceLine } from './protocol.js';

export { parseGptLiveEvent };

export const GPT_LIVE_VOICES = [
  'marin',
  'cedar',
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
];
export const DEFAULT_GPT_VOICE = 'marin';
export const SPEECH_EAGERNESS_OPTIONS = ['low', 'medium', 'high'];

const INPUT_FINALIZE_MS = 950;
const OUTPUT_FINALIZE_MS = 1100;
const CONNECT_LIMIT_MS = 25_000; // the server alone may wait 8 s for the rates and 15 s for OpenAI
const LOST_MS = 6000; // a phone that changes its network often recovers before this
const MIC_MUTE_MS = 3000;
const IDLE_PAUSED_MS = 180_000;
const IDLE_LISTENING_MS = 600_000; // a meal or a walk has silences of some minutes
// Without a limit the browser may send full HD at 2.5 Mbit/s over a roaming SIM. Text stays readable at 720p.
const VIDEO_ENCODING = { maxBitrate: 700_000, maxFramerate: 5, scaleResolutionDownBy: 1.5 };

/**
 * WebRTC adapter for OpenAI `gpt-live-1.2` full-duplex voice + live camera video.
 * Emits the same core events as `LiveSession` (`status`, `transcript`, `turn`,
 * `interrupted`, `flat-cost`, `mic-level`, `camera-change`), and:
 * - `mic-lost` {ended}: another app or an unplugged headset took the microphone. `mic-back`: it is heard again.
 * - `sound-blocked`: the browser wants a tap before it plays the voice. Call `resumeMedia()` in that tap.
 * - `idle` {paused}: nobody has said anything for minutes, but the session still costs money.
 */
export class GptLiveSession extends EventTarget {
  constructor({
    getConfigSnapshot,
    onToolCall = null,
    keepCamera = false,
    fetchImpl = (...args) => fetch(...args),
  } = {}) {
    super();
    /** async (name, args) => string. Runs a tool that the delegated model asked for. */
    this.onToolCall = onToolCall;
    this.pendingCalls = [];
    /** The camera is also used without a call, so the start and the end of a call leave it alone. */
    this.keepCamera = keepCamera;
    this.getConfigSnapshot = getConfigSnapshot;
    this.fetchImpl = fetchImpl;

    this.state = 'DISCONNECTED';
    this.stopped = true;
    this.cameraEnabled = false;
    this.cameraTold = false; // what the model was told last
    this.videoHeld = false; // the screen shows a still photo, so the live picture is not sent
    this.facingMode = 'environment';
    this.listen = true; // false: opened for typed text
    this.silent = false; // typed text goes on without a microphone
    this.micMuted = false;
    this.outputMuted = false;
    this.playbackRate = 1.0;
    this.rateTold = 1.0;
    this.sinkId = '';

    this.pc = null;
    this.dc = null;
    this.request = null;
    this.localAudioStream = null;
    this.micDeviceId = '';
    this.localVideoStream = null;
    this.videoSender = null;
    this.remoteAudioEl = null;
    this.meterCtx = null;
    this.meterTimer = null;
    this.costTimer = null;
    this.connectTimer = null;
    this.lostTimer = null;
    this.muteTimer = null;
    this.lastActivity = 0;
    this.inputFinalizeTimer = null;
    this.outputFinalizeTimer = null;
    this.sessionModel = GPT_LIVE_MODEL;
    this.attempt = 0;
    this.cameraTurn = 0;
  }

  emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setState(state, message = '') {
    if (state !== 'CONNECTING') clearTimeout(this.connectTimer);
    this.state = state;
    this.emit('status', { state, message });
  }

  _clearTimers() {
    clearInterval(this.costTimer);
    clearTimeout(this.connectTimer);
    clearTimeout(this.lostTimer);
    clearTimeout(this.inputFinalizeTimer);
    clearTimeout(this.outputFinalizeTimer);
    this.costTimer = null;
    this.inputFinalizeTimer = null;
    this.outputFinalizeTimer = null;
  }

  /** The session says it is connected, but nothing can arrive now. Restart it when the network is back. */
  get isCutOff() {
    return !this.stopped && this.state === 'CONNECTED' && Boolean(this.pc) && this.pc.connectionState !== 'connected';
  }

  /** The phone took the microphone away and has not given it back. */
  get micLost() {
    const track = this.localAudioStream?.getAudioTracks()[0];
    return Boolean(track) && (track.readyState === 'ended' || Boolean(track.muted));
  }

  _ensureAudioEl() {
    if (this.remoteAudioEl) return this.remoteAudioEl;
    if (typeof document === 'undefined') return null;
    const el = document.createElement('audio');
    el.autoplay = true;
    el.playsInline = true;
    el.muted = this.outputMuted;
    this.remoteAudioEl = el;
    return el;
  }

  setMicMuted(muted) {
    this.micMuted = Boolean(muted);
    this.lastActivity = Date.now();
    this.localAudioStream?.getAudioTracks().forEach((t) => {
      t.enabled = !this.micMuted;
    });
  }

  setOutputMuted(muted) {
    this.outputMuted = Boolean(muted);
    if (this.remoteAudioEl) this.remoteAudioEl.muted = this.outputMuted;
  }

  /** A browser cannot change the speed of a live stream, so the model is asked to speak slower or faster. */
  setPlaybackRate(rate) {
    const n = Number(rate);
    const next = Number.isFinite(n) && n >= 0.5 && n <= 2.0 ? n : 1.0;
    if (next !== this.playbackRate) {
      this.playbackRate = next;
      this._tellRate();
    }
    return this.playbackRate;
  }

  _tellRate() {
    // Not an instruction: the model would answer that aloud.
    if (this.sendContext(paceLine(this.playbackRate))) this.rateTold = this.playbackRate;
  }

  /**
   * After a call, the lock screen or another app: starts the voice and the meter again.
   * @returns {Promise<boolean>} false when the browser wants a tap first
   */
  async resumeMedia() {
    if (this.stopped) return true;
    if (this.meterCtx && !['running', 'closed'].includes(this.meterCtx.state)) void this.meterCtx.resume().catch(() => {});
    if (!this.remoteAudioEl?.srcObject || !this.remoteAudioEl.paused) return true;
    return this._playVoice();
  }

  async _playVoice() {
    try {
      await this.remoteAudioEl.play?.();
      return true;
    } catch (err) {
      return err?.name !== 'NotAllowedError'; // anything else is a play() that a newer one replaced
    }
  }

  async setOutputDevice(sinkId = '') {
    this.sinkId = sinkId;
    if (this.remoteAudioEl?.setSinkId && (sinkId || this.remoteAudioEl.sinkId)) { // '' goes back to the default speaker
      await this.remoteAudioEl.setSinkId(sinkId).catch(() => {});
    }
  }

  /** Turns the camera on or off. The running session keeps its memory: only the video track changes. */
  async setCameraEnabled(enabled) {
    if (Boolean(enabled) === this.cameraEnabled) {
      this.cameraTurn += 1; // an older request that still waits for the browser loses
      return;
    }
    const { attempt } = this;
    const turn = ++this.cameraTurn;
    if (enabled) {
      const stream = await this._openCamera();
      if (turn !== this.cameraTurn || (!this.keepCamera && attempt !== this.attempt)) {
        stream.getTracks().forEach((t) => t.stop()); // it was switched off while the browser asked
        return;
      }
      this.localVideoStream = stream;
    } else {
      this._stopVideoTracks();
    }
    this.cameraEnabled = Boolean(enabled);
    this.videoHeld = false;
    await this._sendVideoTrack();
    this._emitCamera();
    this._tellCamera();
  }

  _tellCamera() {
    const { cameraEnabled } = this;
    const text = cameraEnabled ? 'The camera is now on.' : 'The camera is now off. You cannot see anything.';
    if (this.sendContext(text)) this.cameraTold = cameraEnabled;
  }

  /** While the screen shows a still photo, the live picture of the table or the street is not sent. The camera stays open. */
  async setVideoHeld(held) {
    if (Boolean(held) === this.videoHeld) return;
    this.videoHeld = Boolean(held);
    await this._sendVideoTrack();
    if (held) this._tellHeld();
    else this.sendContext('The live camera view is back.');
  }

  _tellHeld() {
    this.sendContext('The traveler holds a still photo on the screen. It is not in the live view. Use read_photo to see it.');
  }

  /** Goes back to the first camera when the other one does not open. */
  async flipCamera() {
    const now = this.facingMode;
    const other = now === 'environment' ? 'user' : 'environment';
    if (this.cameraEnabled) await this._reopenCamera([other, now]);
    else this.facingMode = other;
    return this.facingMode;
  }

  /** A phone ends or mutes the camera while another app is open. Opens it again on the way back. */
  async reviveCamera() {
    const track = this.localVideoStream?.getVideoTracks()[0];
    if (!this.cameraEnabled || this.videoHeld || (track?.readyState === 'live' && !track.muted)) return;
    await this._reopenCamera();
  }

  /** Opens the first camera of the list that works. */
  async _reopenCamera(facingModes = [this.facingMode]) {
    const turn = ++this.cameraTurn;
    this._stopVideoTracks(); // a phone cannot open both cameras at once
    let stream = null;
    let failure = null;
    for (const mode of facingModes) {
      this.facingMode = mode;
      try {
        stream = await this._openCamera();
      } catch (err) {
        failure = err;
      }
      if (turn !== this.cameraTurn || !this.cameraEnabled) {
        stream?.getTracks().forEach((t) => t.stop()); // it was switched off while the browser opened it
        return;
      }
      if (stream) break;
    }
    this.localVideoStream = stream;
    this.cameraEnabled = Boolean(stream);
    this.videoHeld = false;
    await this._sendVideoTrack();
    this._emitCamera();
    if (stream) return;
    this._tellCamera();
    throw failure;
  }

  async _openCamera() {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: this.facingMode },
        width: { ideal: 1920 }, // sharp enough for a photo of a menu; WebRTC scales the live video itself
        height: { ideal: 1080 },
      },
    });
    const track = stream.getVideoTracks()[0];
    if (track?.getCapabilities?.().focusMode?.includes('continuous')) {
      void track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    }
    // While the page is hidden nothing can open a camera. The page calls reviveCamera() on the way back.
    track?.addEventListener?.('ended', () => {
      if (stream !== this.localVideoStream || document.visibilityState !== 'visible') return;
      this.reviveCamera().catch((err) => this.emit('camera-failed', err));
    });
    return stream;
  }

  async _sendVideoTrack() {
    const sends = this.cameraEnabled && !this.videoHeld;
    await this.videoSender?.replaceTrack((sends && this.localVideoStream?.getVideoTracks()[0]) || null);
  }

  _emitCamera() {
    this.emit('camera-change', { enabled: this.cameraEnabled, stream: this.localVideoStream, facingMode: this.facingMode });
  }

  _stopVideoTracks() {
    this.localVideoStream?.getTracks().forEach((t) => t.stop());
    this.localVideoStream = null;
  }

  _stopMediaAndPeer({ keepMic = false } = {}) {
    this._clearTimers();
    this.request?.abort();
    this.request = null;
    if (this.dc) this.dc.onclose = null; // our own close is no lost connection
    try {
      this.dc?.close();
    } catch {}
    try {
      this.pc?.close();
    } catch {}
    this.dc = null;
    this.pc = null;
    this.videoSender = null;
    this.pendingCalls = [];
    if (!keepMic) this._closeMic();
    if (!this.keepCamera) this._stopVideoTracks();
    if (this.remoteAudioEl) {
      this.remoteAudioEl.srcObject = null;
    }
  }

  _closeMic() {
    clearInterval(this.meterTimer);
    clearTimeout(this.muteTimer);
    this.meterTimer = null;
    this.localAudioStream?.getTracks().forEach((t) => t.stop());
    this.localAudioStream = null;
    this.silent = false;
    if (this.meterCtx) {
      void this.meterCtx.close().catch(() => {});
      this.meterCtx = null;
    }
  }

  async _openMic(deviceId, attempt) {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      if (this.listen) throw err;
      if (attempt === this.attempt) this.silent = true; // typing is the way out when the microphone is blocked or in use
      return;
    }
    if (this.stopped || attempt !== this.attempt) {
      stream.getTracks().forEach((t) => t.stop()); // cancelled while the browser asked
      return;
    }
    this.localAudioStream = stream;
    this.micDeviceId = deviceId;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !this.micMuted;
    });
    this._watchMic(stream);
    this._startMicMeter(stream);
  }

  /** A phone call mutes the microphone, an unplugged headset ends it. The connection stays, so nothing else tells. */
  _watchMic(stream) {
    const track = stream.getAudioTracks()[0];
    const on = (type, act) => track?.addEventListener?.(type, () => {
      if (stream !== this.localAudioStream) return;
      clearTimeout(this.muteTimer);
      act();
    });
    on('ended', () => this.emit('mic-lost', { ended: true }));
    on('mute', () => {
      this.muteTimer = setTimeout(() => this.emit('mic-lost', { ended: false }), MIC_MUTE_MS);
    });
    on('unmute', () => this.emit('mic-back'));
  }

  /** Silence in place of the microphone. The session then gets the same as from a muted one. */
  _silentTrack() {
    if (typeof AudioContext === 'undefined') return null;
    const ctx = new AudioContext();
    this.meterCtx = ctx;
    const source = ctx.createConstantSource();
    source.offset.value = 0;
    const out = ctx.createMediaStreamDestination();
    source.connect(out);
    source.start();
    return out.stream.getAudioTracks()[0];
  }

  _startMicMeter(stream) {
    if (typeof AudioContext === 'undefined' || !stream) return;
    try {
      const ctx = new AudioContext();
      this.meterCtx = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      this.meterTimer = setInterval(() => {
        if (this.stopped || this.micMuted) {
          this.emit('mic-level', { rms: 0 });
          return;
        }
        analyser.getFloatTimeDomainData(data);
        let sq = 0;
        for (let i = 0; i < data.length; i++) sq += data[i] * data[i];
        this.emit('mic-level', { rms: Math.sqrt(sq / data.length) });
      }, 100);
    } catch {
      /* metering is optional */
    }
  }

  _startCostTimer() {
    clearInterval(this.costTimer);
    this.costTimer = setInterval(() => {
      if (this.stopped || this.state !== 'CONNECTED') return;
      const usdPerMin = this.cameraEnabled && !this.videoHeld ? GPT_LIVE_VIDEO_USD_PER_MIN : GPT_LIVE_AUDIO_USD_PER_MIN;
      this.emit('flat-cost', { ms: 1000, usdPerMin, cameraEnabled: this.cameraEnabled });
      const quietMs = Date.now() - this.lastActivity;
      if (quietMs >= (this.micMuted ? IDLE_PAUSED_MS : IDLE_LISTENING_MS)) this.emit('idle', { paused: this.micMuted });
    }, 1000);
  }

  _connectionLost() {
    if (!this.stopped && this.state === 'CONNECTED') this.setState('ERROR', 'Connection lost');
  }

  _scheduleBoundary(stream) {
    if (stream === 'input') {
      clearTimeout(this.inputFinalizeTimer);
      this.inputFinalizeTimer = setTimeout(() => {
        this.emit('transcript', { kind: 'input', text: '', finished: true, boundary: true });
      }, INPUT_FINALIZE_MS);
    } else if (stream === 'output') {
      clearTimeout(this.outputFinalizeTimer);
      this.outputFinalizeTimer = setTimeout(() => {
        this.emit('transcript', { kind: 'output', text: '', finished: true, boundary: true });
      }, OUTPUT_FINALIZE_MS);
    }
  }

  _handleDataMessage(raw) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const mapped = parseGptLiveEvent(parsed);
    if (!mapped) return;

    if (mapped.kind === 'session-started') {
      this.sessionModel = mapped.session?.model || GPT_LIVE_MODEL;
      this.setState('CONNECTED', this.sessionModel);
      this._startCostTimer();
      // What the instructions do not say, because it changed while the session was opening.
      if (this.cameraEnabled !== this.cameraTold) this._tellCamera();
      if (this.playbackRate !== this.rateTold) this._tellRate();
      if (this.videoHeld) this._tellHeld();
      return;
    }
    if (mapped.kind === 'transcript') {
      this.lastActivity = Date.now();
      this.emit('transcript', {
        kind: mapped.stream,
        text: mapped.text,
        finished: mapped.finished,
        boundary: Boolean(mapped.boundary),
      });
      if (!mapped.finished) {
        this._scheduleBoundary(mapped.stream);
      } else if (mapped.stream === 'input') {
        clearTimeout(this.inputFinalizeTimer);
      } else {
        clearTimeout(this.outputFinalizeTimer);
      }
      return;
    }
    if (mapped.kind === 'turn') {
      clearTimeout(this.inputFinalizeTimer);
      clearTimeout(this.outputFinalizeTimer);
      this.emit('turn', {});
      return;
    }
    if (mapped.kind === 'delegation' || mapped.kind === 'web-search') {
      this.emit('working', { what: mapped.kind });
      return;
    }
    if (mapped.kind === 'tool-call') {
      this.pendingCalls = [...this.pendingCalls, mapped];
      return;
    }
    if (mapped.kind === 'backend-done') {
      if (mapped.usage) this.emit('backend-usage', mapped.usage);
      void this._answerToolCalls();
      return;
    }
    if (mapped.kind === 'interrupted') {
      this.emit('interrupted', {});
      return;
    }
    if (mapped.kind === 'closed') {
      if (!this.stopped) {
        this.setState('ERROR', mapped.reason || 'GPT-Live session closed');
      }
      return;
    }
    // An error event on a running session is about one request. A lost session sends 'closed' or fails the peer.
    if (mapped.kind === 'error' && this.state !== 'CONNECTED') {
      this.setState('ERROR', mapped.message);
    }
  }

  _send(event) {
    if (this.stopped || this.dc?.readyState !== 'open') return false;
    this.dc.send(JSON.stringify(event));
    return true;
  }

  /** The delegated model waits until every call has a result, so a failed tool answers too. */
  async _answerToolCalls() {
    const calls = this.pendingCalls;
    this.pendingCalls = [];
    if (!calls.length) return;
    const { dc } = this;
    const outputs = await Promise.all(calls.map(async ({ name, args }) => {
      try {
        return String(await this.onToolCall(name, JSON.parse(args)));
      } catch (err) {
        return `The tool failed: ${err?.message || 'unknown error'}`;
      }
    }));
    if (dc !== this.dc) return; // the session ended or started again
    calls.forEach(({ callId }, i) => {
      this._send({ type: 'response.item.create', item: { type: 'function_call_output', call_id: callId, output: outputs[i] } });
    });
    this._send({ type: 'response.create' });
  }

  /** Silent information for the model. */
  sendContext(content) {
    return this._send({ type: 'session.thinking.append', delegation_id: null, content });
  }

  sendText(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    this.lastActivity = Date.now();
    // The Live API has no event for typed user text. An instruction makes the model speak about it at once.
    const content = this.companion
      ? `The traveler typed this instead of speaking. Answer it now: ${JSON.stringify(trimmed)}`
      : `The user typed this instead of speaking. Translate it now and speak only the translation: ${JSON.stringify(trimmed)}`;
    return this._send({ type: 'session.instructions.append', delegation_id: null, content });
  }

  /** `listen: false` is for typed text: the session then opens also when there is no microphone. */
  async start({ listen = true } = {}) {
    if (this.stopped) {
      this.stopped = false;
      this.listen = listen;
      await this.connect();
      return;
    }
    if (!listen) return;
    this.listen = true;
    if (this.silent) await this.connect(); // it was opened for typed text only
  }

  stop() {
    if (!this.keepCamera) this.cameraTurn += 1; // a camera that still opens is closed again
    const cameraAlone = this.cameraEnabled && !this.keepCamera; // the camera can be on before a call
    if (this.stopped && !this.pc && !cameraAlone) return;
    this.stopped = true;
    this._stopMediaAndPeer();
    if (!this.keepCamera) {
      this.cameraEnabled = false;
      this.videoHeld = false;
      this._emitCamera();
    }
    this.setState('DISCONNECTED');
  }

  async restart() {
    if (this.stopped) return;
    await this.connect({ keepMic: true });
  }

  _canKeepMic(deviceId) {
    return Boolean(this.localAudioStream) && !this.micLost && this.micDeviceId === deviceId;
  }

  /** Ends an attempt that failed or took too long. What it still waits for ends without a trace. */
  _failAttempt(attempt, err) {
    if (this.stopped || attempt !== this.attempt) return;
    this.attempt += 1;
    this._stopMediaAndPeer();
    if (!this.keepCamera) this.emit('camera-change', { enabled: false, stream: null, facingMode: this.facingMode });
    // The name says which device problem it is. Some browsers send no message.
    const name = err?.name && err.name !== 'Error' ? err.name : '';
    this.setState('ERROR', [name, err?.message].filter(Boolean).join(': ') || 'GPT-Live connection failed');
  }

  async connect({ keepMic = false } = {}) {
    if (this.stopped) return;
    const snap = this.getConfigSnapshot ? this.getConfigSnapshot() : {};
    const deviceId = snap.deviceId || '';
    // Never leave an older paid session or microphone behind. A restart goes on with a microphone that works:
    // to ask again takes time, and a phone can show its question again.
    this._stopMediaAndPeer({ keepMic: keepMic && this._canKeepMic(deviceId) });
    const attempt = ++this.attempt;
    this.lastActivity = Date.now();
    this.setState('CONNECTING', GPT_LIVE_MODEL);
    try {
      if (!this.localAudioStream) await this._openMic(deviceId, attempt);
      if (this.stopped || attempt !== this.attempt) return;

      // A camera that is already on goes on. Telling the page again would release a picture that it holds.
      const news = !this.keepCamera || (this.cameraEnabled && !this.localVideoStream);
      if (this.cameraEnabled && !this.localVideoStream) {
        const turn = ++this.cameraTurn;
        let stream = null;
        try {
          stream = await this._openCamera();
        } catch (err) {
          if (turn === this.cameraTurn) {
            this.cameraEnabled = false; // talking still works without the camera
            this.emit('camera-failed', err);
          }
        }
        const isOld = this.stopped || attempt !== this.attempt;
        if (!isOld && turn === this.cameraTurn) this.localVideoStream = stream;
        else stream?.getTracks().forEach((t) => t.stop()); // it was switched off or opened again meanwhile
        if (isOld) return;
      }
      if (news) this._emitCamera();

      // From here on nobody is asked anything, so the time counts.
      const request = new AbortController();
      this.request = request;
      let answered = false; // a weak signal hangs before the server answers. A blocked call hangs after it.
      this.connectTimer = setTimeout(() => this._failAttempt(attempt, new Error(answered ? 'GPT-Live connection timed out' : 'Server unreachable')), CONNECT_LIMIT_MS);

      const pc = new RTCPeerConnection();
      this.pc = pc;

      if (this.localAudioStream) {
        for (const track of this.localAudioStream.getTracks()) pc.addTrack(track, this.localAudioStream);
      } else {
        pc.addTransceiver(this._silentTrack() || 'audio', { direction: 'sendrecv' });
      }
      // Video is always part of the offer, so the camera can start later without a new session.
      this.videoSender = pc.addTransceiver('video', { direction: 'sendonly', sendEncodings: [VIDEO_ENCODING] }).sender;
      await this._sendVideoTrack();

      const audioEl = this._ensureAudioEl();
      pc.ontrack = (event) => {
        if (audioEl && event.streams?.[0]) {
          audioEl.srcObject = event.streams[0];
          audioEl.muted = this.outputMuted;
          if (this.sinkId && audioEl.setSinkId) {
            audioEl.setSinkId(this.sinkId).catch(() => {});
          }
          void this._playVoice().then((plays) => plays || this.emit('sound-blocked'));
        }
      };

      pc.onconnectionstatechange = () => {
        if (this.stopped || pc !== this.pc) return;
        clearTimeout(this.lostTimer);
        if (pc.connectionState === 'connected' && this.state !== 'CONNECTED') {
          this.setState('CONNECTED', this.sessionModel);
          this._startCostTimer();
        } else if (pc.connectionState === 'failed') {
          this.setState('ERROR', 'WebRTC connection failed');
        } else if (pc.connectionState === 'disconnected') {
          this.lostTimer = setTimeout(() => this._connectionLost(), LOST_MS);
        }
      };

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onmessage = (e) => this._handleDataMessage(String(e.data || ''));
      dc.onclose = () => this._connectionLost();

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await new Promise((resolve) => {
        if (pc.iceGatheringState === 'complete') return resolve();
        const done = () => {
          if (pc.iceGatheringState === 'complete') {
            pc.removeEventListener('icegatheringstatechange', done);
            resolve();
          }
        };
        pc.addEventListener('icegatheringstatechange', done);
        setTimeout(resolve, 1500);
      });

      this.companion = snap.mode === 'companion';
      const instructions = this.companion ? undefined : buildGptLiveInstruction(
        snap.sourceLang || 'ko',
        snap.targetLang || 'ja',
        snap.glossaryEnabled !== false ? snap.glossary || [] : [],
        snap.tone || 'polite',
        { cameraOn: this.cameraEnabled, playbackRate: this.playbackRate },
      );
      this.cameraTold = this.cameraEnabled;
      this.rateTold = this.companion ? 1 : this.playbackRate; // the server writes the companion's instructions

      const savedKey = getSavedOpenAiKey();
      const headers = { 'Content-Type': 'application/json' };
      if (savedKey) headers['x-openai-key'] = savedKey;

      const resp = await this.fetchImpl('/api/openai/session', {
        method: 'POST',
        headers,
        signal: request.signal,
        body: JSON.stringify({
          sdp: pc.localDescription?.sdp || '',
          session: {
            model: GPT_LIVE_MODEL,
            instructions,
            // The server writes the companion's rules. It only needs the two languages.
            ...(this.companion ? { mode: 'companion', me: snap.me, other: snap.other } : {}),
            speech_eagerness: SPEECH_EAGERNESS_OPTIONS.includes(snap.speechEagerness)
              ? snap.speechEagerness
              : 'medium',
            audio: {
              output: {
                voice: GPT_LIVE_VOICES.includes(snap.gptVoice) ? snap.gptVoice : DEFAULT_GPT_VOICE,
              },
            },
          },
        }),
      });
      answered = true;
      const body = await resp.json().catch(() => ({}));
      const answerSdp = body.transport?.sdp || body.sdp || '';
      if (!resp.ok || !answerSdp) {
        throw new Error(body.error || `OpenAI session failed (HTTP ${resp.status})`);
      }

      if (this.stopped || attempt !== this.attempt) {
        pc.close();
        return;
      }

      this.sessionModel = body.model || GPT_LIVE_MODEL;
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    } catch (err) {
      this._failAttempt(attempt, err);
    }
  }
}
