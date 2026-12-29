// Standalone ES module AudioWorkletProcessor implementing an interleaved Float32 ring buffer
// with linear-interpolation resampling (`ratio = srcRate / sampleRate`) for streaming clips > 10 s
// (BGM & long SE). Loaded via direct URL with Blob URL fallback.
class Wa2PcmRingProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super(options);
    const opts = (options && options.processorOptions) || {};
    const ctxRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this._ctxRate = ctxRate;
    this._srcRate = typeof opts.srcRate === 'number' && opts.srcRate > 0 ? opts.srcRate : ctxRate;
    this._ratio = this._srcRate / this._ctxRate;
    this._minNeeded = Math.max(2, Math.ceil(this._ratio) + 1);
    this._channels = Math.max(1, opts.channels | 0 || 2);
    this._capacity = Math.max(512, opts.capacityFrames | 0 || 72000); // ~1.5 s @ 48 kHz
    this._lowWater = Math.max(
      256,
      Math.min(this._capacity - 128, opts.lowWaterFrames | 0 || Math.floor(this._capacity * 0.5)),
    );
    this._buffer = new Float32Array(this._capacity * this._channels);
    this._readIdx = 0;
    this._writeIdx = 0;
    this._available = 0;
    this._frac = 0;
    this._eof = false;
    this._paused = Boolean(opts.paused);
    this._stopped = false;
    this._pullPending = false;
    this._endedPosted = false;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'push') {
        if (msg.pcm && msg.pcm.length > 0) {
          this._enqueue(msg.pcm);
        }
        if (msg.eof) this._eof = true;
        this._pullPending = false;
        this._maybeRequestData();
      } else if (msg.type === 'setRate') {
        if (typeof msg.srcRate === 'number' && msg.srcRate > 0) {
          this._srcRate = msg.srcRate;
          this._ratio = this._srcRate / this._ctxRate;
          this._minNeeded = Math.max(2, Math.ceil(this._ratio) + 1);
        }
      } else if (msg.type === 'clear') {
        this._readIdx = 0;
        this._writeIdx = 0;
        this._available = 0;
        this._frac = 0;
        this._eof = false;
        this._pullPending = false;
        this._endedPosted = false;
      } else if (msg.type === 'pause') {
        this._paused = Boolean(msg.paused);
      } else if (msg.type === 'stop') {
        this._stopped = true;
      }
    };
  }

  _enqueue(pcm) {
    const ch = this._channels;
    const incomingFrames = Math.floor(pcm.length / ch);
    const free = this._capacity - this._available;
    const toWrite = Math.min(incomingFrames, free);
    if (toWrite <= 0) return;

    const first = Math.min(toWrite, this._capacity - this._writeIdx);
    this._buffer.set(pcm.subarray(0, first * ch), this._writeIdx * ch);
    const second = toWrite - first;
    if (second > 0) {
      this._buffer.set(pcm.subarray(first * ch, (first + second) * ch), 0);
    }
    this._writeIdx = (this._writeIdx + toWrite) % this._capacity;
    this._available += toWrite;
  }

  _maybeRequestData() {
    if (this._stopped || this._eof || this._pullPending) return;
    if (this._available < this._lowWater) {
      this._pullPending = true;
      this.port.postMessage({
        type: 'needData',
        freeFrames: this._capacity - this._available,
        bufferedFrames: this._available,
      });
    }
  }

  process(_inputs, outputs) {
    if (this._stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const blockFrames = out[0].length;
    const outChannels = out.length;

    if (this._paused) {
      for (let c = 0; c < outChannels; c++) out[c].fill(0);
      return true;
    }

    const ch = this._channels;
    const cap = this._capacity;
    const buf = this._buffer;
    const ratio = this._ratio;
    let written = 0;

    if (Math.abs(ratio - 1) < 1e-6 && this._frac === 0) {
      // Exact 1:1 fast path when stream rate matches AudioContext sampleRate.
      const take = Math.min(blockFrames, this._available);
      let r = this._readIdx;
      for (let f = 0; f < take; f++) {
        const base = r * ch;
        for (let c = 0; c < outChannels; c++) {
          out[c][f] = buf[base + (c < ch ? c : ch - 1)];
        }
        r++;
        if (r === cap) r = 0;
      }
      this._readIdx = r;
      this._available -= take;
      written = take;
    } else {
      // Linear-interpolation resampling with fractional cursor across chunk & ring boundaries.
      const minNeeded = this._minNeeded;
      const eof = this._eof;
      let r = this._readIdx;
      let avail = this._available;
      let frac = this._frac;

      for (let f = 0; f < blockFrames; f++) {
        if (!eof && avail < minNeeded) break;
        if (avail <= 0) break;

        const base0 = r * ch;
        const r1 = avail >= 2 ? (r + 1 === cap ? 0 : r + 1) : r;
        const base1 = r1 * ch;
        const inv = 1 - frac;

        for (let c = 0; c < outChannels; c++) {
          const sc = c < ch ? c : ch - 1;
          out[c][f] = buf[base0 + sc] * inv + buf[base1 + sc] * frac;
        }
        written = f + 1;

        const nextPos = frac + ratio;
        const adv = Math.floor(nextPos);
        frac = nextPos - adv;
        if (adv > 0) {
          if (adv >= avail) {
            r = (r + avail) % cap;
            if (adv > avail) frac = 0;
            avail = 0;
          } else {
            r = (r + adv) % cap;
            avail -= adv;
          }
        }
      }

      this._readIdx = r;
      this._available = avail;
      this._frac = frac;
    }

    if (written < blockFrames) {
      for (let c = 0; c < outChannels; c++) {
        out[c].fill(0, written);
      }
    }

    if (this._eof && this._available === 0) {
      if (!this._endedPosted) {
        this._endedPosted = true;
        this.port.postMessage({ type: 'ended' });
      }
      return false;
    }

    this._maybeRequestData();
    return true;
  }
}

registerProcessor('wa2-pcm-ring-processor', Wa2PcmRingProcessor);
