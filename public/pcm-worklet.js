// AudioWorklet: downmix to mono, resample arbitrary device sampleRate to 16 kHz,
// and emit fixed 100 ms chunks of 16-bit little-endian PCM with RMS energy.

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetRate = 16000, chunkMs = 100 } = options?.processorOptions ?? {};
    this.ratio = sampleRate / targetRate;
    this.size = Math.round((targetRate * chunkMs) / 1000);
    this.chunk = new Int16Array(this.size);
    this.length = 0;
    this.squares = 0;
    this.phase = 0;
    this.sum = 0;
    this.count = 0;
  }

  pushSample(value) {
    const v = value > 1 ? 1 : value < -1 ? -1 : value;
    this.chunk[this.length++] = v < 0 ? v * 0x8000 : v * 0x7fff;
    this.squares += v * v;
    if (this.length < this.size) return;

    const rms = Math.sqrt(this.squares / this.size);
    this.port.postMessage({ pcm: this.chunk.buffer, rms }, [this.chunk.buffer]);
    this.chunk = new Int16Array(this.size);
    this.length = 0;
    this.squares = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    const frames = channels[0].length;
    for (let i = 0; i < frames; i++) {
      let mono = 0;
      for (let c = 0; c < channels.length; c++) mono += channels[c][i];
      mono /= channels.length;

      if (this.ratio === 1) {
        this.pushSample(mono);
        continue;
      }

      // Box-filter decimation for higher rates (e.g. 48 kHz / 44.1 kHz -> 16 kHz).
      // A headset at 8 kHz has fewer samples than 16 kHz needs, so each one is sent more than once.
      this.sum += mono;
      this.count++;
      this.phase++;
      if (this.phase < this.ratio) continue;
      const value = this.sum / this.count;
      while (this.phase >= this.ratio) {
        this.phase -= this.ratio;
        this.pushSample(value);
      }
      this.sum = 0;
      this.count = 0;
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor);
