// 음표 → 운지(타브) → alphaTex 악보
const TICK = 12;
export const TUNINGS = {
  guitar: [['표준 E A D G B E', [64, 59, 55, 50, 45, 40]], ['반음 내림 E♭', [63, 58, 54, 49, 44, 39]], ['온음 내림 D', [62, 57, 53, 48, 43, 38]],
    ['드롭 D', [64, 59, 55, 50, 45, 38]], ['드롭 C', [62, 57, 53, 48, 43, 36]], ['DADGAD', [62, 57, 55, 50, 45, 38]], ['오픈 G', [62, 59, 55, 50, 43, 38]],
    ['오픈 D', [62, 57, 54, 50, 45, 38]], ['7현 B', [64, 59, 55, 50, 45, 40, 35]]],
  bass: [['4현 E A D G', [43, 38, 33, 28]], ['5현 B E A D G', [43, 38, 33, 28, 23]], ['반음 내림 4현', [42, 37, 32, 27]], ['드롭 D', [43, 38, 33, 26]]],
  ukulele: [['우쿨렐레 G C E A', [69, 64, 60, 67]]],
};
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const mod = (a, n) => ((a % n) + n) % n;

export function keyInfo(key, semi = 0) {
  const root = mod(key.root + semi, 12), maj = key.mode === 'major' ? root : mod(root + 3, 12);
  const flat = [5, 10, 3, 8, 1].includes(maj);
  const names = flat ? FLAT : SHARP;
  return { flat, names, tex: names[maj].replace('#', '#').toLowerCase(), label: names[root].replace('#', '♯').replace('b', '♭') + (key.mode === 'major' ? ' 장조' : ' 단조') };
}
export const chordName = (c, semi, flat) => c.root == null ? 'N.C.' : (flat ? FLAT : SHARP)[mod(c.root + semi, 12)] + c.q;

// 한 화음을 칠 수 있는 운지 후보. 비용이 낮을수록 치기 편하다.
function shapes(ps, tun, capo, maxFret) {
  const out = [], used = new Array(tun.length).fill(false), pick = [];
  const go = (i) => {
    if (out.length > 400) return;
    if (i === ps.length) {
      const fr = pick.map((x) => x.f).filter((f) => f > 0), lo = fr.length ? Math.min(...fr) : 0, hi = fr.length ? Math.max(...fr) : 0;
      if (hi - lo > 5) return;
      let cost = lo * 0.1 + Math.max(0, hi - 12) * 0.4;                          // 낮은 프렛이 편하다
      if (lo <= 7) cost -= 0.25 * (pick.length - fr.length);                       // 개방현은 손이 쉰다
      const low = fr.filter((f) => f === lo).length, fingers = fr.length - low + (low ? 1 : 0);
      if (fingers > 4) cost += 6; if (low > 1) cost += 0.8;                        // 손가락 수, 바레
      const ss = pick.map((x) => x.s).sort((a, b) => a - b);
      if (ps.length > 1) cost += (ss[ss.length - 1] - ss[0] + 1 - ss.length) * 0.6;
      out.push({ at: pick.map((x) => ({ ...x })), lo, hi, cost, s: (ss[0] + ss[ss.length - 1]) / 2 });
      return;
    }
    for (let s = 0; s < tun.length; s++) {
      const f = ps[i] - tun[s] - capo;
      if (used[s] || f < 0 || f > maxFret) continue;
      used[s] = true; pick.push({ s, f }); go(i + 1); pick.pop(); used[s] = false;
    }
  };
  go(0);
  return out.sort((a, b) => a.cost - b.cost).slice(0, 24);
}
// 손 위치(검지 프렛)마다 네 프렛을 짚을 수 있다고 보고, 위치를 덜 옮기고 줄을 덜 건너뛰는 운지를 곡 전체에서 고른다(비터비).
export function finger(groups, tun, capo) {
  const lo = Math.min(...tun) + capo, maxFret = 20 - capo, hi = Math.max(...tun) + capo + maxFret, memo = new Map();
  const layers = [];
  for (const g of groups) {
    let ns = [...new Map(g.notes.map((n) => {
      let p = n.p; while (p < lo) p += 12; while (p > hi) p -= 12;
      return [p, { ...n, p }];
    })).values()].sort((a, b) => b.v - a.v).slice(0, tun.length);
    let c = [];
    while (ns.length) { const k = ns.map((n) => n.p).join(); if (!memo.has(k)) memo.set(k, shapes(ns.map((n) => n.p), tun, capo, maxFret)); if ((c = memo.get(k)).length) break; ns.pop(); }
    layers.push({ ns, c, q: g.q });
  }
  let prev = null;
  for (const L of layers) {
    if (!L.c.length) continue;
    const before = prev ? [...new Set(prev.st.map((p) => p.h))] : [1, 2, 3, 4, 5, 6, 7]; L.st = [];
    for (const c of L.c) {
      const hs = [];                              // [손 위치, 벌리는 부담]
      if (!c.hi) before.forEach((h) => hs.push([h, 0]));
      else { for (let h = Math.max(1, c.hi - 3); h <= c.lo; h++) hs.push([h, 0]); if (!hs.length || c.hi - c.lo === 3) hs.push([c.lo, 0]); for (const x of hs) x[1] = Math.max(0, c.hi - x[0] - 2) * (x[0] < 5 ? 0.35 : 0.2) + Math.max(0, c.hi - x[0] - 3) * 2.5; }
      for (const [h, ext] of hs) {
        const st = { c, h, total: c.cost + ext, from: null }; L.st.push(st);
        if (!prev) continue;
        const hurry = 0.4 + Math.min(1, 8 / Math.max(3, L.q - prev.q)); let best = Infinity;
        for (const p of prev.st) {
          const move = Math.abs(h - p.h), jump = Math.abs(c.s - p.c.s), x = c.at[0], y = p.c.at[0];
          let t = p.total + (move ? 0.8 + move * 0.6 : 0) * hurry + Math.max(0, jump - 1) * 0.3 * hurry;
          if (c.at.length === 1 && p.c.at.length === 1 && x.f && x.f === y.f && x.s !== y.s) t += 0.15 * hurry;   // 같은 손가락을 눕혀야 한다
          if (c.at.length === 1 && p.c.at.length === 1 && x.s !== y.s && x.f + tun[x.s] === y.f + tun[y.s]) t += 0.8;   // 이어지는 같은 음은 같은 자리에서
          if (t < best) { best = t; st.from = p; }
        }
        st.total += best;
      }
    }
    prev = L;
  }
  let cur = prev && prev.st.reduce((a, b) => (a.total < b.total ? a : b));
  for (let i = layers.length - 1; i >= 0; i--) {
    const L = layers[i];
    L.at = [];
    if (!L.c.length) continue;
    L.at = cur.c.at.map((x, k) => ({ ...x, p: L.ns[k].p })); L.hand = cur.h;
    cur = cur.from;
  }
  return layers;
}

// ---------- 같은 음을 다른 줄로 ----------
// 사용자가 고른 줄은 { '틱/음': 줄 번호 }로 저장한다. 음은 조옮김 전 높이라 음정을 바꿔도 남는다.
const fits = (p, s, tun, capo) => { const f = p - (tun[s] ?? 1e3) - capo; return f >= 0 && f <= 24 - capo; };
export function pinned(layers, tun, capo, semi, strings) {
  if (strings) for (const L of layers) {
    const t = L.at.map((a) => { const s = strings[`${L.q}/${a.p - semi}`]; return s != null && fits(a.p, s, tun, capo) ? s : a.s; });
    if (new Set(t).size === t.length) L.at = L.at.map((a, i) => ({ ...a, s: t[i], f: a.p - tun[t[i]] - capo }));
  }
  return layers;
}
// dir 1: 굵은 줄로(프렛이 올라간다), -1: 가는 줄로. pick(q, 음)이 참인 음을 한 줄 옮긴다. 그 줄에서 낼 수 없거나 다른 음이 있으면 그대로 둔다.
export function moveString(layers, tun, capo, semi, strings, dir, pick) {
  const out = { ...strings }; let moved = 0, stuck = 0;
  for (const L of layers) {
    const want = L.at.map((a) => pick(L.q, a)), t = L.at.map((a, i) => (want[i] && fits(a.p, a.s + dir, tun, capo) ? a.s + dir : a.s));
    for (let again = true; again;) { again = false; t.forEach((s, i) => { if (s !== L.at[i].s && t.some((x, j) => j !== i && x === s)) { t[i] = L.at[i].s; again = true; } }); }
    L.at.forEach((a, i) => { if (!want[i]) return; if (t[i] === a.s) { stuck++; return; } moved++; out[`${L.q}/${a.p - semi}`] = t[i]; });
  }
  return { strings: out, moved, stuck };
}

function group(notes, semi) {
  const m = new Map();
  for (const n of notes) {
    if (!m.has(n.q)) m.set(n.q, { q: n.q, end: 0, notes: [] });
    const g = m.get(n.q);
    g.notes.push({ p: n.p + semi, v: n.v }); g.end = Math.max(g.end, n.e);
  }
  return [...m.values()].sort((a, b) => a.q - b.q);
}

// 박자표에 맞게 [a,b)를 적을 수 있는 음길이로 쪼갠다.
const SIMPLE = { 48: '1', 36: '2{d}', 24: '2', 18: '4{d}', 12: '4', 9: '8{d}', 6: '8', 3: '16' };
function split(a, b, trip) {
  const out = [];
  let p = a;
  while (p < b) {
    const o = p % TICK, beat = Math.floor(p / TICK), r = b - p;
    let len;
    if (trip.has(beat)) {
      len = Math.min(r, TICK - o);
      if (len === 12) out.push([p, 12, '4']); else { len = len >= 8 ? 8 : 4; out.push([p, len, len === 8 ? '4{tu 3}' : '8{tu 3}']); }
    } else {
      const nt = !trip.has(beat + 1);
      if (o === 0) len = [48, 36, 24, 18, 12, 9, 6, 3].find((x) => x <= r && (x !== 18 || nt)) || 3;
      else if (o === 6 && r >= 12 && nt) len = 12;
      else len = [9, 6, 3].find((x) => x <= Math.min(r, TICK - o)) || 3;
      out.push([p, len, SIMPLE[len]]);
    }
    p += len;
  }
  return out;
}

function events(groups, total) {
  const trip = new Set();
  for (const g of groups) if (g.q % 3) trip.add(Math.floor(g.q / TICK));
  const ev = [];
  let p = 0;
  groups.forEach((g, i) => {
    const next = Math.min(total, groups[i + 1]?.q ?? total);
    if (g.q >= total) return;
    let e = Math.min(next, g.end);
    const u = trip.has(Math.floor(e / TICK)) ? 4 : 3;
    e = Math.min(next, Math.max(g.q + (g.q % 3 ? 4 : 3), Math.round(e / u) * u));
    if (next - e <= 9) e = next;                 // 짧은 틈은 쉼표 대신 앞 음을 이어 읽기 쉽게
    else if (u === 3) e = Math.min(next, Math.max(g.q + 3, Math.round(e / 6) * 6));
    if (g.q > p) ev.push({ a: p, b: g.q, i: -1 });
    ev.push({ a: g.q, b: e, i }); p = e;
  });
  if (p < total) ev.push({ a: p, b: total, i: -1 });
  return { ev, trip };
}

const pname = (p, flat) => (flat ? FLAT : SHARP)[mod(p, 12)] + (Math.floor(p / 12) - 1);

// opt: {stem, view:'both'|'tab'|'score', tuning, capo, semi, title}
export function toTex(song, notes, opt) {
  const { stem } = opt, drums = stem === 'drums';
  const key = keyInfo(song.key, drums ? 0 : opt.semi);
  const downs = song.downs, nb = song.beats.length;
  const bars = downs.map((d, i) => [d, Math.min(nb, downs[i + 1] ?? d + song.meter)]).filter(([a, b]) => b > a);
  const total = bars[bars.length - 1][1] * TICK;
  const chords = new Map(song.chords.map((c) => [c.b, chordName(c, opt.semi, key.flat)]));
  const fret = !!opt.tuning;
  let hands;
  if (stem === 'piano' || (stem === 'other' && !fret)) {
    const all = group(notes, opt.semi);
    const cut = (g, up) => ({ ...g, notes: g.notes.filter((n) => (n.p >= 60) === up) });
    hands = [all.map((g) => cut(g, true)).filter((g) => g.notes.length), all.map((g) => cut(g, false)).filter((g) => g.notes.length)];
  } else hands = [group(notes, drums ? 0 : opt.semi)];

  if (drums) for (const g of hands[0]) g.end = (Math.floor(g.q / TICK) + 1) * TICK;   // 타악기는 다음 박까지 채워 읽기 쉽게

  const clean = (s) => s.replace(/["\\]/g, "'");
  let tex = `\\title "${clean(opt.title)}"\n\\tempo ${Math.round(song.bpm)}\n.\n\\track "${opt.name}"\n`;
  const index = [], from = []; let frets = null;
  hands.forEach((groups, h) => {
    const bassy = stem === 'bass' || h === 1;
    if (drums) tex += '\\staff{score}\n\\instrument percussion\n';
    else if (fret) {
      tex += `\\staff{${opt.view === 'tab' ? 'tabs' : opt.view === 'score' ? 'score' : 'score tabs'}}\n\\instrument ${stem === 'bass' ? 33 : 25}\n`;
      tex += `\\tuning (${opt.tuning.map((p) => pname(p, false)).join(' ')})\n` + (opt.capo ? `\\capo ${opt.capo}\n` : '');
    } else tex += `\\staff{score}\n\\tuning piano\n\\instrument ${stem === 'vocals' ? 52 : 0}\n`;
    const fing = fret ? pinned(finger(groups, opt.tuning, opt.capo), opt.tuning, opt.capo, opt.semi, opt.strings) : null; frets ??= fing;
    const { ev, trip } = events(groups, total);
    let k = 0;
    bars.forEach(([ba, bb], bi) => {
      const s = ba * TICK, e = bb * TICK;
      let line = '';
      if (!bi || bb - ba !== bars[bi - 1][1] - bars[bi - 1][0]) line += `\\ts ${bb - ba} 4 `;
      if (!bi) line += (drums ? '' : `\\ks ${key.tex} `) + (bassy ? '\\clef f4 ' : drums ? '' : '\\clef g2 ');
      while (k < ev.length && ev[k].b <= s) k++;
      for (let j = k; j < ev.length && ev[j].a < e; j++) {
        const x = ev[j], a = Math.max(x.a, s), b = Math.min(x.b, e);
        for (const [q, , dur] of split(a, b, trip)) {
          const tie = q > x.a ? '{t}' : '';
          let body = 'r';
          if (x.i >= 0) {
            const ns = fret ? fing[x.i].at.map((n) => `${n.f}.${n.s + 1}${tie}`)
              : drums ? (tie ? [] : [...new Set(groups[x.i].notes.map((n) => n.p))].map(String))
                : [...new Set(groups[x.i].notes.map((n) => n.p))].map((p) => pname(p, key.flat) + tie);
            if (ns.length) body = `(${ns.join(' ')})`;
          }
          let [d, fx = ''] = dur.split('{');
          fx = fx.replace('}', '');
          const ch = !h && !drums && q % TICK === 0 && chords.get(q / TICK);
          if (ch) fx += ` ch "${ch}"`;
          line += `${body}.${d}${fx ? `{${fx.trim()}}` : ''} `;
          if (!h) { index.push(q); from.push(x.i >= 0 ? x.a : -1); }
        }
      }
      tex += line + '|\n';
    });
  });
  return { tex, index, from, frets };
}

// 틱 ↔ 초
export function tickTime(song, q) {
  const b = song.beats, i = Math.min(b.length - 1, Math.floor(q / TICK)), step = (b[i + 1] ?? b[i] + (b[i] - b[i - 1])) - b[i];
  return b[i] + (q / TICK - i) * step;
}
export function timeTick(song, t) { return beatAt(song, t) * TICK; }
export function beatAt(song, t) {
  const b = song.beats;
  let lo = 0, hi = b.length - 1;
  if (t <= b[0]) return 0;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (b[m] <= t) lo = m; else hi = m - 1; }
  const step = (b[lo + 1] ?? b[lo] + 0.5) - b[lo];
  return lo + Math.min(0.999, (t - b[lo]) / step);
}

// 코드 폼: [6번줄..1번줄], -1은 치지 않음
const OPEN = { C: [-1, 3, 2, 0, 1, 0], A: [-1, 0, 2, 2, 2, 0], G: [3, 2, 0, 0, 0, 3], E: [0, 2, 2, 1, 0, 0], D: [-1, -1, 0, 2, 3, 2],
  Am: [-1, 0, 2, 2, 1, 0], Em: [0, 2, 2, 0, 0, 0], Dm: [-1, -1, 0, 2, 3, 1], A7: [-1, 0, 2, 0, 2, 0], E7: [0, 2, 0, 1, 0, 0], D7: [-1, -1, 0, 2, 1, 2],
  G7: [3, 2, 0, 0, 0, 1], C7: [-1, 3, 2, 3, 1, 0], B7: [-1, 2, 1, 2, 0, 2], Am7: [-1, 0, 2, 0, 1, 0], Em7: [0, 2, 0, 0, 0, 0], Dm7: [-1, -1, 0, 2, 1, 1],
  Cmaj7: [-1, 3, 2, 0, 0, 0], Fmaj7: [-1, -1, 3, 2, 1, 0], Amaj7: [-1, 0, 2, 1, 2, 0], Dmaj7: [-1, -1, 0, 2, 2, 2], Gmaj7: [3, 2, 0, 0, 0, 2],
  Asus4: [-1, 0, 2, 2, 3, 0], Dsus4: [-1, -1, 0, 2, 3, 3], Esus4: [0, 2, 2, 2, 0, 0] };
const EFORM = { '': [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], maj7: [0, -1, 1, 1, 0, -1], sus4: [0, 2, 2, 2, 0, 0], 5: [0, 2, 2, -1, -1, -1] };
const AFORM = { '': [-1, 0, 2, 2, 2, 0], m: [-1, 0, 2, 2, 1, 0], 7: [-1, 0, 2, 0, 2, 0], m7: [-1, 0, 2, 0, 1, 0], maj7: [-1, 0, 2, 1, 2, 0], sus4: [-1, 0, 2, 2, 3, 0], dim: [-1, 0, 1, 2, 1, -1] };
export function chordShape(root, q) {
  const o = OPEN[SHARP[root] + q];
  if (o) return o;
  const e = mod(root - 4, 12), a = mod(root - 9, 12);
  const [f, base] = EFORM[q] && (e <= a || !AFORM[q]) ? [EFORM[q], e] : [AFORM[q], a];
  return f.map((x) => (x < 0 ? -1 : x + base));
}
