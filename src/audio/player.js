import { OUTPUT_SAMPLE_RATE, base64ToInt16, int16ToFloat32 } from './resampler.js';

const MUTE_RAMP_SEC = 0.015;
export const AUDIBLE_RMS_THRESHOLD = 0.004;
export const PLAYBACK_RATES = [0.85, 1.0, 1.15];
export const PLAYBACK_RATE_KEY = 'live-translator.playbackRate';

/** Safari keeps resume() open when no tap started the sound. The microphone must not wait for that. */
export function resumeContext(context, limitMs = 1500) {
  // iOS uses the extra state "interrupted" after a call or a screen lock.
  if (!context || ['running', 'closed'].includes(context.state)) return Promise.resolve();
  return Promise.race([
    context.resume().catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, limitMs)),
  ]);
}

export function loadPlaybackRateSetting() {
  try {
    const val = Number(localStorage.getItem(PLAYBACK_RATE_KEY));
    return PLAYBACK_RATES.includes(val) ? val : 1.0;
  } catch {
    return 1.0;
  }
}

export function savePlaybackRateSetting(rate) {
  try {
    localStorage.setItem(PLAYBACK_RATE_KEY, String(rate));
  } catch {}
}

export function computeInt16Rms(int16) {
  if (!int16?.length) return 0;
  let sq = 0;
  for (let i = 0; i < int16.length; i++) {
    const s = int16[i] / 32768;
    sq += s * s;
  }
  return Math.sqrt(sq / int16.length);
}

export function isAudibleBase64Pcm(base64, threshold = AUDIBLE_RMS_THRESHOLD) {
  if (!base64) return false;
  return computeInt16Rms(base64ToInt16(base64)) >= threshold;
}

/**
 * Gapless 24 kHz PCM player with smooth gain mute ramp, lag catch-up flush,
 * `isPlaying(tailSec)` for half-duplex echo gating, and `suspend()`/`resume()`.
 */
export class PcmPlayer {
  constructor(rate = OUTPUT_SAMPLE_RATE, maxLagSeconds = 4) {
    this.rate = rate;
    this.maxLag = maxLagSeconds;
    this.context = null;
    this.gainNode = null;
    this.nextTime = 0;
    this.lastAudibleEndTime = 0;
    this.lastChunkAudible = false;
    this.playbackRate = 1.0;
    this.sources = new Set();
    this.muted = false;
    this.sinkId = '';
  }

  setPlaybackRate(rate) {
    const n = Number(rate);
    this.playbackRate = Number.isFinite(n) && n >= 0.5 && n <= 2.0 ? n : 1.0;
    return this.playbackRate;
  }

  async init(preferredSinkIds = []) {
    if (!this.context) {
      this.context = new AudioContext({ sampleRate: this.rate });
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = this.muted ? 0 : 1;
      this.gainNode.connect(this.context.destination);
    }
    await resumeContext(this.context);
    if (preferredSinkIds.length && this.context.setSinkId) {
      for (const id of preferredSinkIds) {
        try {
          await this.context.setSinkId(id);
          this.sinkId = id;
          break;
        } catch {
          /* try next speaker */
        }
      }
    }
    return this.sinkId;
  }

  /** Decode base64 24 kHz Int16 PCM and schedule gapless playback. `keepAll` turns off the live lag limit (replay). */
  enqueue(base64, { keepAll = false } = {}) {
    if (this.muted) return 0;
    if (!this.context) {
      this.context = new AudioContext({ sampleRate: this.rate });
      this.gainNode = this.context.createGain();
      this.gainNode.gain.value = 1;
      this.gainNode.connect(this.context.destination);
    }
    const ctx = this.context;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (!keepAll && this.nextTime - ctx.currentTime > this.maxLag) {
      this.flush();
    }

    const int16 = base64ToInt16(base64);
    if (!int16.length) {
      this.lastChunkAudible = false;
      return 0;
    }
    const rms = computeInt16Rms(int16);
    this.lastChunkAudible = rms >= AUDIBLE_RMS_THRESHOLD;

    const float32 = int16ToFloat32(int16);
    const buffer = ctx.createBuffer(1, float32.length, this.rate);
    buffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    if (source.playbackRate) {
      source.playbackRate.value = this.playbackRate;
    }
    source.connect(this.gainNode);

    const startAt = Math.max(ctx.currentTime + 0.04, this.nextTime);
    const scaledDuration = buffer.duration / this.playbackRate;
    source.start(startAt);
    this.nextTime = startAt + scaledDuration;
    if (this.lastChunkAudible) {
      this.lastAudibleEndTime = Math.max(this.lastAudibleEndTime, this.nextTime);
    }
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);

    return int16.byteLength;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.gainNode && this.context) {
      const t = this.context.currentTime;
      this.gainNode.gain.cancelScheduledValues(t);
      this.gainNode.gain.setTargetAtTime(this.muted ? 0 : 1, t, MUTE_RAMP_SEC);
    }
    if (this.muted) {
      setTimeout(() => {
        if (this.muted) this.flush();
      }, 60);
    }
  }

  /** Seconds between the player's clock and the sound in the room. */
  get outputDelay() {
    return this.context?.outputLatency || this.context?.baseLatency || 0;
  }

  /** Whether audible translated audio is currently playing or stopped less than `tailSec` ago. */
  isPlaying(tailSec = 0) {
    if (!this.context || this.context.state !== 'running') return false;
    return this.lastAudibleEndTime > 0 && this.lastAudibleEndTime + tailSec > this.context.currentTime;
  }

  flush() {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
    this.nextTime = 0;
    this.lastAudibleEndTime = 0;
    this.lastChunkAudible = false;
  }

  async suspend() {
    this.flush();
    if (this.context && this.context.state === 'running') {
      await this.context.suspend().catch(() => {});
    }
  }

  async resume() {
    await resumeContext(this.context);
  }

  async close() {
    this.flush();
    await this.context?.close().catch(() => {});
    this.context = null;
    this.gainNode = null;
    this.lastAudibleEndTime = 0;
    this.lastChunkAudible = false;
  }
}
