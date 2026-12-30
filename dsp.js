// 분리·분석이 함께 쓰는 신호 처리
export class FFT {                              // 복소 FFT(2의 거듭제곱), 제자리 계산
  constructor(n) {
    this.n = n; this.cos = new Float64Array(n / 2); this.sin = new Float64Array(n / 2); this.rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { this.cos[i] = Math.cos(2 * Math.PI * i / n); this.sin[i] = Math.sin(2 * Math.PI * i / n); }
    const b = Math.log2(n);
    for (let i = 0; i < n; i++) this.rev[i] = (this.rev[i >> 1] >> 1) | ((i & 1) << (b - 1));
  }
  run(re, im, inverse = false) {
    const { n, cos, sin, rev } = this, sg = inverse ? 1 : -1;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let i = 0; i < n; i += 2) { const a = re[i + 1], b = im[i + 1]; re[i + 1] = re[i] - a; im[i + 1] = im[i] - b; re[i] += a; im[i] += b; }
    for (let len = 4; len <= n; len <<= 1) {
      const h = len >> 1, st = n / len;
      for (let i = 0; i < n; i += len) for (let k = 0, w = 0; k < h; k++, w += st) {
        const c = cos[w], s = sg * sin[w], p = i + k, q = p + h, a = re[q] * c - im[q] * s, b = re[q] * s + im[q] * c;
        re[q] = re[p] - a; im[q] = im[p] - b; re[p] += a; im[p] += b;
      }
    }
  }
}
export const hann = (n) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));

// 창 함수를 씌운 싱크 보간으로 표본율 변환
export function resample(x, from, to) {
  if (from === to) return x;
  const r = to / from, cut = Math.min(1, r) * 0.95, H = Math.ceil(16 / cut), n = Math.floor(x.length * r), out = new Float32Array(n), R = 256;
  const tab = new Float32Array((H + 1) * R + 2);
  for (let i = 0; i < tab.length; i++) { const t = i / R; tab[i] = t >= H ? 0 : (t ? Math.sin(Math.PI * t * cut) / (Math.PI * t) : cut) * (0.5 + 0.5 * Math.cos(Math.PI * t / H)); }
  if (r === 0.5) {                              // 절반으로 줄일 때는 계수가 고정이라 훨씬 빠르다
    const w = Float32Array.from({ length: H + 1 }, (_, k) => tab[k * R]), L = x.length;
    for (let i = 0; i < n; i++) {
      const p = 2 * i; let s = x[p] * w[0];
      if (p >= H && p + H < L) for (let k = 1; k <= H; k++) s += (x[p - k] + x[p + k]) * w[k];
      else for (let k = 1; k <= H; k++) s += ((p >= k ? x[p - k] : 0) + (p + k < L ? x[p + k] : 0)) * w[k];
      out[i] = s;
    }
    return out;
  }
  for (let i = 0; i < n; i++) {
    const p = i / r, a = Math.max(0, Math.ceil(p - H)), b = Math.min(x.length - 1, Math.floor(p + H)); let s = 0;
    for (let k = a; k <= b; k++) s += x[k] * tab[(Math.abs(p - k) * R + 0.5) | 0];
    out[i] = s;
  }
  return out;
}
