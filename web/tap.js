// 공유받은 탭 소리를 그대로 모아 넘긴다.
registerProcessor('tap', class extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.n = 0; this.b = [new Float32Array(8192), new Float32Array(8192)]; this.port.onmessage = (e) => { this.on = e.data; if (!this.on) this.flush(); }; }
  flush() { if (!this.n) return; const b = this.b.map((x) => x.slice(0, this.n)); this.port.postMessage(b, b.map((x) => x.buffer)); this.n = 0; }
  process([i]) {
    if (this.on && i.length) { this.b[0].set(i[0], this.n); this.b[1].set(i[1] || i[0], this.n); this.n += i[0].length; if (this.n + 128 > 8192) this.flush(); }
    return true;
  }
});
