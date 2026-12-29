// Standalone ES module AudioWorkletProcessor used by the M0 audio_worklet spike.
// Loaded first via direct module URL, with automatic Blob URL fallback on custom schemes.
class Wa2SpikeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._phase = 0;
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (out && out[0]) {
      const ch = out[0];
      for (let i = 0; i < ch.length; i++) {
        ch[i] = 0.25 * Math.sin((this._phase * 2 * Math.PI) / 64);
        this._phase = (this._phase + 1) & 63;
      }
    }
    return true;
  }
}

registerProcessor('wa2-spike-processor', Wa2SpikeProcessor);
