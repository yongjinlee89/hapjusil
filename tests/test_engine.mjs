// 재생 엔진(worklet)을 Node에서 돌려 속도·음정·반복·처리량을 확인: node tests/test_engine.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let Cls; const msgs = [];
vm.runInNewContext(fs.readFileSync(path.join(root, 'web/worklet.js'), 'utf8'), {
  AudioWorkletProcessor: class { constructor() { this.port = { postMessage: (m) => msgs.push(m) }; } }, registerProcessor: (_, c) => { Cls = c; }, Math, Float32Array, Map, Array, console,
});
const SR = 44100, SEG = SR * 6, LEN = SR * 24, names = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
function make(sig) {                       // sig[stem] = t초 → 값
  const e = new Cls(); e.on({ t: 'init', names, len: LEN, segLen: SEG });
  for (let i = 0; i < 4; i++) e.on({ t: 'seg', i, data: names.map((n) => { if (!sig[n]) return null; const a = new Float32Array(SEG); for (let k = 0; k < SEG; k++) a[k] = sig[n]((i * SEG + k) / SR); return [a, a]; }) });
  return e;
}
function run(e, sec) { const n = Math.ceil(sec * SR / 128), o = new Float32Array(n * 128); for (let i = 0; i < n; i++) { const l = new Float32Array(128); e.process([], [[l, new Float32Array(128)]]); o.set(l, i * 128); } return o; }
function pitch(x) { let c = 0, a = -1, b = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) { if (a < 0) a = i; b = i; c++; } return (c - 1) * SR / (b - a); }
let bad = 0; const ok = (n, c, v) => { console.log(c ? 'OK  ' : 'FAIL', n, v); if (!c) bad++; };
const tone = { guitar: (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t) };
for (const [sp, semi] of [[1, 0], [0.5, 0], [0.75, 3], [1, -5], [1.25, 12]]) {
  const e = make(tone); e.on({ t: 'rate', speed: sp, semi }); e.on({ t: 'play' });
  const x = run(e, 6), f = pitch(x.subarray(SR)), want = 220 * 2 ** (semi / 12), cents = 1200 * Math.log2(f / want);
  ok(`속도 ${sp} 음정 ${semi}`, Math.abs(cents) < 3 && Math.abs(e.pos / SR - 6 * sp) < 0.01, `오차 ${cents.toFixed(2)}센트, 위치 ${(e.pos / SR).toFixed(3)}초`);
  let mn = 1; for (let i = SR; i + 2205 < x.length; i += 2205) { let r = 0; for (let k = 0; k < 2205; k++) r += x[i + k] ** 2; mn = Math.min(mn, Math.sqrt(r / 2205) / (0.3 / Math.SQRT2)); }
  ok('  음량이 고르게 유지', mn > 0.9, mn.toFixed(3));
}
{ // 드럼 타격 위치가 느린 재생에서도 맞는지
  const e = make({ drums: (t) => { const p = t % 0.5; return p < 0.05 ? 0.8 * Math.sin(2 * Math.PI * 180 * p) * Math.exp(-p * 80) : 0; } });
  e.on({ t: 'rate', speed: 0.5, semi: 4 }); e.on({ t: 'play' });
  const x = run(e, 8), at = []; for (let i = 100; i < x.length; i++) if (Math.abs(x[i]) > 0.15 && (!at.length || i - at[at.length - 1] > SR * 0.4)) at.push(i);
  const err = Math.max(...at.slice(1).map((i) => Math.abs(i / SR - Math.round(i / SR)))); ok('느린 드럼 타이밍', at.length >= 7 && err < 0.02, `최대 오차 ${(err * 1000).toFixed(1)}ms, ${at.length}타`);
}
for (const sp of [1, 0.7]) { // 반복
  const e = make({ guitar: (t) => 0.3 * Math.sin(2 * Math.PI * 200 * t) }); e.on({ t: 'rate', speed: sp, semi: 0 }); e.on({ t: 'loop', a: 5 * SR, b: 7 * SR }); e.on({ t: 'seek', pos: 5 * SR }); e.on({ t: 'play' }); msgs.length = 0;
  const x = run(e, 9 / sp), n = msgs.filter((m) => m.t === 'loop').length; let jump = 0; for (let i = 5000; i < x.length; i++) jump = Math.max(jump, Math.abs(x[i] - x[i - 1]));
  ok(`반복 (속도 ${sp})`, n === 4 && jump < 0.02 && e.pos >= 5 * SR && e.pos < 7 * SR, `${n}회, 이음매 최대 변화 ${jump.toFixed(4)}`);
}
{ const sig = {}; names.forEach((n, i) => { sig[n] = (t) => 0.1 * Math.sin(t * 700 * (i + 1)); }); const e = make(sig); e.on({ t: 'rate', speed: 0.7, semi: 2 }); e.on({ t: 'play' }); run(e, 1);
  const t = performance.now(); run(e, 10); const d = performance.now() - t; ok('처리량', d < 1000, `10초 분량을 ${d.toFixed(0)}ms에 처리`); }
{ const e = make(tone); e.on({ t: 'drop', ids: [1] }); e.on({ t: 'seek', pos: 5.8 * SR }); e.on({ t: 'play' }); run(e, 1); const p = e.pos; ok('조각이 없으면 멈춰 기다림', e.stalled && p < 6 * SR, (p / SR).toFixed(2)); }
process.exit(bad ? 1 : 0);
