// 정답을 아는 연주를 사람처럼 흔들어 악보가 되는지 확인: node tests/test_rhythm.mjs
import { makeGrid, toGrid } from '../web/rhythm.js';
import { quantize, fillBeats } from '../web/music.js';
import { toTex } from '../web/tab.js';
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd()), pick = (a) => a[Math.floor(rnd() * a.length)];
const f1 = (ref, got) => { const r = new Set(ref.map((n) => n.q + '/' + n.p)), g = new Set(got.map((n) => n.q + '/' + n.p)); let k = 0; r.forEach((x) => { k += g.has(x); }); return 2 * k / (r.size + g.size); };
const R8 = [[0, 12], [12, 12], [24, 6], [30, 6], [36, 12]], R16 = [[0, 9], [9, 3], [12, 6], [18, 6], [24, 12], [36, 3], [39, 3], [42, 6]], SYN = [[0, 6], [6, 12], [18, 6], [24, 6], [30, 12], [42, 6]], TRI = [[0, 4], [4, 4], [8, 4], [12, 12], [24, 4], [28, 4], [32, 4], [36, 12]], W3 = [[0, 12], [12, 12], [24, 6], [30, 6]];
function song({ M = 4, bpm = 118, pickup = 0, riffs, chord = false, drift = 0, drums = true, noise = 1 }) {
  const n = 40 * M + pickup, t0 = 0.35, b = []; let t = t0; for (let i = 0; i < n; i++) { b.push(t); t += 60 / bpm * (1 + drift * Math.sin(i / 30)); }
  const at = (q) => { const i = Math.floor(q / 12); return b[i] + (q / 12 - i) * ((b[i + 1] ?? b[i] + 60 / bpm) - b[i]); }, ref = [], notes = [], hits = [];
  const tune = riffs.map((r) => r.map(() => pick([40, 43, 45, 47, 50, 52, 55, 57])));
  for (let bar = 0; bar < 40; bar++) { const w = bar % riffs.length; riffs[w].forEach(([q, d], i) => { const Q = (pickup + bar * M) * 12 + q, ps = chord ? [0, 7, 12].map((x) => x + tune[w][i]) : [tune[w][i]]; if (rnd() < 0.03 * noise) return;
    ps.forEach((p, j) => { ref.push({ q: Q, p, d }); notes.push({ t: at(Q) + 0.012 + noise * 0.015 * gauss() + j * 0.012, d: (at(Q + d) - at(Q)) * (0.6 + 0.4 * rnd()), p, v: 0.5 + 0.1 * rnd() }); }); });
    for (let k = 0; k < M; k++) hits.push({ t: b[pickup + bar * M + k] + 0.006 * gauss(), p: k % 2 && M === 4 ? 38 : k && M === 3 ? 42 : 36 }); }
  for (let i = 0; i < ref.length * 0.06 * noise; i++) notes.push({ t: t0 + rnd() * (t - t0), d: 0.05 + 0.05 * rnd(), p: 41 + Math.floor(rnd() * 30), v: 0.25 + 0.15 * rnd() });
  const beats = b.filter(() => rnd() > 0.02).map((x) => Math.round((x + noise * 0.008 * gauss()) * 50) / 50), downs = b.filter((_, i) => { const p = (i - pickup) % M === 0; return p ? rnd() > 0.15 : rnd() < 0.03; }).map((x) => Math.round(x * 50) / 50);
  return { M, pickup, b, ref, notes: notes.sort((x, y) => x.t - y.t), beats, downs, drums: drums ? hits : [], dur: t };
}
const near = (a, t) => a.reduce((m, v, i) => (Math.abs(v - t) < Math.abs(a[m] - t) ? i : m), 0);
const CASES = { '8비트 베이스': [{ riffs: [R8, SYN] }, 0.93], '16비트 리프': [{ riffs: [R16, R8], bpm: 100 }, 0.92], '못갖춘마디': [{ riffs: [R8, R16], pickup: 2 }, 0.92], '코드 스트럼': [{ riffs: [SYN, R8], chord: true }, 0.92],
  '흔들리는 템포': [{ riffs: [R8, SYN], drift: 0.04 }, 0.92], '셋잇단': [{ riffs: [TRI, R8], bpm: 90 }, 0.92], '3/4 왈츠': [{ M: 3, riffs: [W3, W3] }, 0.93], '드럼 없음': [{ riffs: [R8, SYN], drums: false }, 0.92] };
let bad = 0;
for (const [name, [opt, min]] of Object.entries(CASES)) {
  const x = song(opt), old = fillBeats(x.beats, x.downs), g = makeGrid(x.beats, x.downs, x.dur, x.drums), s = { ...g, key: { root: 7, mode: 'major' }, chords: [], bpm: 118 };
  const shift = near(g.beats, x.b[0]) * 12, oshift = near(old.beats, x.b[0]) * 12, mv = (k) => x.ref.map((n) => ({ ...n, q: n.q + k }));
  const got = toGrid(x.notes, s, opt.chord ? 'guitar' : 'bass'), prev = quantize(x.notes.map((n) => [n.t, n.t + n.d, n.p, n.v]), old.beats);
  const barOk = (dn, bs) => { const want = x.b.filter((_, i) => i >= x.pickup && (i - x.pickup) % x.M === 0), have = new Set(dn.map((i) => near(x.b, bs[i]))); return want.filter((t) => have.has(near(x.b, t))).length / want.length; };
  const irr = (dn, m) => dn.slice(1).filter((d, i) => d - dn[i] !== m).length, a = f1(mv(shift), got), b = f1(mv(oshift), prev), bar = barOk(g.downs, g.beats);
  toTex({ ...s, title: '' }, got, { stem: 'bass', view: 'both', tuning: [43, 38, 33, 28], capo: 0, semi: 0, title: 'x', name: 'x' });
  const ok = g.meter === x.M && bar > 0.99 && !irr(g.downs, x.M) && a >= min; bad += !ok;
  console.log(ok ? 'OK  ' : 'FAIL', name, `박자 ${g.meter}/4, 마디 위치 ${(bar * 100).toFixed(0)}% (예전 ${(barOk(old.downs, old.beats) * 100).toFixed(0)}%), 어긋난 마디 ${irr(g.downs, x.M)} (예전 ${irr(old.downs, x.M)}), 음 F1 ${a.toFixed(3)} (예전 ${b.toFixed(3)})`);
}
for (const [name, riffs, trip] of [['16비트 리프', [R16, R8], false], ['셋잇단 리프', [TRI, TRI], true]]) {   // 쉬운 악보: 16분음표가 없고, 셋잇단은 원래 셋잇단인 곡에만
  const x = song({ riffs, bpm: 100 }), g = makeGrid(x.beats, x.downs, x.dur, x.drums), q = toGrid(x.notes, { ...g, key: { root: 7, mode: 'major' } }, 'bass', true), odd = q.filter((n) => n.q % 6 && n.q % 4).length, tri = q.filter((n) => n.q % 3).length;
  const ok = !odd && (trip ? tri > 100 : tri === 0); bad += !ok; console.log(ok ? 'OK  ' : 'FAIL', '쉬운 악보', name, `음 ${q.length}, 16분 ${odd}, 셋잇단 ${tri}`);
}
process.exit(bad ? 1 : 0);
