import { resumeContext } from './player.js';
import { DEFAULT_CHUNK_MS, INPUT_SAMPLE_RATE } from './resampler.js';

const WORKLET_URL = '/pcm-worklet.js';

/**
 * 16 kHz mono PCM microphone recorder backed by AudioWorklet (`pcm-capture`).
 * Attempts native 16 kHz AudioContext and transparently falls back to device
 * rate + worklet box-filter decimation when the OS/browser rejects 16 kHz.
 */
export class AudioRecorder extends EventTarget {
  constructor({ targetRate = INPUT_SAMPLE_RATE, chunkMs = DEFAULT_CHUNK_MS } = {}) {
    super();
    this.targetRate = targetRate;
    this.chunkMs = chunkMs;
    this.context = null;
    this.stream = null;
    this.node = null;
    this.source = null;
    this.muteGain = null;
    this.running = false;
    this.pending = null;
    this.generation = 0; // a stop() makes every older start() void
  }

  /** @returns {Promise<boolean>} false when stop() was called before the microphone was ready */
  start(options = {}) {
    if (this.running) return Promise.resolve(true);
    if (!this.pending) {
      const generation = this.generation;
      const pending = this._start(options).catch((err) => {
        if (generation !== this.generation) return false; // stopped meanwhile: not a failure
        throw err;
      }).finally(() => {
        if (this.pending === pending) this.pending = null;
      });
      this.pending = pending;
    }
    return this.pending;
  }

  async _start({ deviceId = '', onChunk }) {
    const generation = this.generation;
    const constraints = {
      audio: {
        deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (generation !== this.generation) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    this.stream = stream;

    let context = new AudioContext({ sampleRate: this.targetRate });
    let source;
    try {
      source = context.createMediaStreamSource(stream);
    } catch {
      await context.close().catch(() => {});
      context = new AudioContext();
      source = context.createMediaStreamSource(stream);
    }

    this.context = context;
    this.source = source;

    await context.audioWorklet.addModule(WORKLET_URL);
    if (generation !== this.generation) return false;
    const node = new AudioWorkletNode(context, 'pcm-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { targetRate: this.targetRate, chunkMs: this.chunkMs },
    });
    this.node = node;

    node.port.onmessage = ({ data }) => {
      const ms = data.pcm.byteLength / 2 / (this.targetRate / 1000);
      if (onChunk) onChunk(data.pcm, data.rms, ms);
      this.dispatchEvent(new CustomEvent('chunk', { detail: { pcm: data.pcm, rms: data.rms, ms } }));
    };

    const mute = context.createGain();
    mute.gain.value = 0;
    this.muteGain = mute;

    if (typeof context.createBiquadFilter === 'function') {
      const highpass = context.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.707;
      this.highpass = highpass;
      source.connect(highpass).connect(node).connect(mute).connect(context.destination);
    } else {
      source.connect(node).connect(mute).connect(context.destination);
    }

    await resumeContext(context);

    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        this.dispatchEvent(new Event('ended'));
      }, { once: true });
    }
    if (generation !== this.generation) return false;
    this.running = true;
    return true;
  }

  getDeviceId() {
    const track = this.stream?.getAudioTracks?.()[0];
    return track?.getSettings?.().deviceId || '';
  }

  async suspend() {
    if (this.context && this.context.state === 'running') {
      await this.context.suspend().catch(() => {});
    }
  }

  async resume() {
    await resumeContext(this.context);
  }

  async stop() {
    this.running = false;
    this.generation += 1;
    this.pending = null;
    try {
      this.node?.disconnect();
      this.source?.disconnect();
      this.muteGain?.disconnect();
    } catch {
      /* ignore disconnect errors */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    const { context } = this;
    this.stream = null;
    this.context = null;
    this.node = null;
    this.source = null;
    this.muteGain = null;
    await context?.close().catch(() => {}); // last, so a new start() never loses its own context
  }
}
