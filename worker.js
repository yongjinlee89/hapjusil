// 분리·분석을 화면과 다른 스레드에서 처리한다.
import * as ort from './vendor/ort/ort.webgpu.min.mjs';
import * as D from './demucs.js';
import * as R6 from './roformer.js';
import { resample } from './dsp.js';
import { findBeats, harmony, transcribe } from './music.js';
import { makeGrid, tempo } from './rhythm.js';
import { put, get, wipe } from './db.js';
const SR = 44100, SEG = SR * 6, STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], CACHE = 'models-1';
ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
let gpu; const hasGpu = () => (gpu ??= (async () => { try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; } })());

// 고음질 모델은 커서 여러 조각으로 나눠 두었다. 받다가 끊겨도 받은 조각부터 이어진다.
async function parts(name, count, prog) {
  const all = []; for (let i = 0; i < count; i++) all.push(await file(`${name}.${i}`, (p) => prog((i + p) / count)));
  const b = new Uint8Array(all.reduce((a, p) => a + p.length, 0)); let o = 0; while (all.length) { const p = all.shift(); b.set(p, o); o += p.length; }
  return b;
}
async function file(name, prog) {              // 모델은 처음 한 번만 받고 기기에 남긴다
  const url = new URL('models/' + name, import.meta.url).href, c = await caches.open(CACHE).catch(() => null);
  const hit = await c?.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer());
  let r; try { r = await fetch(url); } catch { throw new Error('분리 모델을 받지 못했습니다. 인터넷 연결을 확인해 주세요.'); }
  if (!r.ok) throw new Error('분리 모델을 받지 못했습니다.');
  const tot = +r.headers.get('content-length') || 0, parts = []; let n = 0;
  for (const rd = r.body.getReader(); ;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; prog?.(tot ? Math.min(1, n / tot) : 0); }
  const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; }
  await c?.put(url, new Response(b)).catch(() => {});
  return b;
}
const cache = {};
const model = (name, prog) => (cache[name] ??= (async () => {
  const b = await file(name, prog);
  if (await hasGpu()) try { return await ort.InferenceSession.create(b, { executionProviders: ['webgpu'] }); } catch (e) { console.warn(e); }
  return ort.InferenceSession.create(b, { executionProviders: ['wasm'] });
})().catch((e) => { delete cache[name]; throw e; }));
const drop = async (name) => { const s = await cache[name]?.catch(() => null); delete cache[name]; await s?.release(); };
let iw; const inverse = (r) => new Promise((ok, no) => {
  iw ??= new Worker(new URL('istft.js', import.meta.url), { type: 'module' });
  iw.onmessage = (e) => ok(e.data); iw.onerror = () => { iw = null; no(new Error('istft')); };
  if (r.drums) return iw.postMessage(r);
  if (r.mask) return iw.postMessage(r, [r.mask.buffer]);
  const spec = r.spec.data, wave = r.wave.data; iw.postMessage({ spec, wave }, [...new Set([spec.buffer, wave.buffer])]);
});
const T = (d, s) => new ort.Tensor('float32', d, s);
const pitch = async () => { const s = await model('pitch.onnx'); return async (b, n) => { const o = await s.run({ [s.inputNames[0]]: T(b, [n, 43844, 1]) }); return [o['StatefulPartitionedCall:1'].data, o['StatefulPartitionedCall:2'].data]; }; };

// 녹음 중이면 소리가 계속 들어온다. wait(k): k번째 표본까지 오거나 녹음이 끝날 때까지 기다린다.
class Source {
  constructor(L, R, done) { this.L = L; this.R = R; this.have = done ? L.length : 0; this.done = done; this.dead = false; this.wake = []; }
  push(l, r) { const k = Math.min(l.length, this.L.length - this.have); if (k > 0) { this.L.set(l.subarray(0, k), this.have); this.R.set(r.subarray(0, k), this.have); this.have += k; } this.poke(); }
  close() { this.done = true; this.poke(); }
  poke() { this.wake.splice(0).forEach((f) => f()); }
  async wait(k) { while (!this.done && !this.dead && this.have < k) await new Promise((f) => this.wake.push(f)); if (this.dead) throw new Error('stopped'); }
}
async function separate(s, src, prog, mono) {
  const { L, R } = src, cap = L.length, step = Math.floor(D.LEN * 0.75), pad = D.LEN - step, net = await model('demucs6.onnx');
  const count = () => (src.done ? Math.max(1, Math.ceil((src.have + 2 * pad - D.LEN) / step) + 1) : Infinity);
  const win = Float32Array.from({ length: D.LEN }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (D.LEN + 1)));
  const acc = new Float32Array(12 * D.LEN), wsum = new Float32Array(D.LEN), { seg, pk, save } = writer(s, L, R, cap, mono); let at = 0;
  const prep = async (i) => {
    const a = i * step - pad; await src.wait(a + D.LEN); if (i >= count()) return null;
    const n = src.done ? src.have : Infinity, x = new Float32Array(2 * D.LEN); let mx = 0;
    for (let k = 0; k < D.LEN; k++) { let p = a + k; if (n > pad) { if (p < 0) p = -p; else if (p >= n && p < n + pad) p = 2 * n - 2 - p; } if (p < 0 || p >= n) continue; const l = L[p], r = R[p]; mx = Math.max(mx, Math.abs(l), Math.abs(r)); x[k] = l; x[D.LEN + k] = r; }
    if (mx <= 1e-4) return { quiet: true };
    const g = 0.1 / mx; for (let k = 0; k < x.length; k++) x[k] *= g;       // 모델이 조각마다 정규화하므로 크기만 맞춘다
    return { x, g, mag: D.forward(x) };
  };
  const exec = (c) => (!c || c.quiet ? null : net.run({ mix: T(c.x, [1, 2, D.LEN]), mag: T(c.mag, [1, 4, 2048, 336]) }));
  // GPU가 한 조각을 도는 동안 앞 조각의 역변환과 다음 조각의 준비를 함께 한다.
  let cur = await prep(0), run = Promise.resolve(exec(cur)), nx = prep(1); nx.catch(() => {});
  for (let i = 0; cur; i++) {
    const r = await run; if (stop.has(s.id)) throw new Error('stopped');
    const inv = r && inverse(r), after = nx; inv?.catch(() => {});
    run = after.then(exec); run.catch(() => {});
    nx = after.then(async (c) => { if (!c) return null; await new Promise((f) => setTimeout(f, 5)); return prep(i + 2); }); nx.catch(() => {});
    if (r) { const w = await inv; for (let j = 0; j < 12; j++) for (let k = 0, b = j * D.LEN; k < D.LEN; k++) acc[b + k] += w[b + k] * win[k] / cur.g; }
    for (let k = 0; k < D.LEN; k++) wsum[k] += win[k];
    const n = src.done ? src.have : Infinity, a = i * step - pad, end = i + 1 < count() ? step : D.LEN;
    for (let k = Math.max(0, -a); k < end && a + k < n;) {
      const m = Math.min(end - k, n - a - k, SEG - at % SEG), o = at % SEG;
      for (let j = 0; j < 6; j++) { const t = STEMS.indexOf(D.ORDER[j]); if (t === 5) continue; for (let c = 0; c < 2; c++) { const b = (j * 2 + c) * D.LEN + k, q = seg[t][c]; for (let z = 0; z < m; z++) q[o + z] = acc[b + z] / Math.max(1e-6, wsum[k + z]); } }
      at += m; k += m; if (at % SEG === 0 || at === n) await save(at);
    }
    for (let j = 0; j < 12; j++) { const b = j * D.LEN; acc.copyWithin(b, b + step, b + D.LEN); acc.fill(0, b + D.LEN - step, b + D.LEN); }
    wsum.copyWithin(0, step); wsum.fill(0, D.LEN - step);
    prog(src.done ? (i + 1) / count() : at / cap);
    cur = await after;
  }
  const n = src.have; if (at % SEG && at < n) throw new Error('separate');
  s.peaks = peaks(pk, n);
}
const peaks = (pk, n) => Object.fromEntries(STEMS.map((k, j) => { let b = ''; for (const v of pk[j].subarray(0, Math.ceil(n / 2205))) b += String.fromCharCode(v); return [k, btoa(b)]; }));

// 고음질 분리. 이미 분리해 둔 소리를 합쳐 원곡을 되살린 뒤 BS-RoFormer로 다시 나눈다. local.js가 따로 띄운 워커에서 돈다.
const canHq = async () => { try { return !phone && !!(await navigator.gpu?.requestAdapter())?.features.has('shader-f16'); } catch { return false; } };
async function hq({ song: s, mark }) {
  const say = (stage, progress) => postMessage({ t: 'prog', id: s.id, stage, progress }), t0 = performance.now(), { LEN, FR, W } = R6;
  if (!(await canHq())) throw new Error('이 기기의 그래픽 장치로는 고음질 분리를 할 수 없습니다.');
  const buf = await parts('roformer.onnx', HQ_PARTS, (p) => say('고음질 모델 받는 중 (처음 한 번만)', p * 0.2));
  say('고음질 모델 준비 중', 0.2);
  const net = await ort.InferenceSession.create(buf, { executionProviders: [{ name: 'webgpu', storageBufferCacheMode: 'simple' }] });   // 기본 방식은 그래픽 메모리를 몇 배로 쓴다
  const n = s.n, L = new Float32Array(n), R = new Float32Array(n), old = `${s.id}/${s.rev}`;
  for (const k of STEMS) for (const i of s.present[k]) { const b = new Int16Array(await get('seg', `${old}/${k}_${i}`)), h = b.length / 2, a = i * SEG; for (let q = 0; q < h; q++) { L[a + q] += b[q] / 32767; R[a + q] += b[h + q] / 32767; } }
  const t = { ...s, rev: 'hq' }; if (!mark) { await wipe('seg', `${s.id}/hq`); await wipe('score', `${s.id}/hq`); }
  const step = LEN / 2, count = Math.max(1, Math.ceil(n / step) + 1), win = Float32Array.from({ length: LEN }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / LEN));
  const { seg, pk, save } = writer(t, L, R, n, null), half = new Float32Array(12 * step); let at = 0;    // 반씩 겹친 창은 더하면 1이 된다
  if (mark) { at = mark.at; t.present = mark.present; pk.forEach((p, j) => p.set(mark.pk[j])); }                       // 멈췄던 곳부터. 저장 단위 6초는 step의 배수다
  const i0 = at / step;
  const prep = (i) => {
    if (i >= count) return null; const a = (i - 1) * step, x = new Float32Array(2 * LEN); let mx = 0;
    for (let k = 0; k < LEN; k++) { let p = a + k; if (p < 0) p = -p; else if (p >= n) p = 2 * n - 2 - p; if (p < 0 || p >= n) continue; x[k] = L[p]; x[LEN + k] = R[p]; mx = Math.max(mx, Math.abs(L[p]), Math.abs(R[p])); }
    return mx > 1e-4 ? { spec: R6.forward(x) } : { quiet: true };
  };
  const exec = (c) => (!c || c.quiet ? null : net.run({ spec: T(c.spec, [FR, W]) }));
  let cur = prep(i0), run = Promise.resolve(exec(cur)), nx = Promise.resolve(prep(i0 + 1));
  for (let i = i0; cur; i++) {
    while (pause) await new Promise((f) => setTimeout(f, 300));
    const r = await run, inv = r && inverse({ mask: r.mask.data, spec: cur.spec }), after = nx; inv?.catch(() => {});
    run = after.then(exec); run.catch(() => {});
    nx = after.then(async (c) => { if (!c) return null; await new Promise((f) => setTimeout(f, 5)); return prep(i + 2); });
    const w = r && await inv, a = (i - 1) * step;
    for (let k = i > i0 ? 0 : step; k < step && a + k < n;) {
      const o = at % SEG, m = Math.min(step - k, n - a - k, SEG - o);
      for (let j = 0; j < 6; j++) { const d = STEMS.indexOf(R6.ORDER[j]); if (d === 5) continue; for (let c = 0; c < 2; c++) { const q = seg[d][c], b = (j * 2 + c) * step + k, z = (j * 2 + c) * LEN + k; for (let e = 0; e < m; e++) q[o + e] = half[b + e] + (w ? w[z + e] * win[k + e] : 0); } }
      at += m; k += m; if (at % SEG === 0 || at === n) { await save(at); if (at < n) postMessage({ t: 'mark', mark: { at, present: t.present, pk } }); }
    }
    for (let j = 0; j < 12; j++) for (let k = 0; k < step; k++) half[j * step + k] = w ? w[j * LEN + step + k] * win[step + k] : 0;
    say(pause ? '새 곡을 먼저 분리하는 중' : '고음질로 다시 분리 중', 0.2 + 0.8 * (i + 1) / count);
    cur = await after;
  }
  if (at !== n) throw new Error('separate');
  t.peaks = peaks(pk, n); t.hqTime = performance.now() - t0; await put('songs', s.id, t); return t;
}
const HQ_PARTS = 8; let pause = false;
// 6초가 찰 때마다 악기별로 저장한다. '그 외'는 원곡에서 나머지를 뺀 것이라 모두 합치면 원곡이 된다.
function writer(s, L, R, cap, mono) {
  const seg = STEMS.map(() => [new Float32Array(SEG), new Float32Array(SEG)]), pk = STEMS.map(() => new Uint8Array(Math.ceil(cap / 2205)));
  s.present = Object.fromEntries(STEMS.map((k) => [k, []]));
  const save = async (at) => {
    const i = Math.floor((at - 1) / SEG), a = i * SEG, len = at - a, oth = seg[5];
    for (let c = 0; c < 2; c++) { const x = c ? R : L; for (let k = 0; k < len; k++) oth[c][k] = x[a + k] - seg[0][c][k] - seg[1][c][k] - seg[2][c][k] - seg[3][c][k] - seg[4][c][k]; }
    for (let j = 0; j < 6; j++) {
      const [l, r] = seg[j]; let mx = 0;
      for (let k = 0; k < len; k++) { const v = Math.max(Math.abs(l[k]), Math.abs(r[k])); if (v > mx) mx = v; const p = Math.floor((a + k) / 2205), q = Math.min(255, v * 255); if (q > pk[j][p]) pk[j][p] = q; }
      if (mx < 0.001) continue;
      const b = new Int16Array(2 * len), cv = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      for (let k = 0; k < len; k++) { b[k] = cv(l[k]); b[len + k] = cv(r[k]); }
      await put('seg', `${s.id}/${s.rev}/${STEMS[j]}_${i}`, b.buffer); s.present[STEMS[j]].push(i);
      const m = !mono ? null : j === 1 ? mono.drums : j === 2 ? mono.bass : j > 2 ? mono.harm : null; if (m) for (let k = 0; k < len; k++) m[a + k] += (l[k] + r[k]) / 2;
    }
  };
  return { seg, pk, save };
}
const phone = /Android|iPhone|iPad/.test(navigator.userAgent), idle = (n) => (phone ? drop(n) : null);   // PC는 다음 곡을 위해 모델을 남겨 둔다
// 모델을 미리 올리고 한 번 돌려 셰이더 준비까지 끝낸다.
let warmed; async function warm({ always }) {
  if (warmed || phone || !(await hasGpu())) return;
  if (!always) { const c = await caches.open(CACHE); for (const f of ['demucs6.onnx', 'beat.onnx', 'pitch.onnx']) if (!(await c.match(new URL('models/' + f, import.meta.url).href))) return; }
  warmed = true;
  const d = await model('demucs6.onnx'); await d.run({ mix: T(new Float32Array(2 * D.LEN), [1, 2, D.LEN]), mag: T(new Float32Array(4 * 2048 * 336), [1, 4, 2048, 336]) });
  await (await model('beat.onnx')).run({ mel: T(new Float32Array(192000), [1, 1500, 128]) }); await (await pitch())(new Float32Array(8 * 43844), 8);
}
async function process({ song: s, L, R }) {
  const say = (stage, progress) => postMessage({ t: 'prog', id: s.id, stage, progress }), t0 = performance.now(), src = lives.get(s.id) || new Source(L, R, true), cap = src.L.length;
  const g = await hasGpu(), name = g ? '악기 분리 중' : '악기 분리 중 (이 기기는 그래픽 가속을 쓸 수 없어 오래 걸립니다)';
  say('분리 모델 준비 중', 0.01); await model('demucs6.onnx', (p) => say('분리 모델 받는 중 (처음 한 번만)', 0.15 * p));
  const mono = { drums: new Float32Array(cap), bass: new Float32Array(cap), harm: new Float32Array(cap) }, t1 = performance.now(); say(name, 0.15);
  await separate(s, src, (p) => say(name, 0.15 + 0.6 * p), mono); await idle('demucs6.onnx');
  const n = src.have; ({ L, R } = src); Object.assign(s, { n, duration: n / SR });
  const t2 = performance.now(); say('박자 찾는 중', 0.76);
  const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = (L[i] + R[i]) / 2;
  const bt = await model('beat.onnx');
  const hits = s.present.drums.length ? inverse({ drums: mono.drums.slice(0, n) }) : []; hits.catch?.(() => {});
  const raw = await findBeats(resample(m, SR, 22050), async (x) => { const o = await bt.run({ mel: T(x, [1, 1500, 128]) }); return [o.beat.data, o.downbeat.data]; }, true); await idle('beat.onnx');
  const tb = performance.now(); Object.assign(s, makeGrid(raw.b, raw.d, s.duration, await hits));
  say('코드 분석 중', 0.88);
  Object.assign(s, await harmony(resample(mono.harm.subarray(0, n), SR, 22050), resample(mono.bass.subarray(0, n), SR, 22050), s.beats, s.downs, await pitch()));
  Object.assign(s, { bpm: tempo(s.beats), status: 'ready', stage: '', progress: 1, timing: { model: t1 - t0, separate: t2 - t1, analyze: performance.now() - t2, beat: tb - t2, gpu: g } });
  if (stop.has(s.id)) throw new Error('stopped');
  await put('songs', s.id, s); return s;
}
async function score({ song: s, stem }) {
  const key = `${s.id}/${s.rev}/${stem}/3`, old = await get('score', key); if (old) return old;
  const x = new Float32Array(s.n);
  for (const i of s.present[stem]) { const b = new Int16Array(await get('seg', `${s.id}/${s.rev}/${stem}_${i}`)), h = b.length / 2; for (let k = 0; k < h; k++) x[i * s.seg + k] = (b[k] + b[h + k]) / 65534; }
  const notes = await transcribe(stem, x, s.beats, stem === 'drums' ? null : await pitch());
  await put('score', key, notes); return notes;
}
const stop = new Set(), lives = new Map(), JOB = { process, score, warm, hq, canHq }; let chain = Promise.resolve();
onmessage = ({ data: m }) => {
  const src = lives.get(m.id);
  if (m.t === 'pause') { pause = m.on; return; }
  if (m.t === 'stop') { stop.add(m.id); if (src) { src.dead = true; src.poke(); } return; }
  if (m.t === 'pcm') return src?.push(m.L, m.R);
  if (m.t === 'end') return src?.close();
  if (m.live) lives.set(m.song.id, new Source(new Float32Array(m.live), new Float32Array(m.live), false));
  chain = chain.then(async () => {
    try { if (stop.has(m.song?.id)) throw new Error('stopped'); postMessage({ t: 'ok', job: m.job, r: await JOB[m.t](m) }); }
    catch (e) { console.error(e); postMessage({ t: 'err', job: m.job, id: m.song?.id, error: /[가-힣]|stopped/.test(e.message) ? e.message : '이 기기에서 처리하지 못했습니다. 메모리가 부족하면 다른 탭을 닫거나 PC에서 열어 주세요.' }); }
    finally { if (m.t === 'process') lives.delete(m.song.id); }
  });
};
