// 박자·코드·채보. server/analyze.py, server/transcribe.py와 같은 규칙을 브라우저에서 계산한다.
import { FFT, hann, resample } from './dsp.js';
const SR = 44100, TICK = 12;
const mod = (a, n) => ((a % n) + n) % n;
export const pct = (a, p) => { if (!a.length) return 0; const s = Float64Array.from(a).sort(), i = (s.length - 1) * p / 100, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
const median = (a) => pct(a, 50);
const rint = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };   // numpy와 같은 짝수 반올림

// ---------- 멜 스펙트럼 ----------
const hz2mel = (f) => (f < 1000 ? f * 3 / 200 : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
const mel2hz = (m) => (m < 15 ? m * 200 / 3 : 1000 * Math.exp((m - 15) * Math.log(6.4) / 27));
function melBank(sr, nfft, n, lo, hi, area) {   // 각 필터의 [시작 빈, 가중치]
  const a = hz2mel(lo), b = hz2mel(hi), p = Array.from({ length: n + 2 }, (_, i) => mel2hz(a + (b - a) * i / (n + 1)));
  return Array.from({ length: n }, (_, i) => {
    const w = []; let s = -1;
    for (let k = 0; k <= nfft / 2; k++) { const f = k * sr / nfft, v = Math.max(0, Math.min((f - p[i]) / (p[i + 1] - p[i]), (p[i + 2] - f) / (p[i + 2] - p[i + 1]))); if (v > 0) { if (s < 0) s = k; w.push(area ? v * 2 / (p[i + 2] - p[i]) : v); } else if (s >= 0) break; }
    return [Math.max(0, s), Float32Array.from(w)];
  });
}
// 프레임마다 파워 스펙트럼을 넘겨준다. 실수 신호 두 프레임을 FFT 한 번으로 처리한다.
function frames(x, nfft, hop, reflect, cb) {
  const f = new FFT(nfft), w = hann(nfft), re = new Float64Array(nfft), im = new Float64Array(nfft), n = 1 + Math.floor(x.length / hop), h = nfft / 2;
  const pw = [new Float64Array(h + 1), new Float64Array(h + 1)], L = x.length;
  const at = (i) => (i >= 0 && i < L ? x[i] : reflect ? x[i < 0 ? Math.min(L - 1, -i) : Math.max(0, 2 * L - 2 - i)] : 0);
  for (let t = 0; t < n; t += 2) {
    const a = t * hop - h, b = a + hop;
    if (a >= 0 && b + nfft <= L) for (let i = 0; i < nfft; i++) { re[i] = x[a + i] * w[i]; im[i] = x[b + i] * w[i]; }
    else for (let i = 0; i < nfft; i++) { re[i] = at(a + i) * w[i]; im[i] = t + 1 < n ? at(b + i) * w[i] : 0; }
    f.run(re, im);
    for (let k = 0; k <= h; k++) {
      const j = (nfft - k) % nfft, p = re[k] + re[j], q = im[k] - im[j], r = im[k] + im[j], s = re[j] - re[k];
      pw[0][k] = (p * p + q * q) / 4; pw[1][k] = (r * r + s * s) / 4;
    }
    cb(t, pw[0]); if (t + 1 < n) cb(t + 1, pw[1]);
  }
  return n;
}

// ---------- 박자 ----------
export function beatMel(x) {                    // x: 22050Hz 모노 → [프레임 수, 로그 멜(프레임×128)]
  const bank = melBank(22050, 1024, 128, 30, 11000, false), n = 1 + Math.floor(x.length / 441), out = new Float32Array(n * 128);
  frames(x, 1024, 441, true, (t, p) => { for (let m = 0; m < 128; m++) { const [s, w] = bank[m]; let v = 0; for (let i = 0; i < w.length; i++) v += w[i] * Math.sqrt(p[s + i]); out[t * 128 + m] = Math.log1p(1000 * v / 32); } });
  return [n, out];
}
export async function findBeats(x, run, raw) {       // run(mel 1500×128) → [beat, downbeat]
  const [n, mel] = beatMel(x), C = 1500, B = 6, beat = new Float32Array(n).fill(-1000), down = new Float32Array(n).fill(-1000), starts = [];
  for (let s = -B; s < n - B; s += C - 2 * B) starts.push(s);
  if (n > C - 2 * B) starts[starts.length - 1] = n - (C - B);
  for (const s of starts.reverse()) {
    const buf = new Float32Array(C * 128), a = Math.max(0, s), b = Math.min(n, s + C);
    buf.set(mel.subarray(a * 128, b * 128), (a - s) * 128);
    const [p, q] = await run(buf);
    for (let i = B; i < C - B; i++) if (s + i < n) { beat[s + i] = p[i]; down[s + i] = q[i]; }
  }
  const pick = (v) => {
    const f = [];
    for (let i = 0; i < n; i++) { if (v[i] <= 0) continue; let top = true; for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) if (v[k] > v[i]) { top = false; break; } if (top) f.push(i); }
    const r = []; let c = 1;
    for (const i of f) { if (r.length && i - r[r.length - 1] <= 1) { c++; r[r.length - 1] += (i - r[r.length - 1]) / c; } else { r.push(i); c = 1; } }
    return r.map((i) => i / 50);
  };
  let b = pick(beat), d = pick(down);
  if (raw && b.length >= 8) return { b, d };
  if (b.length < 8) { b = []; for (let t = 0; t < x.length / 22050; t += 0.5) b.push(t); d = b.filter((_, i) => i % 4 === 0); }
  return raw ? { b, d: [] } : fillBeats(b, d);
}
export function fillBeats(b, d) {
  const dif = (a) => a.slice(1).map((v, i) => v - a[i]), med = median(dif(b)), out = [b[0]];
  for (const x of b.slice(1)) {
    const last = out[out.length - 1], gap = x - last, loc = out.length > 4 ? median(dif(out.slice(-9))) : med, k = rint(gap / loc);
    for (let i = 1; i < k; i++) out.push(last + gap * i / k);
    out.push(x);
  }
  const near = (x) => out.reduce((m, v, i) => (Math.abs(v - x) < Math.abs(out[m] - x) ? i : m), 0);
  const idx = d.length ? [...new Set(d.map(near))].sort((p, q) => p - q) : out.map((_, i) => i).filter((i) => i % 4 === 0);
  const cnt = {}; dif(idx).forEach((v) => { cnt[v] = (cnt[v] || 0) + 1; });
  let meter = +(Object.keys(cnt).map(Number).sort((p, q) => cnt[q] - cnt[p] || p - q)[0] ?? 4);
  if (meter < 2 || meter > 7) meter = 4;
  const dn = [idx[0]], end = () => dn[dn.length - 1];
  for (const x of idx.slice(1)) { while (x - end() >= 2 * meter) dn.push(end() + meter); if (x - end() >= 2) dn.push(x); }
  while (out.length - end() > meter) dn.push(end() + meter);
  while (dn[0] >= meter) dn.unshift(dn[0] - meter);
  if (dn[0] > 0) dn.unshift(0);
  return { beats: out.map((v) => +v.toFixed(4)), downs: dn, meter };
}

// ---------- 음 확률(Basic Pitch) ----------
const WIN = 43844, OV = 30 * 256, STEP = WIN - OV;
export const frameTime = (f) => Math.floor(f / 142) * (STEP / 22050) + (f % 142) * 256 / 22050;
export async function posteriors(x, run) {      // run(묶음 데이터, 개수) → [note, onset] (개수×172×88)
  const pad = OV / 2, n = Math.ceil((x.length + pad) / STEP), F = Math.floor(x.length / STEP * 142);
  const N = new Float32Array(n * 142 * 88), O = new Float32Array(n * 142 * 88), B = 8;
  for (let i = 0; i < n; i += B) {
    const c = Math.min(B, n - i), buf = new Float32Array(c * WIN);
    for (let j = 0; j < c; j++) { const s = (i + j) * STEP - pad, a = Math.max(0, s), b = Math.min(x.length, s + WIN); if (b > a) buf.set(x.subarray(a, b), j * WIN + a - s); }
    const [p, q] = await run(buf, c);
    for (let j = 0; j < c; j++) { const s = (j * 172 + 15) * 88, e = s + 142 * 88; N.set(p.subarray(s, e), (i + j) * 142 * 88); O.set(q.subarray(s, e), (i + j) * 142 * 88); }
  }
  return { N: N.subarray(0, Math.min(F, n * 142) * 88), O: O.subarray(0, Math.min(F, n * 142) * 88), F: Math.min(F, n * 142) };
}

function mono({ N, O, F }, lo, hi) {
  const m = hi - lo + 1, E = new Float64Array(m + 1), bk = new Uint8Array(F * (m + 1)); let V = new Float64Array(m + 1), W = new Float64Array(m + 1);
  const P = (f, k) => N[f * 88 + lo - 21 + k], On = (f, k) => O[f * 88 + lo - 21 + k];
  const em = (f) => { for (let k = 0; k < m; k++) E[k] = Math.log(P(f, k) + 1e-3); E[m] = Math.log(0.28); };
  em(0); V.set(E);
  for (let f = 1; f < F; f++) {
    em(f);
    for (let k = 0; k <= m; k++) {
      let b = -Infinity, w = 0;
      for (let j = 0; j <= m; j++) { const s = V[j] - (j === k ? 0 : j === m || k === m ? 1.6 : 2.2 + 0.03 * Math.abs(j - k)); if (s > b) { b = s; w = j; } }
      W[k] = b + E[k]; bk[f * (m + 1) + k] = w;
    }
    [V, W] = [W, V];
  }
  const st = new Uint8Array(F); st[F - 1] = V.indexOf(Math.max(...V));
  for (let f = F - 1; f > 0; f--) st[f - 1] = bk[f * (m + 1) + st[f]];
  const out = [];
  for (let i = 0; i < F;) {
    const k = st[i]; let j = i + 1;
    while (j < F && st[j] === k) {
      if (k < m && j - i > 7 && On(j, k) > 0.45) { let mx = 0; for (let q = Math.max(0, j - 3); q < Math.min(F, j + 4); q++) mx = Math.max(mx, On(q, k)); if (On(j, k) === mx) break; }
      j++;
    }
    if (k < m && j - i >= 6) { let s = 0; for (let q = i; q < j; q++) s += P(q, k); out.push([i, j, k + lo, s / (j - i)]); }
    i = j;
  }
  return out;
}
function poly({ N, O, F }, lo, hi, limit, onTh, frTh) {
  const ok = (p) => p >= lo - 21 && p <= hi - 21, P = (f, p) => (ok(p) ? N[f * 88 + p] : 0), On = new Float32Array(F * 88), D = new Float32Array(F * 88);
  let om = 0, dm = 0;
  for (let f = 0; f < F; f++) for (let p = lo - 21; p <= hi - 21; p++) { const i = f * 88 + p; On[i] = O[i]; om = Math.max(om, O[i]); if (f > 1) { D[i] = Math.max(0, Math.min(N[i] - N[i - 88], N[i] - N[i - 176])); dm = Math.max(dm, D[i]); } }
  if (dm > 0) for (let i = 176; i < F * 88; i++) On[i] = Math.max(On[i], D[i] * om / dm);
  const ev = [], nxt = {};
  for (let f = F - 2; f > 0; f--) for (let p = hi - 21; p >= lo - 21; p--) {
    const v = On[f * 88 + p]; if (!(v > onTh && v > On[(f - 1) * 88 + p] && v >= On[(f + 1) * 88 + p])) continue;
    const stop = nxt[p] ?? F; let e = f, low = 0;
    while (e < stop && low < 8) { low = P(e, p) < frTh ? low + 1 : 0; e++; }
    e -= low;
    if (e - f >= 6) { let s = 0; for (let q = f; q < e; q++) s += P(q, p); ev.push([f, e, p + 21, s / (e - f)]); nxt[p] = f; }
  }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const around = (list, i, f) => { const r = []; for (let j = i; j >= 0 && f - list[j][0] <= 3; j--) r.push(list[j]); for (let j = i + 1; j < list.length && list[j][0] - f <= 3; j++) r.push(list[j]); return r; };
  const keep = ev.filter((n, i) => !around(ev, i, n[0]).some((g) => [12, 19, 24, 28, 31].includes(n[2] - g[2]) && n[3] < 0.62 * g[3]));
  return keep.filter((n, i) => around(keep, i, n[0]).filter((g) => g[3] > n[3]).length < limit);
}

// ---------- 드럼 ----------
export function drumHits(x) {                   // x: 44100Hz 모노
  const hop = 256, fps = SR / hop, n = 1 + Math.floor(x.length / hop), bank = melBank(SR, 2048, 128, 0, SR / 2, true), M = new Float32Array(n * 128);
  const E = Array.from({ length: 5 }, () => new Float32Array(n)), R = [[35, 110], [110, 350], [1500, 6000], [7500, 16000], [600, 6000]].map((r) => r.map((f) => Math.ceil(f * 2048 / SR)));
  let top = -Infinity;
  frames(x, 2048, hop, false, (t, p) => {
    R.forEach(([a, b], c) => { let s = 0; for (let k = a; k < b; k++) s += p[k]; E[c][t] = 10 * Math.log10(s + 1e-6); });
    for (let m = 0; m < 128; m++) { const [s, w] = bank[m]; let v = 0; for (let i = 0; i < w.length; i++) v += w[i] * p[s + i]; v = 10 * Math.log10(Math.max(1e-10, v)); M[t * 128 + m] = v; if (v > top) top = v; }
  });
  const env = new Float32Array(n), sh = 1 + Math.floor(2048 / (2 * hop)); let lo = Infinity, hi = -Infinity;
  for (let t = 1; t < n; t++) { let s = 0; for (let m = 0; m < 128; m++) s += Math.max(0, Math.max(top - 80, M[t * 128 + m]) - Math.max(top - 80, M[(t - 1) * 128 + m])); if (t - 1 + sh < n) env[t - 1 + sh] = s / 128; }
  for (const v of env) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < n; i++) env[i] = (env[i] - lo) / (hi - lo + 1e-12);
  const on = []; let last = -99;                // librosa.onset_detect 기본값과 같은 기준
  for (let i = 0; i < n; i++) {
    let mx = 0, s = 0; const a = Math.max(0, i - 17), b = Math.min(n, i + 18);
    for (let k = Math.max(0, i - 5); k <= i; k++) mx = Math.max(mx, env[k]);
    for (let k = a; k < b; k++) s += env[k];
    if (env[i] === mx && env[i] > 0 && env[i] >= s / (b - a) + 0.07 && i - last > 5) { on.push(i); last = i; }
  }
  const H = E[3], fl = H.map((v, i) => Math.max(0, v - H[Math.max(0, i - 3)]));
  for (let i = 0; i < n; i++) { if (fl[i] <= 8) continue; let t = true; for (let k = Math.max(0, i - 6); k <= Math.min(n - 1, i + 6); k++) if (fl[k] > fl[i]) { t = false; break; } if (t && on.every((o) => Math.abs(o - i) > 6)) on.push(i); }
  on.sort((a, b) => a - b);
  const mm = (e, a, b, f) => { let r = e[Math.max(0, a)]; for (let k = Math.max(0, a); k < Math.min(n, b); k++) r = f(r, e[k]); return r; };
  const ev = on.map((i) => { const lv = E.map((e) => mm(e, i, i + 8, Math.max)); return [i, lv, lv.map((v, c) => v - mm(E[c], i - 6, Math.max(1, i - 2), Math.min))]; });
  if (!ev.length) return [];
  // 스틱 카운트·림·메트로놈처럼 짧게 '딱' 하는 소리: 몸통 울림이 없고 중고음이 금세 사라진다
  const click = (i, [k, t, s, h, c], uc) => {
    if (uc < 14 || c < T[4] - 30 || c - t < 6 || c - h < -3) return false;
    if (c - h < 3) return c - t > 12 && c - E[4][Math.min(n - 1, i + 8)] > 18;          // 하이햇과 함께 친 림
    let q = Infinity; for (let z = i + 8; z <= Math.min(n - 1, i + 14); z++) q = Math.min(q, E[4][z]);
    return c - q > Math.min(24, 0.8 * uc);
  };
  const T = [0, 1, 2, 3, 4].map((c) => pct(ev.map((e) => e[1][c]), 95)), out = [];
  for (const [i, lv, [uk, ut, us, uh, uc]] of ev) {
    const [k, t, s, h, c0] = lv, hit = [], low = k - t, ck = click(i, lv, uc);
    if (uk > 10 && k > T[0] - 14 && low > 0) { hit.push(36); if (low < 5 && s > T[2] - 3 && us > 10) hit.push(38); }
    else if (ck) hit.push(37);
    else if (ut > 5 && t > T[1] - 14) hit.push(s - t > -16 && us > 6 && s > T[2] - 12 ? 38 : 45);
    if (uh > 8 && h > T[3] - 14 && !(ck && c0 - h > 14)) {
      const j = Math.min(i + Math.floor(0.35 * fps), n - 1); let q = 0, c = 0; for (let z = Math.max(i + 8, j - 6); z <= j; z++) { q += H[z]; c++; }
      if (h > T[3] - 1 && c && h - q / c < 9 && !hit.includes(38)) hit.push(49); else if (!hit.includes(38) || h - s > -9) hit.push(42);
    }
    for (const p of hit) out.push([i / fps, i / fps + 0.1, p, 0.8]);
  }
  return out;
}

// ---------- 박자 격자에 맞추기 ----------
export function quantize(notes, b) {
  if (!notes.length) return [];
  const n = b.length, s0 = b[1] - b[0], s1 = b[n - 1] - b[n - 2];
  const pos = (t) => { if (t <= b[0]) return Math.max(-8, (t - b[0]) / s0); if (t >= b[n - 1]) return Math.min(n + 7, n - 1 + (t - b[n - 1]) / s1); let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; } return lo + (t - b[lo]) / (b[hi] - b[lo]); };
  const st = notes.map((x) => pos(x[0])), en = notes.map((x) => pos(x[1])), beat = st.map((v) => Math.floor(v + 0.125)), by = new Map(), trip = new Set();
  st.forEach((v, i) => { if (!by.has(beat[i])) by.set(beat[i], new Set()); by.get(beat[i]).add(Math.round((v - beat[i]) * 100) / 100); });
  for (const [k, set] of by) { const fr = [...set]; if (fr.length < 2) continue; const err = (g) => fr.reduce((s, f) => s + Math.abs(f * g - rint(f * g)), 0) / fr.length / g; if (err(3) < 0.5 * err(4) && fr.some((f) => Math.abs(f - rint(f)) > 0.2)) trip.add(k); }
  const seen = new Map(), out = [];
  notes.forEach((x, i) => {
    const k = beat[i], g = trip.has(k) ? 4 : 3, q = Math.max(0, k * TICK + rint((st[i] - k) * TICK / g) * g), e = Math.max(q + g, rint(en[i] * TICK / 3) * 3), id = q + '/' + x[2];
    if (seen.has(id)) { const o = out[seen.get(id)]; o.e = Math.max(o.e, e); return; }
    seen.set(id, out.length); out.push({ q, e, p: x[2], v: +x[3].toFixed(2), t: +x[0].toFixed(3), d: +(x[1] - x[0]).toFixed(3) });
  });
  return out.sort((a, c) => a.q - c.q || a.p - c.p);
}
// 음의 시작을 그 음 높이의 소리가 가장 크게 커지는 순간으로 옮긴다(모델의 시작점은 ±50ms까지 흔들린다).
function attacks(y) {
  const H = 128, K = 320, n = 1 + Math.floor(y.length / H), P = new Float32Array(n * K);
  frames(y, 1024, H, false, (t, p) => { for (let k = 0; k < K; k++) P[t * K + k] = Math.log(p[k] + 1e-4); });
  return (t, midi) => {
    const f0 = 440 * 2 ** ((midi - 69) / 12) * 1024 / 22050, bins = new Set(); for (let h = 1; h <= 5; h++) { const k = Math.round(f0 * h); if (k > 0 && k < K) bins.add(k); }
    const c = Math.round(t * 22050 / H); let best = 0, at = c;
    for (let i = Math.max(4, c - 12); i <= Math.min(n - 5, c + 12); i++) { let v = 0; for (const k of bins) v += Math.max(0, P[(i + 4) * K + k] - P[(i - 4) * K + k]); v *= 1 - 0.03 * Math.abs(i - c); if (v > best) { best = v; at = i; } }
    return best > 1.2 * bins.size ? at * H / 22050 : t;
  };
}
const RANGE = { bass: [28, 67], guitar: [38, 88], vocals: [40, 84], piano: [21, 108], other: [28, 100] };
export async function transcribe(stem, x, beats, run) {   // x: 44100Hz 모노
  if (stem === 'drums') return quantize(drumHits(x), beats);
  let g = 0; for (const v of x) g = Math.max(g, Math.abs(v));
  if (g < 1e-3) return [];
  const y = resample(x, SR, 22050); for (let i = 0; i < y.length; i++) y[i] *= 0.9 / g;
  const post = await posteriors(y, run), [lo, hi] = RANGE[stem];
  let ev = stem === 'bass' || stem === 'vocals' ? mono(post, lo, hi) : poly(post, lo, hi, stem === 'piano' ? 10 : 6, 0.5, 0.3);
  const env = ev.map(([f]) => { const a = Math.floor(frameTime(f) * SR); let s = 0, c = 0; for (let i = a; i < Math.min(x.length, a + 4410); i++) { s += x[i] * x[i]; c++; } return Math.sqrt(s / (c || 1)); }), th = 0.05 * pct(env, 90);
  ev = ev.filter((_, i) => env[i] > th);
  const at = attacks(y);
  return quantize(ev.map(([f, e, p, a]) => { const t = at(frameTime(f), p); return [t, Math.max(t + 0.05, frameTime(e)), p, a]; }), beats);
}

// ---------- 코드 ----------
const QUAL = [['', [0, 4, 7], 0], ['m', [0, 3, 7], 0], ['7', [0, 4, 7, 10], -0.05], ['m7', [0, 3, 7, 10], -0.04], ['maj7', [0, 4, 7, 11], -0.05], ['sus4', [0, 5, 7], -0.07], ['dim', [0, 3, 6], -0.08], ['5', [0, 7], 0]];
const unit = (v) => { const s = Math.hypot(...v) + 1e-9; return v.map((x) => x / s); };
export async function harmony(harm, bass, beats, downs, run) {   // 둘 다 22050Hz 모노
  const nb = beats.length, edge = [...beats, 2 * beats[nb - 1] - beats[nb - 2]];
  const chroma = async (x) => {
    const C = beats.map(() => new Array(12).fill(0)); let g = 0; for (const v of x) g = Math.max(g, Math.abs(v)); if (g < 1e-3) return C;
    const { N, F } = await posteriors(x.map((v) => v * 0.9 / g), run); let b = 0; const c = new Array(nb).fill(0);
    for (let f = 0; f < F; f++) { const t = frameTime(f); while (b < nb && t >= edge[b + 1]) b++; if (b >= nb) break; if (t < edge[b]) continue; c[b]++; for (let p = 0; p < 88; p++) { const v = N[f * 88 + p]; if (v > 0.15) C[b][(p + 21) % 12] += v; } }
    return C.map((r, i) => r.map((v) => v / (c[i] || 1)));
  };
  const rms = (x) => beats.map((_, i) => { const a = Math.floor(edge[i] * 22050), e = Math.min(x.length, Math.floor(edge[i + 1] * 22050)); let s = 0; for (let k = a; k < e; k++) s += x[k] * x[k]; return Math.sqrt(s / Math.max(1, e - a)); });
  const ch = await chroma(harm), cb = await chroma(bass), ah = rms(harm), ab = rms(bass), ph = pct(ah, 90), pb = Math.max(ph, pct(ab, 90));
  const T = QUAL.flatMap(([q, iv, pr]) => Array.from({ length: 12 }, (_, r) => { const t = new Array(12).fill(0); iv.forEach((i, k) => { t[(r + i) % 12] = k < 3 ? 1 : 0.7; }); return { r, q, pr, t: unit(t) }; })), m = T.length;
  const tot = new Array(12).fill(0), S = beats.map((_, i) => {
    const B = unit(cb[i]), C = unit(ch[i].map((v, k) => v + 0.5 * cb[i][k])), thin = ah[i] < 0.2 * ph || Math.max(...ch[i]) < 0.05, quiet = Math.max(ah[i], ab[i]) < 0.03 * pb;
    if (!quiet) C.forEach((v, k) => { tot[k] += v; });
    return [...T.map((c) => (c.q === '5' ? (thin ? B[c.r] * 1.2 : -1) : c.t.reduce((s, v, k) => s + v * C[k], 0) + 0.18 * B[c.r] + c.pr - (thin ? 0.5 : 0))), quiet ? 2 : 0.35];
  });
  const dn = new Set(downs), bk = []; let V = S[0].slice();
  for (let i = 1; i < nb; i++) { const pen = dn.has(i) ? 0.12 : 0.3, mx = Math.max(...V), j = V.indexOf(mx); bk[i] = V.map((v, k) => (v >= mx - pen ? k : j)); V = V.map((v, k) => (v >= mx - pen ? v : mx - pen) + S[i][k]); }
  const path = [V.indexOf(Math.max(...V))]; for (let i = nb - 1; i > 0; i--) path.unshift(bk[i][path[0]]);
  const prof = [[6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]].map((p) => { const a = p.reduce((s, v) => s + v) / 12; return unit(p.map((v) => v - a)); });
  let best = -Infinity, key = { root: 0, mode: 'major' };
  prof.forEach((p, k) => { for (let r = 0; r < 12; r++) { const c = tot.reduce((s, v, i) => s + v * p[mod(i - r, 12)], 0); if (c > best) { best = c; key = { root: r, mode: k ? 'minor' : 'major' }; } } });
  const chords = []; path.forEach((p, i) => { if (i && p === path[i - 1]) return; chords.push({ b: i, root: p === m ? null : T[p].r, q: p === m ? '' : T[p].q }); });
  return { chords, key };
}

// ---------- MIDI ----------
export function midiFile(notes, stem, bpm) {
  const D = 480, us = Math.round(6e7 / bpm), ch = stem === 'drums' ? 9 : 0, prog = { bass: 33, guitar: 25, vocals: 52, piano: 0, other: 48, drums: 0 }[stem], tk = (t) => Math.round(t * bpm / 60 * D);
  const ev = notes.flatMap((n) => [[tk(n.t), 1, 0x90 | ch, n.p, Math.min(127, Math.round(50 + n.v * 70))], [tk(n.t + Math.max(0.05, n.d)), 0, 0x80 | ch, n.p, 0]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const vl = (v) => { const r = [v & 127]; while (v >>= 7) r.unshift((v & 127) | 128); return r; }, d = [0, 0xff, 0x51, 3, us >> 16, (us >> 8) & 255, us & 255, 0, 0xc0 | ch, prog]; let last = 0;
  for (const [t, , a, b, c] of ev) { d.push(...vl(t - last), a, b, c); last = t; }
  d.push(0, 0xff, 0x2f, 0);
  const u32 = (v) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
  return Uint8Array.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, D >> 8, D & 255, 77, 84, 114, 107, ...u32(d.length), ...d]);
}
