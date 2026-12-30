// BS-RoFormer SW 6스템(고음질): 짧은 푸리에 변환과 마스크 곱셈. 배열 순서는 [프레임][주파수][좌우][실수,허수]
import { FFT, hann } from './dsp.js';
export const LEN = 176400, FR = 345, W = 4100;
export const ORDER = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];
const N = 2048, HOP = 512, H = N / 2, fft = new FFT(N), win = hann(N), re = new Float64Array(N), im = new Float64Array(N);
let norm;

export function forward(x) {                    // [L..., R...] → spec
  const out = new Float32Array(FR * W), at = (c, i) => x[c * LEN + (i < 0 ? -i : i >= LEN ? 2 * LEN - 2 - i : i)];
  for (let t = 0; t < FR; t++) {
    for (let i = 0; i < N; i++) { const p = t * HOP + i - H; re[i] = at(0, p) * win[i]; im[i] = at(1, p) * win[i]; }
    fft.run(re, im);
    for (let k = 0, o = t * W; k <= H; k++, o += 4) { const j = (N - k) % N; out[o] = (re[k] + re[j]) / 2; out[o + 1] = (im[k] - im[j]) / 2; out[o + 2] = (im[k] + im[j]) / 2; out[o + 3] = (re[j] - re[k]) / 2; }
  }
  return out;
}
export function inverse(mask, spec) {           // mask (6,T,W) × spec → 소리 (6,2,LEN)
  if (!norm) { norm = new Float32Array(LEN); for (let t = 0; t < FR; t++) for (let i = 0; i < N; i++) { const p = t * HOP + i - H; if (p >= 0 && p < LEN) norm[p] += win[i] * win[i]; } }
  const out = new Float32Array(12 * LEN);
  for (let s = 0; s < 6; s++) {
    const w = s * 2 * LEN;
    for (let t = 0; t < FR; t++) {
      for (let k = 0, a = t * W, b = (s * FR + t) * W; k <= H; k++, a += 4, b += 4) {
        const e = k === 0 || k === H, lr = mask[b] * spec[a] - mask[b + 1] * spec[a + 1], rr = mask[b + 2] * spec[a + 2] - mask[b + 3] * spec[a + 3];
        const li = e ? 0 : mask[b] * spec[a + 1] + mask[b + 1] * spec[a], ri = e ? 0 : mask[b + 2] * spec[a + 3] + mask[b + 3] * spec[a + 2];
        re[k] = lr - ri; im[k] = li + rr; if (!e) { re[N - k] = lr + ri; im[N - k] = rr - li; }
      }
      fft.run(re, im, true);
      const p = t * HOP - H, i0 = Math.max(0, -p), i1 = Math.min(N, LEN - p);
      for (let i = i0; i < i1; i++) { const q = win[i] / N; out[w + p + i] += re[i] * q; out[w + LEN + p + i] += im[i] * q; }
    }
    for (let i = 0; i < LEN; i++) { const g = 1 / Math.max(1e-3, norm[i]); out[w + i] *= g; out[w + LEN + i] *= g; }
  }
  return out;
}
