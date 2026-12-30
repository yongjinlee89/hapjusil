// Demucs 6스템: STFT → ONNX → 역STFT
import { FFT, hann } from './dsp.js';
export const LEN = 343980, FR = 336, BINS = 2048, N = 4096, HOP = 1024, PAD = 1536;
export const ORDER = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
const fft = new FFT(N), win = hann(N), K = Math.sqrt(N), re = new Float64Array(N), im = new Float64Array(N);

export function forward(mix) {                  // mix: [L..., R...] → (1,4,2048,336)
  const out = new Float32Array(4 * BINS * FR), A = BINS * FR;
  const at = (c, i) => mix[c * LEN + (i < 0 ? -i : i >= LEN ? 2 * LEN - 2 - i : i)];
  for (let t = 0; t < FR; t++) {
    for (let i = 0; i < N; i++) { const p = t * HOP + i - PAD; re[i] = at(0, p) * win[i]; im[i] = at(1, p) * win[i]; }
    fft.run(re, im);                            // 두 채널을 실수·허수에 실어 한 번에 변환
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) % N, o = k * FR + t, s = 0.5 / K;
      out[o] = (re[k] + re[j]) * s; out[A + o] = (im[k] - im[j]) * s;
      out[2 * A + o] = (im[k] + im[j]) * s; out[3 * A + o] = (re[j] - re[k]) * s;
    }
  }
  return out;
}
export function inverse(spec, wave) {           // spec(6,4,2048,336)를 wave(6,2,LEN)에 더한다
  const A = BINS * FR, g = K / 1.5 / N;
  for (let s = 0; s < 6; s++) {
    const b = s * 4 * A, w = s * 2 * LEN;
    for (let t = 0; t < FR; t++) {
      re[BINS] = im[BINS] = 0;
      for (let k = 0; k < BINS; k++) {
        const o = b + k * FR + t, lr = spec[o], li = k ? spec[o + A] : 0, rr = spec[o + 2 * A], ri = k ? spec[o + 3 * A] : 0;
        re[k] = lr - ri; im[k] = li + rr;
        if (k) { re[N - k] = lr + ri; im[N - k] = rr - li; }
      }
      fft.run(re, im, true);
      const p = t * HOP - PAD, i0 = Math.max(0, -p), i1 = Math.min(N, LEN - p);
      for (let i = i0; i < i1; i++) { const q = win[i] * g; wave[w + p + i] += re[i] * q; wave[w + LEN + p + i] += im[i] * q; }
    }
  }
  return wave;
}
