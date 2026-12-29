// Standalone ES module AudioWorkletProcessor implementing an interleaved Float32 ring buffer
// for streaming clips > 10 s (BGM & long SE). Loaded via direct URL with Blob URL fallback.
class Wa2PcmRingProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super(options);
    const opts = (options && options.processorOptions) || {};
    this._channels = Math.max(1, opts.channels | 0 || 2);
    this._capacity = Math.max(512, opts.capacityFrames | 0 || 72000); // ~1.5 s @ 48 kHz
    this._lowWater = Math.max(256, Math.min(this._capacity - 128, opts.lowWaterFrames | 0 || Math.floor(this._capacity * 0.5)));
    this._buffer = new Float32Array(this._capacity * this._channels);
    this._readIdx = 0;
    this._writeIdx = 0;
    this._available = 0;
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
      } else if (msg.type === 'clear') {
        this._readIdx = 0;
        this._writeIdx = 0;
        this._available = 0;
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
    const take = Math.min(blockFrames, this._available);
    let r = this._readIdx;
    for (let f = 0; f < take; f++) {
      const base = r * ch;
      for (let c = 0; c < outChannels; c++) {
        out[c][f] = this._buffer[base + (c < ch ? c : ch - 1)];
      }
      r++;
      if (r === this._capacity) r = 0;
    }
    this._readIdx = r;
    this._available -= take;

    if (take < blockFrames) {
      for (let c = 0; c < outChannels; c++) {
        out[c].fill(0, take);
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
