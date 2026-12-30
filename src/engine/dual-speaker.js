import { LiveSession } from './live-session.js';
import { swapGlossary } from './protocol.js';

const FORWARDED_EVENTS = [
  'status',
  'transcript',
  'audio',
  'audio-sent',
  'usage',
  'turn',
  'interrupted',
  'handoff',
  'model-fallback',
  'closed',
];

/**
 * Coordinates two dedicated one-way `LiveSession` streams (`A` = Me, `B` = Partner)
 * using `gemini-4-live-translate` so each speaker gets hard target-language locking
 * and instant voice replication without 3rd-language drift.
 */
export class DualSpeakerCoordinator extends EventTarget {
  constructor({
    getUrl,
    getPairSnapshot,
    WebSocketImpl = globalThis.WebSocket,
    timings = {},
  }) {
    super();
    this.getUrl = getUrl;
    this.getPairSnapshot = getPairSnapshot;
    this.activeSpeaker = null; // null | 'A' | 'B'

    this.sessions = {
      A: new LiveSession({
        getUrl,
        getConfigSnapshot: () => this._snapshotFor('A'),
        WebSocketImpl,
        timings,
      }),
      B: new LiveSession({
        getUrl,
        getConfigSnapshot: () => this._snapshotFor('B'),
        WebSocketImpl,
        timings,
      }),
    };

    for (const speaker of ['A', 'B']) {
      const sess = this.sessions[speaker];
      for (const evName of FORWARDED_EVENTS) {
        sess.addEventListener(evName, (e) => {
          this.dispatchEvent(
            new CustomEvent(evName, {
              detail: { ...(e.detail || {}), speaker },
            }),
          );
        });
      }
    }
  }

  _snapshotFor(speaker) {
    const base = this.getPairSnapshot ? this.getPairSnapshot() : {};
    const langA = base.sourceLang || 'ko';
    const langB = base.targetLang || 'ja';
    return {
      ...base,
      mode: 'simul',
      lockSourceLang: true,
      sourceLang: speaker === 'A' ? langA : langB,
      targetLang: speaker === 'A' ? langB : langA,
      glossary: speaker === 'A' ? base.glossary : swapGlossary(base.glossary),
    };
  }

  get isActive() {
    return this.activeSpeaker !== null;
  }

  get activeSession() {
    return this.activeSpeaker ? this.sessions[this.activeSpeaker] : null;
  }

  async activateSpeaker(speaker) {
    if (speaker !== 'A' && speaker !== 'B') return;
    if (this.activeSpeaker && this.activeSpeaker !== speaker) {
      this.sessions[this.activeSpeaker].endUtterance();
    }
    this.activeSpeaker = speaker;
    this.dispatchEvent(new CustomEvent('active-change', { detail: { activeSpeaker: speaker } }));

    const target = this.sessions[speaker];
    if (target.stopped) {
      await target.start();
    } else if (!target.active) {
      await target.connect(); // it dropped while the other person was talking
    }
  }

  async toggleSpeaker(speaker) {
    if (this.activeSpeaker === speaker) {
      this.deactivate();
      return null;
    }
    await this.activateSpeaker(speaker);
    return this.activeSpeaker;
  }

  deactivate() {
    if (this.activeSpeaker) {
      this.sessions[this.activeSpeaker].endUtterance();
    }
    this.activeSpeaker = null;
    this.dispatchEvent(new CustomEvent('active-change', { detail: { activeSpeaker: null } }));
  }

  pushAudio(pcmBuffer, rms = 1, durationMs = 100) {
    if (!this.activeSpeaker) return false;
    return this.sessions[this.activeSpeaker].pushAudio(pcmBuffer, rms, durationMs);
  }

  async restartAll() {
    const jobs = [];
    for (const speaker of ['A', 'B']) {
      if (!this.sessions[speaker].stopped) {
        jobs.push(this.sessions[speaker].restart());
      }
    }
    await Promise.all(jobs);
  }

  stopAll() {
    this.activeSpeaker = null;
    this.sessions.A.stop();
    this.sessions.B.stop();
    this.dispatchEvent(new CustomEvent('active-change', { detail: { activeSpeaker: null } }));
  }
}
