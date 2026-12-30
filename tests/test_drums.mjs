// 합성 드럼으로 타격 종류를 맞히는지 확인: node tests/test_drums.mjs [실제 드럼 f32]
import { readFileSync } from 'node:fs';
import { drumHits } from '../web/music.js';
const SR = 44100; let seed = 5; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, ns = () => 2 * rnd() - 1;
const bp = (n, f, q) => { const w = 2 * Math.PI * f / SR, al = Math.sin(w) / 2 / q, a0 = 1 + al, c = Math.cos(w); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; return Float32Array.from({ length: n }, () => { const x = ns(), y = (al * x - al * x2 + 2 * c * y1 - (1 - al) * y2) / a0; x2 = x1; x1 = x; y2 = y1; y1 = y; return y; }); };
const ring = (fs, tau) => Float32Array.from({ length: 6000 }, (_, i) => fs.reduce((s, [f, a]) => s + a * Math.sin(2 * Math.PI * f * i / SR), 0) * Math.exp(-i / SR / tau));
const noise = (f, q, tau, len) => bp(Math.round(len * SR), f, q).map((v, i) => v * Math.exp(-i / SR / tau)), mix = (...a) => Float32Array.from({ length: Math.max(...a.map((x) => x.length)) }, (_, i) => a.reduce((s, x) => s + (x[i] || 0), 0));
const KIT = { 36: () => { let p = 0; return Float32Array.from({ length: 30000 }, (_, i) => { p += 2 * Math.PI * (50 + 90 * Math.exp(-i / 900)) / SR; return 0.9 * Math.sin(p) * Math.exp(-i / 3500); }); }, 38: () => mix(ring([[185, 0.35], [330, 0.2]], 0.06), noise(3500, 0.5, 0.07, 0.4)), 42: () => noise(10500, 1.2, 0.03, 0.2).map((v) => v * 0.6), 45: () => ring([[150, 0.6], [225, 0.2]], 0.12),
  스틱: () => ring([[2350, 0.3], [3700, 0.2], [5200, 0.1]], 0.007), 림: () => ring([[480, 0.15], [1750, 0.35], [2600, 0.2]], 0.012), 삐: () => ring([[1000, 0.4]], 0.02).map((v, i) => (i < 1500 ? v : 0)), 작은스틱: () => ring([[2350, 0.06], [3700, 0.04]], 0.007) };
let bad = 0; const step = 0.25;
const play = (pat) => { const x = new Float32Array(Math.round((pat.length * step + 1) * SR)); pat.forEach((h, i) => h.forEach((k) => { const g = 0.8 + 0.2 * rnd(); KIT[k]().forEach((v, j) => { x[Math.round((0.3 + i * step) * SR) + j] += v * g * 0.6; }); })); for (let i = 0; i < x.length; i++) x[i] += 0.0004 * ns(); return x; };
const beat = [[36, 42], [42], [38, 42], [42], [36, 42], [36, 42], [38, 42], [42]], rep = (a, n) => Array.from({ length: n }, () => a).flat(), four = (k) => [[k], [], [k], [], [k], [], [k], []];
const CASE = { '스틱 카운트 뒤 연주': [...four('스틱'), ...rep(beat, 6)], '작은 스틱 카운트': [...four('작은스틱'), ...rep(beat, 6)], '삐 소리 카운트': [...four('삐'), ...rep(beat, 6)], '림 클릭 박자': rep([[36, 42], [42], ['림', 42], [42], [36, 42], [42], ['림', 42], [42]], 6), '림만': rep([[36], [], ['림'], []], 10), '클릭 없는 연주': [...rep(beat, 5), [45], [45], [45], [45]] };
for (const [name, pat] of Object.entries(CASE)) {
  const got = drumHits(play(pat)), id = (k) => (typeof k === 'string' && isNaN(k) ? 37 : +k), c = {};
  for (const p of [36, 37, 38, 42, 45]) { const w = pat.flatMap((h, i) => (h.some((k) => id(k) === p) ? [0.3 + i * step] : [])), g = got.filter((n) => n[2] === p).map((n) => n[0]), hit = w.filter((t) => g.some((u) => Math.abs(u - t) < 0.05)).length; if (w.length || g.length) c[p] = [hit, w.length, g.length]; }
  const ok = Object.entries(c).every(([p, [h, w, g]]) => (p === '37' ? h >= 0.95 * w && g <= h + 1 : h >= 0.85 * w && g <= w * 1.15 + 1)); bad += !ok; console.log(ok ? 'OK  ' : 'FAIL', name, Object.entries(c).map(([p, v]) => `${{ 36: '킥', 37: '클릭', 38: '스네어', 42: '하이햇', 45: '탐' }[p]} ${v[0]}/${v[1]} (찾음 ${v[2]})`).join(', '));
}
if (process.argv[2]) { const b = readFileSync(process.argv[2]), x = new Float32Array(b.buffer, b.byteOffset, b.length / 4), c = {}; drumHits(x).forEach((n) => { c[n[2]] = (c[n[2]] || 0) + 1; }); console.log('실제 곡', JSON.stringify(c)); }
process.exit(bad ? 1 : 0);
