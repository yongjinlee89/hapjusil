// 운지가 치기 편한지 확인: node tests/test_tab.mjs [비교할 예전 tab.js]
import { finger, pinned, moveString } from '../web/tab.js';
const old = process.argv[2] && (await import('file:///' + process.argv[2].replace(/\\/g, '/'))).finger;
const G = [64, 59, 55, 50, 45, 40], B = [43, 38, 33, 28], seq = (ps, d = 6) => ps.map((p, i) => ({ q: i * d, notes: [].concat(p).map((x) => ({ p: x, v: 1 })) }));
const show = (L) => L.map((l) => l.at.map((a) => `${a.s + 1}-${a.f}`).join('+')).join(' ');
// 검지 프렛 기준 네 프렛 안에 들어가지 않을 때만 손을 옮긴 것으로 센다
const effort = (L, d) => { let lo = 1, hi = 1, mv = 0, skip = 0, last = null, top = 0; for (const l of L) { const f = l.at.map((a) => a.f).filter((x) => x), s = l.at.reduce((a, x) => a + x.s, 0) / l.at.length; if (last !== null) skip += Math.max(0, Math.abs(s - last) - 1); last = s; if (!f.length) continue; const b = Math.min(...f), a = Math.max(1, Math.max(...f) - 3); top = Math.max(top, ...f); if (a > hi) { mv += a - hi; lo = a; hi = b; } else if (b < lo) { mv += lo - b; lo = a; hi = b; } else { lo = Math.max(lo, a); hi = Math.min(hi, b); } } return { mv, skip, top }; };
let bad = 0; const check = (n, ok, m) => { bad += !ok; console.log(ok ? 'OK  ' : 'FAIL', n, m); };
const want = [['기타 C장조 음계', G, seq([48, 50, 52, 53, 55, 57, 59, 60]), '5-3 4-0 4-2 4-3 3-0 3-2 2-0 2-1'], ['기타 C 코드', G, seq([[48, 52, 55, 60, 64]]), '5-3+4-2+3-0+2-1+1-0'], ['기타 G 코드', G, seq([[43, 47, 50, 55, 59, 67]]), '6-3+5-2+4-0+3-0+2-0+1-3'],
  ['기타 Em 코드', G, seq([[40, 47, 52, 55, 59, 64]]), '6-0+5-2+4-2+3-0+2-0+1-0'], ['베이스 G장조 음계', B, seq([31, 33, 35, 36, 38, 40, 42, 43]), '4-3 3-0 3-2 3-3 2-0 2-2 2-4 1-0']];
for (const [n, t, g, w] of want) { const r = show(finger(g, t, 0)); check(n, r === w, r); }
let seed = 3; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647; const sum = { a: { mv: 0, skip: 0, top: 0 }, b: { mv: 0, skip: 0, top: 0 } };
for (let k = 0; k < 40; k++) { const bass = k % 2, sc = [0, 2, 3, 5, 7, 8, 10], key = Math.floor(rnd() * 12), base = (bass ? 28 : 45) + key; let i = 7; const ps = Array.from({ length: 64 }, () => { i = Math.max(0, Math.min(bass ? 14 : 18, i + Math.floor(rnd() * 7) - 3)); return base + sc[i % 7] + 12 * Math.floor(i / 7); }).map((p) => Math.min(p, bass ? 60 : 82));
  const g = seq(ps, 3), t = bass ? B : G, L = finger(g, t, 0); if (L.some((l, j) => l.at.length !== 1 || t[l.at[0].s] + l.at[0].f !== ps[j])) check('음 높이 유지', false, String(k));
  for (const [z, r] of [['a', L], ...(old ? [['b', old(g, t, 0)]] : [])]) { const e = effort(r); for (const q in e) sum[z][q] += e[q] / 40; } }
check('즉흥 선율 40곡', !old || sum.a.mv < sum.b.mv, `손 이동 ${sum.a.mv.toFixed(1)}프렛, 줄 건너뛰기 ${sum.a.skip.toFixed(1)}, 최고 프렛 ${sum.a.top.toFixed(1)}` + (old ? ` (예전 ${sum.b.mv.toFixed(1)}, ${sum.b.skip.toFixed(1)}, ${sum.b.top.toFixed(1)})` : ''));
const rep = show(finger(seq([38, 38, 41, 31, 31, 43, 43, 41]), B, 0)); check('첫 음부터 같은 음은 같은 자리', rep === '2-0 2-0 2-3 4-3 4-3 1-0 1-0 2-3', rep);
const run = (L, t, str) => pinned(finger(L, t, 0), t, 0, 0, str), one = seq([45, 57]), m1 = moveString(finger(one, G, 0), G, 0, 0, {}, 1, (q) => q === 0), a1 = show(run(one, G, m1.strings));   // 5번 개방 = 6번 5프렛
check('윗줄로 옮기면 프렛 +5', a1.startsWith('6-5') && a1.slice(4) === show(finger(one, G, 0)).slice(4), a1);
const back = moveString(run(one, G, m1.strings), G, 0, 0, m1.strings, -1, (q) => q === 0); check('아랫줄로 되돌아옴', show(run(one, G, back.strings)) === show(finger(one, G, 0)), show(run(one, G, back.strings)));
const low = moveString(finger(seq([40]), G, 0), G, 0, 0, {}, 1, () => true); check('맨 윗줄에서는 안 옮김', !low.moved && low.stuck === 1, '');
const ch = seq([[48, 52, 55]]), mc = moveString(finger(ch, G, 0), G, 0, 0, {}, 1, (q, a) => a.p === 52); check('다른 음이 있는 줄로는 안 옮김', !mc.moved, show(finger(ch, G, 0)));
const all = moveString(finger(ch, G, 0), G, 0, 0, {}, 1, () => true), ac = run(ch, G, all.strings); check('화음 전체 옮기기', all.moved === 3 && ac[0].at.every((a) => G[a.s] + a.f === a.p), show(ac));
process.exit(bad ? 1 : 0);
