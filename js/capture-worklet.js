// Passes microphone samples to the main thread in small batches.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(1024);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      if (this.n + ch.length > this.buf.length) this.flush();
      this.buf.set(ch, this.n);
      this.n += ch.length;
      if (this.n >= 512) this.flush();
    }
    return true;
  }
  flush() {
    if (!this.n) return;
    this.port.postMessage(this.buf.slice(0, this.n));
    this.n = 0;
  }
}
registerProcessor('capture-processor', CaptureProcessor);
