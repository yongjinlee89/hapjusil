// 튜너 정확도: node tests/test_tuner.mjs
import { detect } from '../web/tools.js';
const N = [['베이스 5현 B', 23], ['베이스 E', 28], ['기타 6번 E', 40], ['기타 A', 45], ['기타 G', 55], ['기타 1번 E', 64], ['우쿨렐레 A', 69], ['바이올린 E', 76]];
globalThis.localStorage = {};
let bad = 0;
for (const sr of [44100, 48000]) for (const [n, m] of N) for (const c of [-30, 0, 17]) {
  const f = 440 * 2 ** ((m + c / 100 - 69) / 12), x = new Float32Array(4096), r = sr / 2;
  // 기음이 약한 현 소리 + 잡음
  for (let i = 0; i < 4096; i++) { const t = i / r; x[i] = 0.05 * (0.35 * Math.sin(6.2831853 * f * t) + Math.sin(12.5663706 * f * t + 1) + 0.6 * Math.sin(18.8495559 * f * t + 2) + 0.05 * (Math.random() - 0.5)); }
  const d = detect(x, r), e = d ? 1200 * Math.log2(d.f / f) : NaN;
  if (!(Math.abs(e) < 2)) { bad++; console.log('FAIL', n, sr, c, e); }
}
const z = new Float32Array(4096); const t = performance.now(); for (let i = 0; i < 20; i++) detect(new Float32Array(4096).map(() => Math.random() - 0.5), 24000);
console.log(bad ? `${bad}건 실패` : '모든 음 오차 2센트 미만', '| 1회', ((performance.now() - t) / 20).toFixed(1), 'ms | 무음:', detect(z, 24000));
process.exit(bad ? 1 : 0);
