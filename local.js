// 서버 없이 이 브라우저만으로 돌아가는 백엔드. PC 서버의 /api와 같은 모양으로 답한다.
import { get, all, put, wipe, removeSong } from './db.js';
import { midiFile } from './music.js';
const SR = 44100, SEG = SR * 6, MAX = 600, STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
const live = new Map(), wait = new Map(), up = new Map(); let w, no = 0, lock, hw;
const nope = () => { throw new Error('곡을 찾을 수 없습니다.'); };
const find = async (id) => live.get(id) || await get('songs', id) || nope();
function worker() {
  if (w) return w;
  w = new Worker(new URL('worker.js', import.meta.url), { type: 'module' });
  w.onmessage = ({ data: m }) => {
    if (m.t === 'prog') { const s = live.get(m.id); if (s) Object.assign(s, { stage: m.stage, progress: m.progress }); return; }
    const p = wait.get(m.job); wait.delete(m.job); if (m.t === 'ok') p?.[0](m.r); else p?.[1](new Error(m.error));
  };
  w.onerror = () => { wait.forEach((p) => p[1](new Error('처리 중 오류가 났습니다. 화면을 새로 고쳐 주세요.'))); wait.clear(); w = null; };
  return w;
}
const job = (m, tr = []) => new Promise((ok, bad) => { const j = ++no; wait.set(j, [ok, bad]); worker().postMessage({ ...m, job: j }, tr); });
const busy = () => [...live.values()].some((s) => s.status === 'working');
addEventListener('beforeunload', (e) => { if (busy() || hw) e.preventDefault(); });

export async function addSound(blob, title, artist = '') {
  if (blob.size > 400 << 20) throw new Error('400MB가 넘는 파일은 열 수 없습니다.');
  let a; try { a = await new OfflineAudioContext(2, 1, SR).decodeAudioData(await blob.arrayBuffer()); } catch { throw new Error('이 브라우저가 읽을 수 없는 파일입니다. MP3, WAV, M4A 파일을 넣어 주세요.'); }
  if (a.duration < 2) throw new Error('소리가 너무 짧습니다.');
  if (a.duration > MAX) throw new Error('웹에서는 10분까지 분리할 수 있습니다.');
  const L = a.getChannelData(0).slice(), R = a.getChannelData(a.numberOfChannels > 1 ? 1 : 0).slice();
  return begin({ title, artist, duration: L.length / SR, n: L.length }, { L, R }, [L.buffer, R.buffer]);
}
function begin(info, msg, tr) {
  const id = 'web-' + crypto.randomUUID().slice(0, 13);
  const s = { id, artist: '', status: 'working', stage: busy() ? '앞 곡이 끝나기를 기다리는 중' : '준비 중', progress: 0, created: Date.now() / 1000, rev: 'web', upgrading: false, seg: SEG, sr: SR, ...info };
  live.set(id, s); hw?.postMessage({ t: 'pause', on: true }); navigator.storage?.persist?.();
  navigator.wakeLock?.request('screen').then((l) => { lock?.release(); lock = l; }, () => {});
  job({ t: 'process', song: { ...s }, ...msg }, tr).then((r) => live.has(id) && Object.assign(s, r), async (e) => { if (live.has(id)) Object.assign(s, { status: 'error', error: e.message, progress: 0 }); await wipe('seg', id).catch(() => {}); })
    .finally(() => { if (!busy()) { lock?.release(); lock = null; hw?.postMessage({ t: 'pause', on: false }); } });
  return s;
}
// 녹음하면서 바로 분리한다. 소리를 push로 넣고 end로 끝낸다.
export function liveSound(title, seconds) {
  const s = begin({ title, duration: seconds, n: 0 }, { live: Math.ceil(Math.min(MAX, seconds + 10) * SR) }); let got = 0;
  return { song: s, seconds: () => got / SR, push(L, R) { got += L.length; worker().postMessage({ t: 'pcm', id: s.id, L, R }, [L.buffer, R.buffer]); },
    end() { worker().postMessage({ t: 'end', id: s.id }); }, cancel: () => api('/songs/' + s.id, { method: 'DELETE' }) };
}
// ---------- 고음질 ----------
// 큰 모델은 따로 띄운 워커에서 돌리고 끝나면 통째로 닫아 그래픽 메모리를 비운다. 한 번에 한 곡씩 처리한다.
let can; export const canHq = () => (can ??= job({ t: 'canHq' }).catch(() => false));
let line = Promise.resolve();
export function upgrade(id) {
  if (up.has(id)) return;
  const u = { upgrading: true, stage: '고음질 분리 대기 중', progress: 0, upgrade_error: null }; up.set(id, u);
  line = line.then(async () => {
    let l; try {
      while (busy()) await new Promise((f) => setTimeout(f, 500));
      if (!up.has(id)) return;
      if (w && !wait.size) { w.terminate(); w = null; }               // 놀고 있는 빠른 분리 모델을 내린다
      l = await navigator.wakeLock?.request('screen').catch(() => null);
      const s = await get('songs', id) || nope(), old = s.rev;
      let mark = null, t = null;
      const once = () => new Promise((ok, no) => {
        hw = new Worker(new URL('worker.js', import.meta.url), { type: 'module' }); u.stop = () => no(new Error('stopped'));
        hw.onmessage = ({ data: m }) => { if (m.t === 'prog') Object.assign(u, { stage: m.stage, progress: m.progress }); else if (m.t === 'mark') mark = m.mark; else if (m.t === 'ok') ok(m.r); else no(new Error(m.error)); };
        hw.onerror = () => no(new Error('고음질 분리 중 오류가 났습니다. 화면을 새로 고쳐 주세요.'));
        hw.postMessage({ t: 'hq', job: 0, song: s, mark });
      });
      // 그래픽 메모리가 모자라면 장치가 멈추기도 한다. 새로 띄워 저장해 둔 곳부터 잇는다. 한 번도 나아가지 못하면 그만둔다.
      for (let left = 2, last = 0; !t;) try { t = await once(); } catch (e) {
        hw?.terminate(); hw = null; if ((last || left < 2) && /그래픽 장치로는/.test(e.message)) throw new Error('그래픽 장치가 멈춰 브라우저가 가속을 껐습니다. 브라우저를 완전히 껐다 켠 뒤 다시 눌러 주세요.');
        if (!/이 기기에서 처리하지|오류가 났습니다/.test(e.message)) throw e;
        if ((mark?.at || 0) > last) { last = mark.at; left = 2; } else if (!left--) throw new Error('그래픽 메모리가 부족해 고음질 분리를 마치지 못했습니다. 다른 탭이나 게임, 영상 프로그램을 닫고 다시 눌러 주세요.');
        u.stage = '그래픽 장치가 멈춰 이어서 다시 하는 중'; await new Promise((f) => setTimeout(f, 3000)); if (!up.has(id)) throw new Error('stopped');
      }
      if (live.has(id)) live.set(id, t);
      up.delete(id); setTimeout(() => { wipe('seg', `${id}/${old}`); wipe('score', `${id}/${old}`); }, 10000);   // 듣던 소리가 새 소리로 바뀔 시간을 둔다
    } catch (e) { wipe('seg', `${id}/hq`).catch(() => {}); if (e.message === 'stopped') up.delete(id); else up.set(id, { upgrading: false, upgrade_error: e.message }); }
    finally { hw?.terminate(); hw = null; l?.release(); }
  });
}
export const save = ({ upgrading, upgrade_error, stage, progress, stop, ...s }) => put('songs', s.id, structuredClone({ ...s, upgrading: false, stage: '', progress: 1 }));
export const warm = (always) => job({ t: 'warm', always }).catch(() => {});
async function render(s, e) {
  const a = Math.floor(e.a * SR), b = e.b ? Math.min(s.n, Math.floor(e.b * SR)) : s.n, n = b - a, o = [new Float32Array(n), new Float32Array(n)];
  for (const k of STEMS) { const g = e.gains[k]; if (!g || (!g[0] && !g[1])) continue;
    for (const i of s.present[k]) { if ((i + 1) * SEG <= a || i * SEG >= b) continue; const d = await segment(s, k, i); for (let c = 0; c < 2; c++) for (let q = Math.max(0, a - i * SEG); q < d[c].length && i * SEG + q < b; q++) o[c][i * SEG + q - a] += d[c][q] * g[c]; } }
  let m = 0.98; for (const c of o) for (const v of c) m = Math.max(m, Math.abs(v));
  const f = 0.98 / m, x = new DataView(new ArrayBuffer(44 + n * 4)), str = (p, t) => [...t].forEach((c, i) => x.setUint8(p + i, c.charCodeAt(0)));
  str(0, 'RIFF'); x.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt '); x.setUint32(16, 16, true); x.setUint16(20, 1, true); x.setUint16(22, 2, true); x.setUint32(24, SR, true); x.setUint32(28, SR * 4, true); x.setUint16(32, 4, true); x.setUint16(34, 16, true); str(36, 'data'); x.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) { x.setInt16(44 + i * 4, o[0][i] * f * 32767, true); x.setInt16(46 + i * 4, o[1][i] * f * 32767, true); }
  return new Blob([x], { type: 'audio/wav' });
}
export async function segment(s, stem, i) {
  const b = await get('seg', `${s.id}/${s.rev}/${stem}_${i}`); if (!b) throw new Error('없는 조각');
  const v = new Int16Array(b), h = v.length / 2; return [0, 1].map((c) => { const f = new Float32Array(h); for (let k = 0; k < h; k++) f[k] = v[c * h + k] / 32767; return f; });
}
const raw = (blob, name) => ({ blob: async () => blob, headers: new Headers({ 'content-disposition': "attachment; filename*=utf-8''" + encodeURIComponent(name) }) });
export async function api(path, opt = {}) {
  const [, , id, what, x] = path.split('/'), M = opt.method || 'GET';
  if (!id) return [...live.values(), ...(await all('songs')).filter((s) => !live.has(s.id))].sort((a, b) => b.created - a.created).map((s) => ({ ...s, ...up.get(s.id), stop: undefined }));
  if (what === 'practice') { if (M === 'PUT') { if (live.has(id) || await get('songs', id)) await put('practice', id, structuredClone(opt.json)); return {}; } return await get('practice', id) || {}; }
  if (M === 'DELETE') { if (live.get(id)?.status === 'working') worker().postMessage({ t: 'stop', id }); up.get(id)?.stop?.(); up.delete(id); live.delete(id); await removeSong(id); return {}; }
  const s = await find(id);
  if (what === 'score') return { notes: await job({ t: 'score', song: { ...s }, stem: x }) };
  if (what === 'midi') return raw(new Blob([midiFile((await job({ t: 'score', song: { ...s }, stem: x })), x, s.bpm)], { type: 'audio/midi' }), `${s.title}-${x}.mid`);
  if (what === 'export') return raw(await render(s, opt.json), `${s.title} (${opt.json.name}).wav`);
  if (what === 'upgrade') { if (up.get(id)?.upgrade_error) up.delete(id); upgrade(id); }
  return { ...s, ...up.get(id), stop: undefined };
}
