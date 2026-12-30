// 박자선과 마디를 바로잡고, 음을 읽기 쉬운 음표로 맞춘다. (한 박 = 12틱)
export const TICK = 12;
const med = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const near = (a, t) => { let l = 0, h = a.length - 1; while (l < h) { const m = (l + h) >> 1; if (a[m] < t) l = m + 1; else h = m; } return l && t - a[l - 1] < a[l] - t ? l - 1 : l; };

// beats/downs: 찾은 박과 첫 박(초), drums: 드럼 음표({t, p}, 없으면 빈 배열) → 곡 전체를 덮는 일정한 마디
export function makeGrid(beats, downs, duration, drums = []) {
  const hits = drums.map((x) => x.t).sort((x, y) => x - y);
  let b = [];
  const g0 = med(beats.slice(1).map((t, i) => t - beats[i])) || 0.5;
  for (const t of beats) if (!b.length || t - b[b.length - 1] > 0.6 * g0) b.push(t);
  const full = [b[0]];                           // 놓친 박 채우기
  for (let i = 1; i < b.length; i++) {
    const last = full[full.length - 1], gap = b[i] - last, loc = full.length > 4 ? med(full.slice(-8).map((t, k, a) => (k ? t - a[k - 1] : g0))) : g0, k = Math.max(1, Math.round(gap / loc));
    for (let j = 1; j <= k; j++) full.push(last + gap * j / k);
  }
  b = full;
  if (hits.length > 20) b = b.map((t) => { const h = hits[near(hits, t)]; return Math.abs(h - t) < 0.06 ? h : t; });
  for (const W of [8, 6]) b = b.map((t, i) => {  // 앞뒤 박에 맞춘 직선으로 흔들림 제거(튀는 박은 빼고)
    let lo = Math.max(0, i - W), hi = Math.min(b.length - 1, i + W), use = []; for (let j = lo; j <= hi; j++) use.push(j);
    let y = t;
    for (let r = 0; r < 3 && use.length > 4; r++) {
      const n = use.length, mx = use.reduce((s, j) => s + j, 0) / n, my = use.reduce((s, j) => s + b[j], 0) / n; let sx = 0, sy = 0;
      for (const j of use) { sx += (j - mx) ** 2; sy += (j - mx) * (b[j] - my); }
      const k = sy / sx, f = (j) => my + k * (j - mx), e = med(use.map((j) => Math.abs(b[j] - f(j)))); y = f(i);
      use = use.filter((j) => Math.abs(b[j] - f(j)) <= Math.max(0.012, 2.5 * e));
    }
    return Math.abs(y - t) < 0.09 ? y : t;
  });
  const h0 = (b[Math.min(8, b.length - 1)] - b[0]) / Math.min(8, b.length - 1), h1 = (b[b.length - 1] - b[Math.max(0, b.length - 9)]) / Math.min(8, b.length - 1);
  while (b[0] > 0.15 * h0) b.unshift(b[0] - h0);
  while (b[b.length - 1] < duration - 0.15 * h1) b.push(b[b.length - 1] + h1);

  const ev = new Uint8Array(b.length); let c3 = 0, c4 = 0, cx = {}, tot = 0, last = -1;
  for (const t of downs) { const i = near(b, t); if (Math.abs(b[i] - t) < 0.35 * h0) ev[i] = 1; }
  ev.forEach((v, i) => { if (!v) return; const d = i - last; if (last >= 0 && d <= 12) { tot++; cx[d] = (cx[d] || 0) + 1; if (d === 3 || d === 6 || d === 9) c3++; if (d === 2 || d === 4 || d === 8 || d === 12) c4++; } last = i; });
  let M = 4;                                     // 대부분 4/4. 다른 박자는 근거가 뚜렷할 때만
  if (tot >= 6 && c3 > 0.65 * tot && c3 > 2 * c4) M = 3;
  else for (const q of [5, 7]) if (tot >= 10 && (cx[q] || 0) > 0.8 * tot) M = q;
  const kick = new Uint8Array(b.length), snare = new Uint8Array(b.length);     // 4/4에서 스네어는 대개 2·4박에 온다
  for (const x of drums) { const i = near(b, x.t); if (Math.abs(b[i] - x.t) < 0.12 * h0) { if (x.p === 36) kick[i] = 1; else if (x.p === 38) snare[i] = 1; } }
  const back = snare.reduce((x, v) => x + v, 0) > 0.25 * b.length && M === 4;
  const JUMP = 9, bk = []; let V = Array.from({ length: M }, (_, p) => (p ? 0 : 0.2)); // 마디 위치는 곡 전체 근거로 정하고, 오래 어긋날 때만 옮긴다
  const em = (i, p) => (ev[i] ? (p ? (M === 4 && p === 2 ? -0.5 : -1) : 1) : p ? 0 : -0.1) + (back && snare[i] !== kick[i] ? (snare[i] === p % 2 ? 0.35 : -0.35) : 0);
  V = V.map((v, p) => v + em(0, p));
  for (let i = 1; i < b.length; i++) {
    const m = V.reduce((x, v, p) => (v > V[x] ? p : x), 0), W = [], K = [];
    for (let p = 0; p < M; p++) { const q = (p + M - 1) % M; if (!p && V[m] - JUMP > V[q]) { W[p] = V[m] - JUMP; K[p] = m; } else { W[p] = V[q]; K[p] = q; } W[p] += em(i, p); }
    V = W; bk[i] = K;
  }
  const st = []; st[b.length - 1] = V.reduce((x, v, p) => (v > V[x] ? p : x), 0);
  for (let i = b.length - 1; i > 0; i--) st[i - 1] = bk[i][st[i]];
  for (let p = st[0]; p > 0; p--) { b.unshift(b[0] - h0); st.unshift(p - 1); }           // 첫 마디와 끝 마디를 꽉 채운다
  while (st[st.length - 1] !== M - 1) { b.push(b[b.length - 1] + h1); st.push(st[st.length - 1] + 1); }
  return { beats: b.map((t) => +t.toFixed(4)), downs: st.flatMap((p, i) => (p ? [] : [i])), meter: M, grid: 1 };
}

// 예전에 저장한 곡도 새 박자선으로 바꾼다. 코드는 시각 기준으로 옮긴다.
export function regrid(s, drums) {
  if (s.grid || !s.beats?.length) return s;
  const old = s.beats, g = makeGrid(old, s.downs.map((i) => old[i]), s.duration, drums), out = [];
  for (const c of s.chords) { const b = c.b ? near(g.beats, old[c.b]) : 0; if (out.length && out[out.length - 1].b >= b) out.pop(); const p = out[out.length - 1]; if (!p || p.root !== c.root || p.q !== c.q) out.push({ ...c, b }); }
  return Object.assign(s, g, { chords: out, bpm: tempo(g.beats) });
}
export const tempo = (b) => Math.round(600 / med(b.slice(1).map((t, i) => t - b[i]))) / 10;

// 거의 같은 마디끼리 음의 위치를 비교해 가운데 값으로 맞춘다(반복되는 리프의 흔들림 제거).
function agree(gs, s) {
  const bars = s.downs.map((d, i) => ({ d, len: (s.downs[i + 1] ?? s.beats.length) - d, n: [] }));
  let k = 0; for (const g of gs) { while (k + 1 < bars.length && g.pos >= bars[k + 1].d - 0.12) k++; for (const x of g.n) bars[k].n.push({ f: g.pos - bars[k].d, p: x.p, g }); }
  const hit = (a, y, w) => { let b = null, m = w; for (const x of a) if (x.p === y.p && Math.abs(x.f - y.f) < m) { m = Math.abs(x.f - y.f); b = x; } return b; };
  const moved = new Map();
  for (const a of bars) {
    if (a.n.length < 3) continue;
    const pal = bars.filter((b) => b !== a && b.len === a.len && b.n.length > 2 && 2 * a.n.filter((x) => hit(b.n, x, 0.3)).length >= 0.65 * (a.n.length + b.n.length));
    if (pal.length < 3) continue;
    for (const x of a.n) { const v = pal.map((b) => hit(b.n, x, 0.17)).filter(Boolean).map((y) => y.f); if (v.length < 3) continue; if (!moved.has(x.g)) moved.set(x.g, []); moved.get(x.g).push(med([...v, x.f]) + a.d); }
  }
  moved.forEach((v, g) => { g.pos = med(v); });
}
const LINE = { e: [[0, 0], [6, 0.2], [12, 0]], s: [[0, 0], [3, 1.1], [6, 0.25], [9, 1.1], [12, 0]], t: [[0, 0], [4, 0.7], [8, 0.7], [12, 0]] };
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// notes: {t, d, p, v}(초) → {q, e, p, v}(틱)
// easy: 16분음표 없이 8분음표 단위로 정리한다
export function toGrid(notes, s, stem, easy = false) {
  const drums = stem === 'drums', mono = stem === 'bass' || stem === 'vocals', B = s.beats, n = B.length;
  if (!notes.length) return [];
  const pos = (t) => { let l = 0, h = n - 1; if (t <= B[0]) return (t - B[0]) / (B[1] - B[0]); if (t >= B[h]) return h + (t - B[h]) / (B[h] - B[h - 1]); while (h - l > 1) { const m = (l + h) >> 1; if (B[m] <= t) l = m; else h = m; } return l + (t - B[l]) / (B[h] - B[l]); };
  let ns = notes.filter((x) => x.t >= -0.2).map((x) => ({ ...x })).sort((a, b) => a.t - b.t || a.p - b.p);
  if (!drums) {                                  // 짧고 약한 음, 조에 없는 약한 음은 잘못 잡힌 소리로 본다
    const vm = med(ns.map((x) => x.v)), root = s.key.root + (s.key.mode === 'minor' ? 3 : 0), inKey = (p) => MAJOR.includes((((p - root) % 12) + 12) % 12);
    ns = ns.filter((x) => !(x.d < 0.09 && x.v < 0.85 * vm) && !(x.v < 0.62 * vm && x.d < 0.25) && !(!inKey(x.p) && x.v < 0.8 * vm && x.d < 0.2));
  }
  const gs = [], join = drums ? 0.025 : mono ? 0.03 : 0.05;                    // 거의 동시에 친 음은 한 화음으로
  for (const x of ns) { const g = gs[gs.length - 1]; if (g && x.t - g.t0 < join) g.n.push(x); else gs.push({ t0: x.t, n: [x] }); }
  for (const g of gs) { g.t = med(g.n.map((x) => x.t)); g.pos = pos(g.t); }
  let cs = 0, sn = 0; for (const g of gs) { const a = 2 * Math.PI * 4 * g.pos; cs += Math.cos(a); sn += Math.sin(a); }     // 악기 전체가 조금 늦거나 이르면 그만큼 당긴다
  const off = Math.hypot(cs, sn) > 0.3 * gs.length ? Math.max(-0.1, Math.min(0.1, Math.atan2(sn, cs) / (8 * Math.PI))) : 0;
  for (const g of gs) g.pos -= off;
  agree(gs, s);
  const by = new Map(); for (const g of gs) { const k = Math.floor(g.pos + 1e-6); if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
  const fit = (k, list, kind) => {
    const step = B[Math.min(n - 1, Math.max(1, k + 1))] - B[Math.min(n - 2, Math.max(0, k))], sg = Math.max(0.05, (drums ? 0.016 : 0.026) / step) * TICK; let c = 0; const at = [], used = new Set();
    for (const g of list) { const f = (g.pos - k) * TICK; let b = Infinity, q = 0; for (const [l, pen] of LINE[kind]) { const w = 0.5 * ((f - l) / sg) ** 2 + pen + (used.has(l) && kind !== 'e' ? 2.5 : 0); if (w < b) { b = w; q = l; } } used.add(q); c += Math.min(b, 9); at.push(q); }
    return { c, at };
  };
  const plan = [...by].map(([k, list]) => { const a = fit(k, list, 's'), t = fit(k, list, 't'); return { k, list, a, t, off: list.some((g) => { const f = g.pos - k; return f > 0.12 && f < 0.88; }), gain: a.c - t.c, n: t.at.filter((q) => q === 4 || q === 8).length }; });
  const cand = plan.filter((p) => p.off), share = cand.filter((p) => p.gain > 1.5 && p.n).length / (cand.length || 1);
  const need = share > 0.3 ? 0.8 : share > 0.12 ? 2.5 : 5;                      // 셋잇단이 드문 곡에서는 확실할 때만 쓴다
  const out = new Map();
  for (const p of plan) {
    const tr = p.n && p.gain > need && (p.n > 1 || share > 0.3) && (!easy || share > 0.3), at = (tr ? p.t : easy ? fit(p.k, p.list, 'e') : p.a).at;
    p.list.forEach((g, i) => { const q = Math.max(0, p.k * TICK + at[i]); for (const x of g.n) {
      const e = Math.max(q + 3, Math.round((pos(x.t + x.d) - off) * TICK / 3) * 3), id = q + '/' + x.p, o = out.get(id);
      if (o) { o.e = Math.max(o.e, e); o.v = Math.max(o.v, x.v); } else out.set(id, { q, e, p: x.p, v: x.v });
    } });
  }
  if (easy && mono) { const one = new Map(); for (const x of out.values()) { const o = one.get(x.q); if (!o || x.v > o.v) one.set(x.q, x); } return [...one.values()].sort((a, b) => a.q - b.q); }
  return [...out.values()].sort((a, b) => a.q - b.q || a.p - b.p);
}
