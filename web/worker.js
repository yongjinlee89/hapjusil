// 분리·분석을 화면과 다른 스레드에서 처리한다.
import * as ort from './vendor/ort/ort.webgpu.min.mjs';
import * as D from './demucs.js';
import { resample } from './dsp.js';
import { findBeats, harmony, transcribe } from './music.js';
import { put, get } from './db.js';
const SR = 44100, SEG = SR * 6, STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], CACHE = 'models-1';
ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
let gpu; const hasGpu = () => (gpu ??= (async () => { try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; } })());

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
  const spec = r.spec.data, wave = r.wave.data; iw.postMessage({ spec, wave }, [...new Set([spec.buffer, wave.buffer])]);
});
const T = (d, s) => new ort.Tensor('float32', d, s);
const pitch = async () => { const s = await model('pitch.onnx'); return async (b, n) => { const o = await s.run({ [s.inputNames[0]]: T(b, [n, 43844, 1]) }); return [o['StatefulPartitionedCall:1'].data, o['StatefulPartitionedCall:2'].data]; }; };

async function separate(s, L, R, prog, mono) {
  const n = L.length, step = Math.floor(D.LEN * 0.75), pad = D.LEN - step, count = Math.max(1, Math.ceil((n + 2 * pad - D.LEN) / step) + 1), net = await model('demucs6.onnx');
  let mean = 0, sd = 0; for (let i = 0; i < n; i++) mean += (L[i] + R[i]) / 2; mean /= n; for (let i = 0; i < n; i++) sd += ((L[i] + R[i]) / 2 - mean) ** 2; sd = Math.sqrt(sd / n) + 1e-8;
  const win = Float32Array.from({ length: D.LEN }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 1) / (D.LEN + 1)));
  const acc = new Float32Array(12 * D.LEN), wsum = new Float32Array(D.LEN), seg = STEMS.map(() => [new Float32Array(SEG), new Float32Array(SEG)]);
  s.present = Object.fromEntries(STEMS.map((k) => [k, []])); const pk = STEMS.map(() => new Uint8Array(Math.ceil(n / 2205))); let at = 0;
  const flush = async () => {                    // 6초가 찰 때마다 저장
    const i = Math.floor((at - 1) / SEG), a = i * SEG, len = at - a, oth = seg[5];
    for (let c = 0; c < 2; c++) { const x = c ? R : L; for (let k = 0; k < len; k++) oth[c][k] = x[a + k] - seg[0][c][k] - seg[1][c][k] - seg[2][c][k] - seg[3][c][k] - seg[4][c][k]; }
    for (let j = 0; j < 6; j++) {
      const [l, r] = seg[j]; let mx = 0;
      for (let k = 0; k < len; k++) { const v = Math.max(Math.abs(l[k]), Math.abs(r[k])); if (v > mx) mx = v; const p = Math.floor((a + k) / 2205), q = Math.min(255, v * 255); if (q > pk[j][p]) pk[j][p] = q; }
      if (mx < 0.001) continue;
      const b = new Int16Array(2 * len), cv = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      for (let k = 0; k < len; k++) { b[k] = cv(l[k]); b[len + k] = cv(r[k]); }
      await put('seg', `${s.id}/${s.rev}/${STEMS[j]}_${i}`, b.buffer); s.present[STEMS[j]].push(i);
      const m = j === 2 ? mono.bass : j > 2 ? mono.harm : null; if (m) for (let k = 0; k < len; k++) m[a + k] += (l[k] + r[k]) / 2;
    }
  };
  const start = (i) => {
    const a = i * step - pad, x = new Float32Array(2 * D.LEN); let mx = 0;
    for (let k = 0; k < D.LEN; k++) { let p = a + k; if (n > pad) { if (p < 0) p = -p; else if (p >= n && p < n + pad) p = 2 * n - 2 - p; } if (p < 0 || p >= n) continue; const l = L[p], r = R[p]; mx = Math.max(mx, Math.abs(l), Math.abs(r)); x[k] = (l - mean) / sd; x[D.LEN + k] = (r - mean) / sd; }
    return mx > 1e-4 ? net.run({ mix: T(x, [1, 2, D.LEN]), mag: T(D.forward(x), [1, 4, 2048, 336]) }) : Promise.resolve(null);
  };
  let next = start(0);
  for (let i = 0; i < count; i++) {
    const r = await next; if (stop.has(s.id)) throw new Error('stopped');
    const inv = r && inverse(r); inv?.catch(() => {});                       // 역변환과 다음 조각 계산을 동시에
    next = i + 1 < count ? start(i + 1) : null; next?.catch(() => {});
    if (r) { const w = await inv; for (let j = 0; j < 12; j++) for (let k = 0, b = j * D.LEN; k < D.LEN; k++) acc[b + k] += w[b + k] * win[k] * sd; }
    for (let k = 0; k < D.LEN; k++) wsum[k] += win[k];
    const a = i * step - pad, end = i + 1 < count ? step : D.LEN;
    for (let k = Math.max(0, -a); k < end && a + k < n;) {
      const m = Math.min(end - k, n - a - k, SEG - at % SEG), o = at % SEG;
      for (let j = 0; j < 6; j++) { const t = STEMS.indexOf(D.ORDER[j]); if (t === 5) continue; for (let c = 0; c < 2; c++) { const b = (j * 2 + c) * D.LEN + k, q = seg[t][c]; for (let z = 0; z < m; z++) q[o + z] = acc[b + z] / Math.max(1e-6, wsum[k + z]); } }
      at += m; k += m; if (at % SEG === 0 || at === n) await flush();
    }
    for (let j = 0; j < 12; j++) { const b = j * D.LEN; acc.copyWithin(b, b + step, b + D.LEN); acc.fill(0, b + D.LEN - step, b + D.LEN); }
    wsum.copyWithin(0, step); wsum.fill(0, D.LEN - step);
    prog((i + 1) / count);
  }
  iw?.terminate(); iw = null;
  s.peaks = Object.fromEntries(STEMS.map((k, j) => { let b = ''; for (const v of pk[j]) b += String.fromCharCode(v); return [k, btoa(b)]; }));
}
async function process({ song: s, L, R }) {
  const say = (stage, progress) => postMessage({ t: 'prog', id: s.id, stage, progress }), t0 = performance.now(), n = L.length;
  const g = await hasGpu(), name = g ? '악기 분리 중' : '악기 분리 중 (이 기기는 그래픽 가속을 쓸 수 없어 오래 걸립니다)';
  say('분리 모델 준비 중', 0.01); await model('demucs6.onnx', (p) => say('분리 모델 받는 중 (처음 한 번만)', 0.15 * p));
  const mono = { bass: new Float32Array(n), harm: new Float32Array(n) }, t1 = performance.now(); say(name, 0.15);
  await separate(s, L, R, (p) => say(name, 0.15 + 0.6 * p), mono); await drop('demucs6.onnx');
  const t2 = performance.now(); say('박자 찾는 중', 0.76);
  const m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = (L[i] + R[i]) / 2;
  const bt = await model('beat.onnx');
  Object.assign(s, await findBeats(resample(m, SR, 22050), async (x) => { const o = await bt.run({ mel: T(x, [1, 1500, 128]) }); return [o.beat.data, o.downbeat.data]; })); await drop('beat.onnx');
  say('코드 분석 중', 0.88);
  Object.assign(s, await harmony(resample(mono.harm, SR, 22050), resample(mono.bass, SR, 22050), s.beats, s.downs, await pitch()));
  const gaps = s.beats.slice(1).map((v, i) => v - s.beats[i]).sort((a, b) => a - b);
  Object.assign(s, { bpm: Math.round(600 / gaps[gaps.length >> 1]) / 10, status: 'ready', stage: '', progress: 1, timing: { model: t1 - t0, separate: t2 - t1, analyze: performance.now() - t2, gpu: g } });
  if (stop.has(s.id)) throw new Error('stopped');
  await put('songs', s.id, s); return s;
}
async function score({ song: s, stem }) {
  const key = `${s.id}/${s.rev}/${stem}`, old = await get('score', key); if (old) return old;
  const x = new Float32Array(s.n);
  for (const i of s.present[stem]) { const b = new Int16Array(await get('seg', `${s.id}/${s.rev}/${stem}_${i}`)), h = b.length / 2; for (let k = 0; k < h; k++) x[i * s.seg + k] = (b[k] + b[h + k]) / 65534; }
  const notes = await transcribe(stem, x, s.beats, stem === 'drums' ? null : await pitch());
  await put('score', key, notes); return notes;
}
const stop = new Set(), JOB = { process, score }; let chain = Promise.resolve();
onmessage = ({ data: m }) => {
  if (m.t === 'stop') return stop.add(m.id);
  chain = chain.then(async () => {
    try { if (stop.has(m.song.id)) throw new Error('stopped'); postMessage({ t: 'ok', job: m.job, r: await JOB[m.t](m) }); }
    catch (e) { console.error(e); postMessage({ t: 'err', job: m.job, id: m.song.id, error: /[가-힣]|stopped/.test(e.message) ? e.message : '이 기기에서 처리하지 못했습니다. 메모리가 부족하면 다른 탭을 닫거나 PC에서 열어 주세요.' }); }
  });
};
