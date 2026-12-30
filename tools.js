// 튜너와 독립 메트로놈
const A4REF = () => +(localStorage.a4 || 440);
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
export const TUNER = {
  '크로매틱': [], '기타 표준': [40, 45, 50, 55, 59, 64], '기타 반음 내림': [39, 44, 49, 54, 58, 63], '기타 드롭 D': [38, 45, 50, 55, 59, 64],
  '기타 DADGAD': [38, 45, 50, 55, 57, 62], '기타 오픈 G': [38, 43, 50, 55, 59, 62], '7현 기타': [35, 40, 45, 50, 55, 59, 64],
  '베이스 4현': [28, 33, 38, 43], '베이스 5현': [23, 28, 33, 38, 43], '우쿨렐레': [67, 60, 64, 69], '바이올린': [55, 62, 69, 76], '첼로': [36, 43, 50, 57], '만돌린': [55, 62, 69, 76],
};
export const noteName = (m) => NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const freq = (m) => A4REF() * 2 ** ((m - 69) / 12);

// McLeod 방식(정규화 자기상관). 기타 6번줄·베이스 저음도 옥타브 오류 없이 잡는다.
export function detect(x, sr) {
  const n = x.length, W = n >> 1;
  let e = 0;
  for (let i = 0; i < n; i++) e += x[i] * x[i];
  if (Math.sqrt(e / n) < 0.004) return null;
  const maxLag = Math.min(W, Math.floor(sr / 27)), minLag = Math.floor(sr / 1400), nsdf = new Float32Array(maxLag + 1);
  let m = 0;
  for (let i = 0; i < W; i++) m += x[i] * x[i];
  let m2 = m;
  for (let t = 0; t <= maxLag; t++) {
    let r = 0;
    for (let i = 0; i < W; i++) r += x[i] * x[i + t];
    nsdf[t] = (2 * r) / (m + m2 + 1e-12);
    m2 += x[t + W] * x[t + W] - x[t] * x[t];
  }
  const pk = [];
  let t = 1;
  while (t < maxLag && nsdf[t] > 0) t++;
  while (t < maxLag) {
    while (t < maxLag && nsdf[t] <= 0) t++;
    let b = t;
    while (t < maxLag && nsdf[t] > 0) { if (nsdf[t] > nsdf[b]) b = t; t++; }
    if (b > minLag && b < maxLag) pk.push(b);
  }
  if (!pk.length) return null;
  const top = Math.max(...pk.map((p) => nsdf[p]));
  if (top < 0.8) return null;
  const p = pk.find((q) => nsdf[q] >= 0.92 * top);
  const a = nsdf[p - 1], b = nsdf[p], c = nsdf[p + 1], d = a - 2 * b + c;
  return { f: sr / (p + (d ? (a - c) / (2 * d) : 0)), clarity: top };
}

export class Tuner {
  constructor(cb) { this.cb = cb; }
  async start() {
    if (!navigator.mediaDevices) throw new Error('마이크는 localhost 또는 https 주소에서만 쓸 수 있습니다.');
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await this.ctx.resume();
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 8192;
    this.ctx.createMediaStreamSource(this.stream).connect(this.an);
    this.buf = new Float32Array(8192); this.hist = [];
    this.id = setInterval(() => this.tick(), 60);
  }
  tick() {
    this.an.getFloatTimeDomainData(this.buf);
    // 고음은 짧은 창으로 빠르게, 저음은 긴 창으로 정확하게. 계산량은 절반으로 솎아 줄인다.
    const x = new Float32Array(4096);
    for (let i = 1; i < 4096; i++) x[i] = (this.buf[2 * i - 1] + 2 * this.buf[2 * i] + (this.buf[2 * i + 1] || 0)) / 4;
    const r = detect(x, this.ctx.sampleRate / 2);
    if (!r) { if (++this.miss > 12) { this.hist = []; this.cb(null); } return; }
    this.miss = 0;
    const m = 69 + 12 * Math.log2(r.f / A4REF());
    if (this.hist.length && Math.abs(m - this.hist[this.hist.length - 1]) > 0.8) this.hist = [];
    this.hist.push(m);
    if (this.hist.length > 5) this.hist.shift();
    const s = [...this.hist].sort((a, b) => a - b);
    this.cb({ midi: s[s.length >> 1], f: r.f });
  }
  stop() { clearInterval(this.id); this.stream?.getTracks().forEach((t) => t.stop()); this.ctx?.close(); this.ctx = this.stream = null; if (navigator.audioSession) navigator.audioSession.type = 'playback'; }
}

let toneCtx;
export function pluck(m) {                     // 기준음: 뜯는 현 소리
  toneCtx ||= new (window.AudioContext || window.webkitAudioContext)();
  toneCtx.resume();
  const t = toneCtx.currentTime, g = toneCtx.createGain();
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + 3);
  g.connect(toneCtx.destination);
  [1, 0.5, 0.33, 0.2, 0.12].forEach((a, i) => {
    const o = toneCtx.createOscillator(), v = toneCtx.createGain();
    o.frequency.value = freq(m) * (i + 1); v.gain.value = a; o.connect(v).connect(g); o.start(t); o.stop(t + 3);
  });
}

export class Metronome {
  constructor(cb) { this.cb = cb; this.bpm = 100; this.beats = 4; this.sub = 1; this.on = false; this.accents = [2, 1, 1, 1]; }
  start() {
    this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    this.ctx.resume(); this.on = true; this.i = 0; this.next = this.ctx.currentTime + 0.08;
    this.id = setInterval(() => this.plan(), 25);
  }
  plan() {                                      // 오디오 시계로 미리 예약해 흔들리지 않는다
    while (this.next < this.ctx.currentTime + 0.15) {
      const n = this.i % (this.beats * this.sub), beat = Math.floor(n / this.sub), main = n % this.sub === 0;
      const lv = main ? this.accents[beat] ?? 1 : 0.4;
      if (lv) {
        const o = this.ctx.createOscillator(), g = this.ctx.createGain();
        o.frequency.value = lv === 2 ? 1760 : main ? 1175 : 880;
        g.gain.setValueAtTime(0.35 * Math.min(1.4, lv), this.next); g.gain.exponentialRampToValueAtTime(0.001, this.next + 0.06);
        o.connect(g).connect(this.ctx.destination); o.start(this.next); o.stop(this.next + 0.07);
      }
      if (main) setTimeout(() => this.on && this.cb(beat), Math.max(0, (this.next - this.ctx.currentTime) * 1000));
      this.next += 60 / this.bpm / this.sub; this.i++;
    }
  }
  stop() { this.on = false; clearInterval(this.id); this.cb(-1); }
}
