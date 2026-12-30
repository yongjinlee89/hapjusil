// 실시간 믹서: 스템 6개를 섞고, 속도/음정을 바꾸고, 구간을 반복한다.
// 모든 시간 단위는 44.1kHz 원곡 샘플 번호다.
const WIN = 3528;            // 화음 악기 80ms 분석 창
const DRUM_WIN = 1024;       // 드럼은 23ms: 타격이 두 번 들리거나 밀리지 않게

// 여러 스템을 섞은 신호를 WSOLA로 늘리고, 3차 보간으로 리샘플해 음정을 바꾼다.
class Lane {
  constructor(engine, stems, search, WIN) {
    const HOP = WIN / 2;
    this.win = WIN; this.half = HOP;
    this.fade = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / HOP));
    this.e = engine;
    this.stems = stems;
    this.search = search;
    this.span = WIN + 2 * search;
    this.srcL = new Float32Array(this.span);
    this.srcR = new Float32Array(this.span);
    this.tailL = new Float32Array(HOP);
    this.tailR = new Float32Array(HOP);
    this.size = 16384;
    this.fL = new Float32Array(this.size);
    this.fR = new Float32Array(this.size);
    this.reset(0);
  }
  reset(pos) {
    this.pos = pos;
    this.first = true;
    this.w = 0;          // FIFO에 쓴 총 샘플
    this.r = 1;          // 읽기 위치(소수). 보간용으로 앞 1샘플을 남긴다.
    this.fL.fill(0); this.fR.fill(0);
    this.w = 1;
  }
  hop(advance) {
    const { e, search: S, srcL, srcR, tailL, tailR, win: WIN, half: HOP, fade: FADE } = this;
    e.mix(this.stems, Math.round(this.pos) - S, this.span, srcL, srcR);
    let off = S;
    if (!this.first) off = this.align();
    const mask = this.size - 1;
    for (let i = 0; i < HOP; i++) {
      const a = FADE[i], b = 1 - a, k = (this.w + i) & mask;
      this.fL[k] = this.first ? srcL[off + i] * a : tailL[i] * b + srcL[off + i] * a;
      this.fR[k] = this.first ? srcR[off + i] * a : tailR[i] * b + srcR[off + i] * a;
    }
    tailL.set(srcL.subarray(off + HOP, off + WIN));
    tailR.set(srcR.subarray(off + HOP, off + WIN));
    this.w += HOP;
    this.first = false;
    this.pos = e.wrap(this.pos + advance);
  }
  // 이전 창의 꼬리와 파형이 가장 잘 이어지는 위치 찾기(4샘플 간격 탐색 후 정밀 탐색)
  align() {
    const { srcL, srcR, tailL, tailR, search: S, half: HOP } = this;
    let best = -Infinity, at = S;
    const score = (o, step) => {
      let c = 0, n = 1e-6;
      for (let i = 0; i < HOP; i += step) {
        const x = srcL[o + i] + srcR[o + i];
        c += x * (tailL[i] + tailR[i]);
        n += x * x;
      }
      return c / Math.sqrt(n);
    };
    for (let o = 0; o <= 2 * S; o += 4) {
      const s = score(o, 5);
      if (s > best) { best = s; at = o; }
    }
    best = -Infinity;
    const lo = Math.max(0, at - 3), hi = Math.min(2 * S, at + 3);
    for (let o = lo; o <= hi; o++) {
      const s = score(o, 3);
      if (s > best) { best = s; at = o; }
    }
    return at;
  }
  render(outL, outR, n, speed, pitch) {
    const adv = (this.half * speed) / pitch, mask = this.size - 1;
    while (this.w < this.r + n * pitch + 4) this.hop(adv);
    const { fL, fR } = this;
    let r = this.r;
    for (let i = 0; i < n; i++) {
      const j = Math.floor(r), t = r - j;
      const a = (j - 1) & mask, b = j & mask, c = (j + 1) & mask, d = (j + 2) & mask;
      outL[i] += cubic(fL[a], fL[b], fL[c], fL[d], t);
      outR[i] += cubic(fR[a], fR[b], fR[c], fR[d], t);
      r += pitch;
    }
    this.r = r;
  }
}
function cubic(a, b, c, d, t) {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

class Engine extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = (e) => this.on(e.data);
    this.clear();
  }
  clear() {
    this.segs = new Map();     // segIndex -> [[L,R] | null(무음)]
    this.names = []; this.gain = []; this.target = []; this.peak = [];
    this.len = 0; this.segLen = 1;
    this.pos = 0; this.playing = false; this.stalled = false;
    this.speed = 1; this.semi = 0;
    this.loop = null; this.beats = []; this.downs = [];
    this.clickOn = false; this.clickVol = 0.6; this.click = null;
    this.countLeft = 0; this.countGap = 0; this.countTick = 0; this.countN = 0; this.countBar = 4;
    this.env = 0; this.tick = 0; this.direct = true; this.nextBeat = 0;
    this.lanes = [];
  }
  on(m) {
    switch (m.t) {
      case 'init':
        this.clear();
        this.names = m.names; this.len = m.len; this.segLen = m.segLen;
        this.gain = m.names.map(() => [0, 0]);
        this.target = m.names.map(() => [1, 1]);
        this.peak = new Float32Array(m.names.length);
        this.buildLanes();
        break;
      case 'seg': this.segs.set(m.i, m.data); break;
      case 'drop': for (const i of m.ids) this.segs.delete(i); break;
      case 'gain': this.target = m.g; break;
      case 'play':
        if (m.count) {
          this.countGap = m.gap; this.countLeft = m.count * m.gap;
          this.countTick = 0; this.countN = 0; this.countBar = m.bar || 4;
        }
        this.playing = true; break;
      case 'pause': this.playing = false; this.countLeft = 0; break;
      case 'seek': this.seek(m.pos); break;
      case 'loop':
        this.loop = m.b - m.a > WIN * 2 ? [m.a, m.b] : null;
        this.resync(); break;
      case 'unloop': this.loop = null; this.resync(); break;
      case 'rate': this.speed = m.speed; this.semi = m.semi; this.resync(); break;
      case 'beats': this.beats = m.beats; this.downs = m.downs; this.findBeat(); break;
      case 'click': this.clickOn = m.on; this.clickVol = m.vol; break;
    }
  }
  buildLanes() {
    const drum = this.names.indexOf('drums');
    const rest = this.names.map((_, i) => i).filter((i) => i !== drum);
    // 드럼은 음정을 바꾸지 않고, 어택이 뭉개지지 않게 따로 늘린다.
    this.lanes = [new Lane(this, rest, 480, WIN)];
    if (drum >= 0) this.lanes.push(new Lane(this, [drum], 160, DRUM_WIN));
  }
  seek(p) {
    this.pos = Math.max(0, Math.min(p, this.len - 1));
    this.resync(); this.report();
  }
  resync() {
    for (const l of this.lanes) l.reset(this.pos);
    this.env = 0;              // 짧은 페이드인으로 클릭 잡음 방지
    this.findBeat();
  }
  findBeat() {
    let lo = 0, hi = this.beats.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.beats[m] < this.pos - 1) lo = m + 1; else hi = m; }
    this.nextBeat = lo;
  }
  wrap(p) {
    if (this.loop && p >= this.loop[1] && this.pos < this.loop[1]) return this.loop[0] + ((p - this.loop[0]) % (this.loop[1] - this.loop[0]));
    return p;
  }
  // 지금부터 0.4초(원곡 기준) 안에 필요한 조각이 모두 있는지
  ready() {
    const ahead = 17640;
    const a = Math.floor(this.pos / this.segLen);
    if (!this.segs.has(a)) return false;
    const end = this.pos + ahead;
    if (this.loop && this.pos < this.loop[1] && end >= this.loop[1]) {
      if (!this.segs.has(Math.floor(this.loop[0] / this.segLen))) return false;
      return this.segs.has(Math.floor((this.loop[1] - 1) / this.segLen));
    }
    const b = Math.floor(Math.min(end, this.len - 1) / this.segLen);
    return this.segs.has(b);
  }
  mix(stems, start, n, L, R) {
    L.fill(0, 0, n); R.fill(0, 0, n);
    let done = 0;
    while (done < n) {
      const p = start + done;
      if (p >= this.len) break;
      if (p < 0) { done = Math.min(n, -start); continue; }
      const si = Math.floor(p / this.segLen), o = p - si * this.segLen;
      const cnt = Math.min(n - done, this.segLen - o);
      const seg = this.segs.get(si);
      if (seg) for (const s of stems) {
        const d = seg[s];
        if (!d) continue;
        const gl = this.gain[s][0], gr = this.gain[s][1];
        if (gl < 1e-5 && gr < 1e-5) continue;
        const a = d[0], b = d[1], m = Math.min(cnt, a.length - o);
        let pk = this.peak[s];
        for (let i = 0; i < m; i++) {
          const x = a[o + i] * gl, y = b[o + i] * gr;
          L[done + i] += x; R[done + i] += y;
          if (x > pk) pk = x; else if (y > pk) pk = y;
        }
        this.peak[s] = pk;
      }
      done += cnt;
    }
  }
  startClick(accent) { this.click = { i: 0, f: accent ? 1760 : 1175, g: accent ? 1 : 0.65 }; }
  renderClick(L, R, n) {
    const c = this.click;
    if (!c) return;
    for (let i = 0; i < n; i++) {
      const t = (c.i + i) / 44100;
      const v = Math.sin(6.28318 * c.f * t) * Math.exp(-t * 70) * c.g * this.clickVol * 0.6;
      L[i] += v; R[i] += v;
    }
    c.i += n;
    if (c.i > 4410) this.click = null;
  }
  report() {
    this.port.postMessage({ t: 'pos', pos: this.pos, playing: this.playing, stalled: this.stalled, count: this.countLeft > 0 ? this.countN : 0, peak: Array.from(this.peak) });
    this.peak.fill(0);
  }
  process(_, outs) {
    const L = outs[0][0], R = outs[0][1] || outs[0][0], n = L.length;
    if (++this.tick % 12 === 0 && (this.playing || this.click)) this.report();
    if (!this.playing || !this.len) { this.renderClick(L, R, n); return true; }

    if (this.countLeft > 0) {
      if (this.countTick <= 0) { this.startClick(this.countN % this.countBar === 0); this.countN++; this.countTick += this.countGap; }
      this.countTick -= n; this.countLeft -= n;
      this.renderClick(L, R, n);
      return true;
    }
    if (!this.ready()) {
      if (!this.stalled) { this.stalled = true; this.report(); }
      this.renderClick(L, R, n);
      return true;
    }
    if (this.stalled) { this.stalled = false; this.resync(); this.report(); }

    for (let s = 0; s < this.gain.length; s++) for (let c = 0; c < 2; c++)
      this.gain[s][c] += (this.target[s][c] - this.gain[s][c]) * 0.12;

    const pitch = Math.pow(2, this.semi / 12);
    const direct = this.speed === 1 && this.semi === 0;
    if (direct) {
      const p = Math.round(this.pos);
      if (!this.all || this.all.length !== this.names.length) this.all = this.names.map((_, i) => i);
      this.mix(this.all, p, n, L, R);
      this.xfadeLoop(L, R, n, p);
    } else {
      this.lanes[0].render(L, R, n, this.speed, pitch);
      if (this.lanes[1]) this.lanes[1].render(L, R, n, this.speed, 1);
    }
    for (let i = 0; i < n; i++) {
      if (this.env < 1) this.env = Math.min(1, this.env + 0.004);
      L[i] = soft(L[i] * this.env); if (R !== L) R[i] = soft(R[i] * this.env);
    }

    this.pos += n * this.speed;
    while (this.nextBeat < this.beats.length && this.beats[this.nextBeat] < this.pos) {
      if (this.clickOn) this.startClick(this.downs[this.nextBeat]);
      this.nextBeat++;
    }
    this.renderClick(L, R, n);

    if (this.loop && this.pos >= this.loop[1] && this.pos - n * this.speed < this.loop[1]) {
      this.pos = this.loop[0] + (this.pos - this.loop[1]);
      this.findBeat();
      this.port.postMessage({ t: 'loop' });
    } else if (this.pos >= this.len) {
      this.playing = false; this.pos = 0; this.resync();
      this.port.postMessage({ t: 'end' }); this.report();
    }
    return true;
  }
  // 원속 재생의 반복 지점: B 직전 6ms 동안 A 직전 소리로 교차
  xfadeLoop(L, R, n, p) {
    if (!this.loop) return;
    const X = 256, [a, b] = this.loop;
    if (p + n <= b - X || p >= b || a < X) return;
    if (!this.tL) { this.tL = new Float32Array(128); this.tR = new Float32Array(128); }
    this.mix(this.all, Math.round(a - (b - p)), Math.min(n, 128), this.tL, this.tR);
    for (let i = 0; i < n && i < 128; i++) {
      const w = Math.max(0, Math.min(1, (p + i - (b - X)) / X));
      L[i] = L[i] * (1 - w) + this.tL[i] * w; R[i] = R[i] * (1 - w) + this.tR[i] * w;
    }
  }
}
function soft(x) {             // 0.9 이하는 그대로, 넘으면 부드럽게 제한
  const a = Math.abs(x);
  if (a <= 0.9) return x;
  return Math.sign(x) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
}
registerProcessor('stem-engine', Engine);
