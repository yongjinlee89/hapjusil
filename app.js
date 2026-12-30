import { Player, STEMS } from './engine.js';
import { TUNINGS, toTex, moveString, tickTime, timeTick, beatAt, chordName, chordShape, keyInfo } from './tab.js';
import { regrid, toGrid } from './rhythm.js';
import { PC } from './mode.js';
import { Tuner, Metronome, TUNER, noteName, freq, pluck } from './tools.js';

const LABEL = { vocals: '보컬', drums: '드럼', bass: '베이스', guitar: '기타', piano: '피아노', other: '그 외' };
const view = document.getElementById('view'), dlg = document.getElementById('dlg'), toastEl = document.getElementById('toast');
const player = new Player();
const local = PC ? null : await import('./local.js');   // PC 서버가 없으면 브라우저가 직접 처리한다
if (local) player.source = local.segment;
let leave = [];                              // 화면을 떠날 때 정리할 것들

// ---------- 작은 도우미 ----------
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k in e && k !== 'style' && k !== 'list') e[k] = v;
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const press = (b, on) => b.setAttribute('aria-pressed', on);
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const COLOR = Object.fromEntries(STEMS.map((s) => [s, css('--' + s)]));
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const pretty = (s) => s.replace('#', '♯').replace(/^([A-G])b/, '$1♭');
let toastId;
function toast(m) { toastEl.textContent = m; toastEl.classList.add('on'); clearTimeout(toastId); toastId = setTimeout(() => toastEl.classList.remove('on'), 4000); }
async function api(path, opt = {}) {
  if (local) return local.api(path, opt);
  if (opt.json !== undefined) opt = { ...opt, body: JSON.stringify(opt.json), headers: { 'Content-Type': 'application/json' } };
  let r;
  try { r = await fetch('/api' + path, opt); } catch { throw new Error('PC 서버에 연결할 수 없습니다. 서버가 켜져 있는지 확인해 주세요.'); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(typeof j.detail === 'string' ? j.detail : '요청을 처리하지 못했습니다.'); }
  return opt.raw ? r : r.json();
}
const tryDo = (f) => async (...a) => { try { await f(...a); } catch (e) { toast(e.message); } };
function every(ms, f) { const id = setInterval(f, ms); leave.push(() => clearInterval(id)); }
function frames(f) { let on = true; const go = () => { if (on) { f(); requestAnimationFrame(go); } }; go(); leave.push(() => { on = false; }); }
function listen(t, e, f, o) { t.addEventListener(e, f, o); leave.push(() => t.removeEventListener(e, f, o)); }
function canvas(c) {
  const r = c.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), w = Math.round(r.width * d), hh = Math.round(r.height * d);
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
  return [c.getContext('2d'), w, hh, d];
}
const store = { get: (k, d) => { try { return JSON.parse(localStorage[k]) ?? d; } catch { return d; } }, set: (k, v) => { localStorage[k] = JSON.stringify(v); } };
const ICON = {
  play: 'M7 4v16l13-8z', pause: 'M6 4h4v16H6zM14 4h4v16h-4z', prev: 'M6 5h3v14H6zM20 5v14L10 12z', next: 'M15 5h3v14h-3zM4 5v14l10-7z',
  loop: 'M7 7h9v3l5-4-5-4v3H5v7h2zm10 10H8v-3l-5 4 5 4v-3h11v-7h-2z',
};
function icon(n) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', ICON[n]); s.append(p); return s; }

// ---------- 첫 화면 ----------
function home() {
  const url = h('input', { type: 'url', placeholder: '유튜브 링크 붙여넣기', 'aria-label': '유튜브 링크', autocomplete: 'off' });
  const fast = h('input', { type: 'checkbox', checked: store.get('fast', false), onchange: () => store.set('fast', fast.checked) });
  const q = () => (fast.checked ? 'fast' : 'hq');
  const go = h('button', { class: 'main', type: 'submit' }, local ? '열기' : '악기 분리');
  const form = h('form', { class: 'add', onsubmit: tryDo(async (e) => {
    e.preventDefault();
    if (!url.value.trim()) return url.focus();
    if (local) { const { videoId } = await import('./yt.js'), v = videoId(url.value); if (!v) throw new Error('유튜브 영상 주소가 아닙니다. youtube.com 또는 youtu.be 링크를 넣어 주세요.'); location.hash = '#/yt/' + v; return; }
    go.disabled = true;
    try { const s = await api('/songs', { method: 'POST', json: { url: url.value, quality: q() } }); location.hash = '#/song/' + s.id; } finally { go.disabled = false; }
  }) }, url, go);
  const file = h('input', { type: 'file', accept: 'audio/*,video/*', hidden: true, onchange: tryDo(async () => {
    const f = file.files[0]; if (!f) return;
    if (local) { toast('파일을 여는 중입니다.'); location.hash = '#/song/' + (await local.addSound(f, f.name.replace(/\.[^.]+$/, ''))).id; return; }
    const b = new FormData(); b.append('file', f); toast('파일을 올리는 중입니다.');
    const s = await api('/upload?quality=' + q(), { method: 'POST', body: b }); location.hash = '#/song/' + s.id;
  }) });
  const list = h('ul', { class: 'songs' }), empty = h('p', { class: 'dim', hidden: true }, '아직 곡이 없습니다. 연습할 곡을 넣어 보세요.');
  view.replaceChildren(h('div', { class: 'home' },
    h('h1', {}, '연습할 곡을 악기별로 나눠 드립니다'), form,
    local ? h('div', { class: 'row opts' }, h('button', { type: 'button', onclick: () => file.click() }, '음악 파일로 악기 분리'), h('span', { class: 'small dim grow' }, '파일은 서버로 보내지 않고 이 기기에서 처리합니다.'), file)
      : h('div', { class: 'row opts' }, h('label', { class: 'check small' }, fast, '빠른 분리만 (음질보다 속도)'), h('button', { class: 'plain small', type: 'button', onclick: () => file.click() }, '내 파일 올리기'), file),
    h('h2', {}, '내 곡'), empty, list));
  let last = '';
  const draw = async () => {
    let ss; try { ss = await api('/songs'); } catch (e) { if (last !== e.message) toast(e.message); last = e.message; return; }
    const sig = JSON.stringify(ss); if (sig === last) return; last = sig;
    empty.hidden = ss.length > 0;
    list.replaceChildren(...ss.map((s) => h('li', {},
      h('a', { href: '#/song/' + s.id }, h('strong', {}, s.title),
        s.status === 'error' ? h('span', { class: 'small err' }, s.error)
          : s.status === 'working' ? [h('span', { class: 'small dim' }, s.stage), h('div', { class: 'bar' }, h('i', { style: `width:${s.progress * 100}%` }))]
            : h('span', { class: 'small dim num' }, [mmss(s.duration), keyInfo(s.key).label, Math.round(s.bpm) + ' BPM', s.upgrading ? '고음질 처리 중' : null].filter(Boolean).join(' · '))),
      h('button', { class: 'plain small dim', onclick: () => ask(`"${s.title}"을(를) 삭제할까요?`, '분리한 소리와 저장한 구간이 모두 지워집니다.', '삭제', tryDo(async () => { await api('/songs/' + s.id, { method: 'DELETE' }); draw(); })) }, '삭제'))));
  };
  draw(); every(1500, draw);
  const wid = setTimeout(() => local?.warm(false), 2500); leave.push(() => clearTimeout(wid));   // 저장한 곡을 바로 여는 데 방해되지 않게 잠깐 기다린다
}
function ask(title, body, yes, f) {
  dlg.replaceChildren(h('h2', {}, title), h('p', { class: 'dim', style: 'margin:8px 0 18px' }, body),
    h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: () => dlg.close() }, '취소'), h('button', { class: 'main', onclick: () => { dlg.close(); f(); } }, yes)));
  dlg.showModal();
}
document.getElementById('connect').hidden = !!local;
document.getElementById('connect').onclick = tryDo(async () => {
  const c = await api('/connect');
  dlg.replaceChildren(h('h2', {}, '휴대폰으로 열기'), h('img', { src: c.qr, alt: '접속 QR 코드' }),
    h('p', { class: 'small' }, '같은 와이파이에서 카메라로 찍으세요. 처음에는 "연결이 비공개가 아님" 경고가 나옵니다. 이 PC가 직접 만든 인증서라서 그렇고, 고급 또는 세부사항에서 계속을 누르면 됩니다.'),
    h('p', { class: 'small dim', style: 'margin:8px 0' }, '열리지 않으면 PC의 Windows 방화벽에서 Python의 개인 네트워크 접근을 허용해 주세요. QR에는 접속 키가 들어 있으니 함께 쓸 사람에게만 보여 주세요.'),
    h('p', { class: 'small dim' }, '분리 장치: ' + c.device), h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: () => dlg.close() }, '닫기')));
  dlg.showModal();
});

// ---------- 곡 화면 ----------
// 예전 방식으로 저장된 곡은 열 때 마디를 새로 잡는다.
async function straighten(s) {
  if (s.status !== 'ready' || s.grid) return s;
  const d = s.present.drums.length ? await api(`/songs/${s.id}/score/drums`).then((r) => r.notes, () => []) : [];
  regrid(s, d); await local?.save(s).catch(() => {}); return s;
}
async function songPage(id) {
  const token = {}; songPage.cur = token; leave.push(() => { songPage.cur = null; });
  const s = await api('/songs/' + id);
  if (songPage.cur !== token) return;
  if (s.status !== 'ready') return waiting(s);
  await straighten(s); const saved = await api(`/songs/${id}/practice`); if (songPage.cur === token) studio(s, saved);
}
function waiting(s) {
  const st = h('p', { class: 'dim' }), bar = h('i');
  const t = h('h1', { class: 'title' }, s.title);
  view.replaceChildren(h('div', { class: 'home' }, h('div', { style: 'margin:15vh 0 10px' }, t), st, h('div', { class: 'bar' }, bar)));
  const show = (x) => { t.textContent = x.title; st.textContent = x.status === 'error' ? x.error : x.stage; st.className = x.status === 'error' ? 'err' : 'dim'; bar.style.width = x.progress * 100 + '%'; };
  show(s);
  if (s.status === 'error') { view.firstChild.append(h('p', { style: 'margin-top:18px' }, h('a', { class: 'err', href: '#/' }, '처음으로 돌아가기'))); return; }
  every(700, async () => { try { const x = await api(`/songs/${s.id}/state`); show(x); if (x.status !== 'working') route(); } catch { /* 다음 주기에 재시도 */ } });
}

function studio(s, saved) {
  const P = { vol: {}, pan: {}, mute: {}, solo: {}, loops: [], speed: 1, semi: 0, mine: 'guitar', tuning: {}, capo: 0, memo: '', ...saved };
  let dirty; const keep = () => { clearTimeout(dirty); dirty = setTimeout(flush, 800); };
  const flush = () => { clearTimeout(dirty); dirty = null; api(`/songs/${s.id}/practice`, { method: 'PUT', json: P }).catch(() => {}); };
  leave.push(() => { if (dirty) flush(); player.close(); });
  player.open(s);
  const wave = {};
  const readPeaks = () => { for (const k of STEMS) wave[k] = Uint8Array.from(atob(s.peaks[k]), (c) => c.charCodeAt(0)); };
  readPeaks();
  const redraw = [];                         // 음량·분리 결과가 바뀌면 다시 그릴 것

  // --- 믹서 ---
  const strips = {};
  const applyMix = () => {
    const solo = STEMS.some((k) => P.solo[k]);
    player.setGains(gains());
    for (const k of STEMS) {
      const on = solo ? P.solo[k] : !P.mute[k];
      strips[k].el.classList.toggle('off', !on); press(strips[k].m, !!P.mute[k]); press(strips[k].s, !!P.solo[k]);
      strips[k].v.value = P.vol[k] ?? 100; strips[k].p.value = P.pan[k] ?? 0;
    }
    redraw.forEach((f) => f()); keep();
  };
  const gains = () => {
    const solo = STEMS.some((k) => P.solo[k]);
    return STEMS.map((k) => {
      if (solo ? !P.solo[k] : P.mute[k]) return [0, 0];
      const g = ((P.vol[k] ?? 100) / 100) ** 2, p = (P.pan[k] ?? 0) / 100;
      return [g * Math.min(1, 1 - p), g * Math.min(1, 1 + p)];
    });
  };
  const mixer = h('div');
  for (const k of STEMS) {
    const c = h('canvas');
    const v = h('input', { type: 'range', min: 0, max: 140, value: 100, 'aria-label': LABEL[k] + ' 음량', oninput: () => { P.vol[k] = +v.value; applyMix(); }, ondblclick: () => { P.vol[k] = 100; applyMix(); } });
    const p = h('input', { type: 'range', min: -100, max: 100, value: 0, 'aria-label': LABEL[k] + ' 좌우', title: '좌우 위치 (두 번 누르면 가운데)', oninput: () => { P.pan[k] = Math.abs(p.value) < 8 ? 0 : +p.value; applyMix(); }, ondblclick: () => { P.pan[k] = 0; applyMix(); } });
    const m = h('button', { title: '음소거', 'aria-label': LABEL[k] + ' 음소거', onclick: () => { P.mute[k] = !P.mute[k]; applyMix(); } }, 'M');
    const so = h('button', { class: 'solo', title: '이 악기만 듣기', 'aria-label': LABEL[k] + '만 듣기', onclick: () => { P.solo[k] = !P.solo[k]; applyMix(); } }, 'S');
    const el = h('div', { class: 'ch', style: `--c:var(--${k})` }, h('b', {}, LABEL[k]), m, so, h('div', { class: 'mid' }, c, v), h('div', { class: 'pan' }, p));
    strips[k] = { el, v, p, m, s: so, c, lvl: 0 };
    redraw.push(() => {
      el.classList.toggle('empty', !s.present[k].length); el.title = s.present[k].length ? '' : '이 곡에는 거의 들리지 않는 악기입니다';
      const [g, W, H] = canvas(c), a = wave[k], n = Math.floor(W / 3);
      g.clearRect(0, 0, W, H); g.fillStyle = COLOR[k]; g.globalAlpha = 0.28;
      for (let i = 0; i < n; i++) {
        let mx = 0; for (let j = Math.floor(i * a.length / n); j < (i + 1) * a.length / n; j++) mx = Math.max(mx, a[j]);
        const y = Math.max(1, mx / 255 * H); g.fillRect(i * 3, (H - y) / 2, 2, y);
      }
    });
    mixer.append(el);
  }
  const mine = h('select', { 'aria-label': '내 악기', onchange: () => { P.mine = mine.value; keep(); } }, STEMS.map((k) => h('option', { value: k, selected: k === P.mine }, LABEL[k])));
  const preset = (f) => () => { P.mute = {}; P.solo = {}; f(); applyMix(); };
  const quick = h('div', { class: 'row quick' }, mine,
    h('button', { onclick: preset(() => { P.mute[P.mine] = true; }) }, '빼고 연주'), h('button', { onclick: preset(() => { P.solo[P.mine] = true; }) }, '이것만 듣기'),
    h('button', { onclick: preset(() => { P.vol = {}; P.pan = {}; }) }, '원곡대로'));
  const fmt = h('select', { 'aria-label': '파일 형식' }, !local && h('option', { value: 'mp3' }, 'MP3'), h('option', { value: 'wav' }, 'WAV'));
  const saveMix = h('button', { onclick: tryDo(async () => {
    saveMix.disabled = true; toast('현재 믹스를 파일로 만드는 중입니다.');
    try {
      const g = gains(), on = STEMS.filter((_, i) => g[i][0] || g[i][1]);
      const r = await api(`/songs/${s.id}/export`, { method: 'POST', raw: true, json: { gains: Object.fromEntries(STEMS.map((k, i) => [k, g[i]])), format: fmt.value, a: player.loop?.[0] ?? 0, b: player.loop?.[1] ?? null, name: on.length === 6 ? '전체' : on.map((k) => LABEL[k]).join('+') } });
      download(await r.blob(), decodeURIComponent((r.headers.get('content-disposition') || '').split("utf-8''")[1] || `mix.${fmt.value}`));
    } finally { saveMix.disabled = false; }
  }) }, '믹스 저장');
  const mixPanel = h('section', { class: 'panel', 'data-p': 'mix' }, quick, mixer, h('div', { class: 'row sub' }, saveMix, fmt, h('span', { class: 'small dim grow' }, '지금 들리는 음량 그대로, 반복 구간이 켜져 있으면 그 구간만 저장합니다.')));

  // --- 연습 ---
  const spV = h('span', { class: 'num' }), piV = h('span', { class: 'num' });
  const sp = h('input', { type: 'range', min: 25, max: 150, step: 1, 'aria-label': '속도', oninput: () => rate(+sp.value / 100, P.semi) });
  const pi = h('input', { type: 'range', min: -12, max: 12, step: 1, 'aria-label': '음정', oninput: () => rate(P.speed, +pi.value) });
  const showRate = () => { sp.value = Math.round(P.speed * 100); pi.value = P.semi; spV.textContent = Math.round(P.speed * 100) + '%'; piV.textContent = (P.semi > 0 ? '+' : '') + P.semi + ' 반음'; spDock.textContent = spV.textContent; piDock.textContent = (P.semi > 0 ? '+' : '') + P.semi; info(); };
  let semiId;
  function rate(v, semi) {
    const ch = semi !== P.semi; P.speed = v; P.semi = semi; player.setRate(v, semi); showRate(); keep();
    if (ch) { clearTimeout(semiId); semiId = setTimeout(() => { drawChords(); drawScore(); }, 350); }
  }
  const snap = h('input', { type: 'checkbox', checked: true });
  const toBeat = (t) => { if (!snap.checked) return t; const b = s.beats; let k = Math.round(beatAt(s, t)); return b[Math.min(k, b.length - 1)]; };
  let markA = null;
  const setLoop = (a, b) => { player.setLoop(a, b); };
  const bA = h('button', { onclick: () => { markA = toBeat(player.now()); if (player.loop && player.loop[1] > markA + 0.2) setLoop(markA, player.loop[1]); else toast('시작점을 찍었습니다. 끝날 곳에서 B를 누르세요.'); drawWave(); } }, 'A 시작');
  const bB = h('button', { onclick: () => { const a = player.loop?.[0] ?? markA ?? 0, b = toBeat(player.now()); if (b - a < 0.3) return toast('B는 A보다 뒤에 있어야 합니다.'); setLoop(a, b); player.seek(a); } }, 'B 끝');
  const barLoop = (n) => () => { const d = s.downs, k = beatAt(s, player.now()); let i = d.findLastIndex((x) => x <= k + 0.05); i = Math.max(0, i); const a = s.beats[d[i]], b = d[i + n] != null ? s.beats[d[i + n]] : s.duration; setLoop(a, b); player.seek(a); };
  const loopTxt = h('span', { class: 'num small dim' });
  const loops = h('div', { class: 'loops' });
  const drawLoops = () => loops.replaceChildren(...P.loops.map((l, i) => h('span', {},
    h('button', { class: 'small', onclick: () => { setLoop(l.a, l.b); if (l.speed) rate(l.speed, P.semi); player.seek(l.a); } }, l.name),
    h('button', { class: 'small dim', 'aria-label': l.name + ' 삭제', onclick: () => { P.loops.splice(i, 1); keep(); drawLoops(); } }, '×'))));
  const nameIn = h('input', { type: 'text', class: 'grow', placeholder: '구간 이름 (예: 솔로)', maxLength: 30, 'aria-label': '구간 이름' });
  const saveLoop = h('button', { onclick: () => { if (!player.loop) return toast('먼저 반복 구간을 정하세요.'); P.loops.push({ name: nameIn.value.trim() || `${mmss(player.loop[0])}~${mmss(player.loop[1])}`, a: player.loop[0], b: player.loop[1], speed: P.speed }); nameIn.value = ''; keep(); drawLoops(); } }, '저장');
  const trOn = h('input', { type: 'checkbox' }), trStep = h('input', { type: 'number', value: 5, min: 1, max: 25, style: 'width:64px', 'aria-label': '올릴 속도' }), trN = h('input', { type: 'number', value: 2, min: 1, max: 20, style: 'width:64px', 'aria-label': '반복 횟수' }), trMax = h('input', { type: 'number', value: 100, min: 30, max: 150, style: 'width:72px', 'aria-label': '목표 속도' });
  let laps = 0;
  listen(player, 'loop', () => { if (!trOn.checked) return; if (++laps >= +trN.value) { laps = 0; const v = Math.min(+trMax.value / 100, P.speed + trStep.value / 100); if (v > P.speed) { rate(v, P.semi); toast(`속도 ${Math.round(v * 100)}%`); } } });
  const clk = h('input', { type: 'checkbox', onchange: () => player.setClick(clk.checked, clkV.value / 100) }), clkV = h('input', { type: 'range', min: 0, max: 150, value: 70, style: 'width:120px', 'aria-label': '클릭 음량', oninput: () => player.setClick(clk.checked, clkV.value / 100) });
  const cnt = h('input', { type: 'checkbox', checked: store.get('count', false), onchange: () => store.set('count', cnt.checked) });
  player.setClick(false, 0.7);
  const memo = h('textarea', { rows: 3, placeholder: '연습 메모', 'aria-label': '연습 메모', style: 'width:100%;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:8px;padding:10px;font:inherit;resize:vertical', oninput: () => { P.memo = memo.value; keep(); } }); memo.value = P.memo;

  // 녹음: 반주를 들으며 내 연주를 녹음하고 겹쳐 듣는다.
  let rec, takes = []; const takeList = h('div');
  const recB = h('button', { onclick: tryDo(async () => {
    if (rec) { rec.stop(); player.pause(); return; }
    if (!navigator.mediaDevices) throw new Error('마이크는 localhost 또는 https 주소에서만 쓸 수 있습니다.');
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    const st = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    await player.wake(); player.recording = true;
    const chunks = [], r = new MediaRecorder(st), at = player.pos, speed = P.speed, semi = P.semi, loop = player.loop;
    if (loop) player.setLoop(0, 0);
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = () => {
      st.getTracks().forEach((t) => t.stop()); rec = null; player.recording = false; recB.textContent = '녹음 시작'; press(recB, false);
      if (loop) player.setLoop(...loop);
      const blob = new Blob(chunks, { type: r.mimeType }), url = URL.createObjectURL(blob);
      takes.push({ url, blob, at, speed, semi, n: takes.length + 1, lag: 0.02 + (player.ctx.outputLatency || 0.04) + (st.getAudioTracks()[0]?.getSettings?.().latency || 0) }); drawTakes();
    };
    rec = r; recB.textContent = '녹음 끝내기'; press(recB, true); r.start(); await player.play();
  }) }, '녹음 시작');
  leave.push(() => { rec?.stop(); takes.forEach((t) => { t.audio?.pause(); URL.revokeObjectURL(t.url); }); });
  const drawTakes = () => takeList.replaceChildren(...takes.map((t) => h('div', { class: 'row', style: 'margin-top:8px' }, h('span', { class: 'grow small' }, `${t.n}번째 녹음 (${mmss(t.at)}부터)`),
    h('button', { class: 'small', onclick: tryDo(async () => {
      if (t.audio) { t.audio.pause(); t.audio = null; player.pause(); return; }
      player.pause(); player.setLoop(0, 0); rate(t.speed, t.semi); player.seek(t.at); await player.wake();
      const a = t.audio = new Audio(t.url); a.currentTime = t.lag; a.onended = () => { t.audio = null; player.pause(); };
      await a.play(); await player.play();
    }) }, '반주와 듣기'), h('button', { class: 'small', onclick: () => download(t.blob, `${s.title} 녹음 ${t.n}.${t.blob.type.includes('mp4') ? 'm4a' : 'webm'}`) }, '저장'))));

  const pracPanel = h('section', { class: 'panel', 'data-p': 'prac' },
    h('div', { class: 'set' }, h('span', {}, '속도'), sp, spV, h('span', {}, '음정'), pi, piV),
    h('div', { class: 'row', style: 'margin-top:6px' }, [50, 70, 85, 100].map((v) => h('button', { class: 'small', onclick: () => rate(v / 100, P.semi) }, v + '%')), h('button', { class: 'small', onclick: () => rate(P.speed, 0) }, '원래 음정')),
    h('div', { class: 'sub' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, '구간 반복'), loopTxt),
      h('div', { class: 'row', style: 'margin-top:8px' }, bA, bB, [1, 2, 4, 8].map((n) => h('button', { class: 'small', onclick: barLoop(n) }, n + '마디'))),
      h('label', { class: 'check small' }, snap, '박자에 맞춰 찍기'), h('div', { class: 'row' }, nameIn, saveLoop), loops,
      h('div', { class: 'row small', style: 'margin-top:8px' }, h('label', { class: 'check' }, trOn, '점점 빠르게'), trN, '번마다', trStep, '%씩,', trMax, '%까지')),
    h('div', { class: 'sub row' }, h('label', { class: 'check' }, clk, '박자 클릭'), clkV, h('label', { class: 'check' }, cnt, '한 마디 세고 시작')),
    h('div', { class: 'sub' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, '내 연주 녹음'), recB), h('p', { class: 'small dim' }, '반주가 마이크에 섞이지 않게 이어폰을 쓰세요. 녹음은 이 화면을 닫으면 사라집니다.'), takeList),
    h('div', { class: 'sub' }, memo));

  // --- 전체 파형 ---
  const wv = h('canvas', { class: 'wave', role: 'slider', tabIndex: 0, 'aria-label': '재생 위치', 'aria-valuemin': 0, 'aria-valuemax': Math.round(s.duration) });
  let bg = null, drag = null;
  redraw.push(() => { bg = null; });
  function drawWave() {
    const [g, W, H, d] = canvas(wv);
    if (!bg || bg.width !== W || bg.height !== H) {
      bg = document.createElement('canvas'); bg.width = W; bg.height = H;
      const c = bg.getContext('2d'), gs = gains(), n = Math.floor(W / (3 * d)), top = Array(n).fill(0);
      const val = STEMS.map((k, si) => { const a = wave[k], gn = Math.max(...gs[si]); return Array.from({ length: n }, (_, i) => { let m = 0; for (let j = Math.floor(i * a.length / n); j < (i + 1) * a.length / n; j++) m = Math.max(m, a[j]); return m / 255 * gn; }); });
      let mx = 0.01; for (let i = 0; i < n; i++) mx = Math.max(mx, val.reduce((x, v) => x + v[i], 0));
      STEMS.forEach((k, si) => { c.fillStyle = COLOR[k]; for (let i = 0; i < n; i++) { const y = val[si][i] / mx * (H - 8 * d); c.fillRect(i * 3 * d, H - top[i] - y, 2 * d, y); top[i] += y; } });
    }
    g.clearRect(0, 0, W, H); g.drawImage(bg, 0, 0);
    const X = (t) => t / s.duration * W, lp = drag?.b != null ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)] : player.loop;
    if (lp) { g.fillStyle = '#1b1917b0'; g.fillRect(0, 0, X(lp[0]), H); g.fillRect(X(lp[1]), 0, W, H); g.fillStyle = css('--drums'); g.fillRect(X(lp[0]) - d, 0, 2 * d, H); g.fillRect(X(lp[1]) - d, 0, 2 * d, H); }
    else if (markA != null) { g.fillStyle = css('--drums'); g.fillRect(X(markA) - d, 0, 2 * d, H); }
    g.fillStyle = css('--text'); g.fillRect(X(player.now()) - d, 0, 2 * d, H);
  }
  const tAt = (e) => { const r = wv.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * s.duration; };
  wv.onpointerdown = (e) => { wv.setPointerCapture(e.pointerId); drag = { x: e.clientX, a: tAt(e), b: null }; };
  wv.onpointermove = (e) => { if (drag && Math.abs(e.clientX - drag.x) > 10) drag.b = tAt(e); };
  wv.onpointercancel = () => { drag = null; };
  wv.onpointerup = (e) => { if (!drag) return; if (drag.b != null) { const a = toBeat(Math.min(drag.a, drag.b)), b = toBeat(Math.max(drag.a, drag.b)); if (b - a > 0.3) { setLoop(a, b); player.seek(a); } } else player.seek(tAt(e)); drag = null; };
  wv.onkeydown = (e) => { const v = { ArrowLeft: -5, ArrowRight: 5 }[e.key]; if (v) { e.preventDefault(); e.stopPropagation(); player.seek(player.now() + v); } };

  // --- 악보 ---
  const S = { stem: P.scoreStem || (['bass', 'drums', 'piano', 'vocals'].includes(P.mine) ? P.mine : 'guitar'), view: P.scoreView || 'both', zoom: P.zoom || (innerWidth < 600 ? 0.8 : 1) };
  const paper = h('div', { class: 'paper' }), msg = h('div', { class: 'msg' }), sheet = h('div'), cur = h('div', { class: 'cur', hidden: true });
  paper.append(msg, sheet, cur);
  const cache = new Map(); let tab = null, map = [], follow = true, scoreJob = 0, texNow = '';
  const stemSel = h('select', { 'aria-label': '악보로 볼 악기', onchange: () => { S.stem = P.scoreStem = stemSel.value; keep(); scoreOpts(); drawScore(); } }, STEMS.map((k) => h('option', { value: k, selected: k === S.stem }, LABEL[k])));
  const viewSel = h('select', { 'aria-label': '악보 종류', onchange: () => { S.view = P.scoreView = viewSel.value; keep(); drawScore(); } }, [['both', '오선보+타브'], ['tab', '타브만'], ['score', '오선보만']].map(([v, t]) => h('option', { value: v, selected: v === S.view }, t)));
  const tunSel = h('select', { 'aria-label': '튜닝', onchange: () => { P.tuning[S.stem] = tunSel.value; keep(); drawScore(); } });
  const capoSel = h('select', { 'aria-label': '카포', onchange: () => { P.capo = +capoSel.value; keep(); drawScore(); drawChords(); } }, Array.from({ length: 10 }, (_, i) => h('option', { value: i, selected: i === P.capo }, i ? `카포 ${i}` : '카포 없음')));
  const tunList = () => ({ guitar: [...TUNINGS.guitar, ...TUNINGS.ukulele], bass: TUNINGS.bass, vocals: null, piano: null, drums: null, other: [['오선보', null], ...TUNINGS.guitar] })[S.stem];
  function scoreOpts() {
    const l = tunList();
    tunSel.hidden = !l; if (l) tunSel.replaceChildren(...l.map(([n], i) => h('option', { value: i, selected: i === +(P.tuning[S.stem] || 0) }, n)));
  }
  const easyB = h('button', { class: 'small', title: '16분음표 없이 8분음표 단위로 정리합니다', 'aria-pressed': !!P.easy, onclick: () => { P.easy = !P.easy; press(easyB, P.easy); keep(); drawScore(); } }, '쉬운 악보');
  const curTuning = () => { const l = tunList(); return l ? (l[+(P.tuning[S.stem] || 0)] || l[0])[1] : null; };
  const zoom = (d) => () => { S.zoom = P.zoom = Math.max(0.5, Math.min(1.8, +(S.zoom + d).toFixed(1))); keep(); if (tab) { tab.settings.display.scale = S.zoom; tab.updateSettings(); tab.render(); } };
  const folB = h('button', { class: 'small', 'aria-pressed': true, onclick: () => { follow = !follow; press(folB, follow); } }, '따라가기');
  const visible = (el) => el.offsetParent !== null;
  async function drawScore() {
    if (!visible(paper)) { texNow = ''; return; }
    const job = ++scoreJob, key = s.rev + S.stem;
    viewSel.hidden = capoSel.hidden = !curTuning();
    cur.hidden = true;
    if (!cache.has(key)) { sheet.style.visibility = 'hidden'; msg.hidden = false; msg.textContent = `${LABEL[S.stem]} 소리를 악보로 옮기는 중입니다. 처음 한 번만 걸립니다.`; }
    try {
      if (!cache.has(key)) cache.set(key, (await api(`/songs/${s.id}/score/${S.stem}`)).notes);
      if (job !== scoreJob) return;
      const notes = toGrid(cache.get(key), s, S.stem, !!P.easy);
      if (!notes.length) { sheet.style.visibility = 'hidden'; msg.hidden = false; msg.textContent = `이 곡에서 ${LABEL[S.stem]} 음을 찾지 못했습니다.`; return; }
      const tuning = curTuning();
      const r = toTex(s, notes, { stem: S.stem, view: S.view, tuning, capo: tuning ? P.capo : 0, semi: P.semi, strings: P.strings?.[strKey()], title: s.title, name: LABEL[S.stem] });
      frets = r.frets; moveBar.hidden = !tuning; if (!tuning || sel && !selNote()) sel = null; showSel();
      msg.hidden = true; sheet.style.visibility = ''; if (r.tex === texNow) return; texNow = r.tex;
      if (!tab) {
        tab = new alphaTab.AlphaTabApi(sheet, { core: { includeNoteBounds: true, fontDirectory: new URL('vendor/alphatab/font/', location.href).href, scriptFile: new URL('vendor/alphatab/alphaTab.min.js', location.href).href }, display: { scale: S.zoom, layoutMode: 'page' }, player: { playerMode: 'disabled' }, notation: { rhythmMode: 'showWithBars', elements: { scoreTitle: false, trackNames: false, scoreCopyright: false } } });
        tab.error.on((e) => { console.error(e); msg.hidden = false; msg.textContent = '악보를 그리지 못했습니다.'; });
        tab.postRenderFinished.on(() => { place.last = -1; showSel(); });
        tab.noteMouseDown.on((n) => pick(n.beat, n));
        tab.beatMouseDown.on((b) => { const i = map.beats.get(b.id); if (i != null) { player.seek(tickTime(s, map.index[i]) + 0.001); } pick(b); });
        leave.push(() => { tab.destroy(); });
      }
      tab.scoreLoaded.off?.(onLoad); map = { index: r.index, from: r.from, beats: new Map(), list: [] }; tab.scoreLoaded.on(onLoad);
      tab.tex(r.tex);
    } catch (e) { if (job === scoreJob) { msg.hidden = false; sheet.style.visibility = 'hidden'; msg.textContent = e.message; } }
  }
  // 음을 눌러 고르고 같은 음을 다른 줄로 옮긴다
  let frets = null, sel = null; const undo = [], marks = h('div');
  paper.append(marks);
  const strKey = () => `${S.stem}/${P.tuning[S.stem] || 0}`, selNote = () => frets?.find((L) => L.q === sel?.q)?.at.find((a) => a.p - P.semi === sel.p);
  const selTxt = h('span', { class: 'small num' }), scope = h('select', { class: 'small', 'aria-label': '옮길 범위', onchange: () => showSel() }, [['one', '이 음만'], ['bar', '이 마디 전체'], ['same', '곡 전체의 같은 자리']].map(([v, t]) => h('option', { value: v }, t)));
  function pick(b, n) {
    const i = map.beats.get(b.id), q = i == null ? -1 : map.from[i], L = frets?.find((x) => x.q === q); if (!L?.at.length) return;
    const a = n ? L.at.find((x) => x.s === curTuning().length - n.string) : L.at.length === 1 || sel?.q !== q ? L.at[0] : null;
    if (a) { sel = { q, p: a.p - P.semi }; showSel(); }
  }
  function showSel() {
    const a = sel && selNote(), n = curTuning()?.length; selTxt.textContent = a ? `${a.s + 1}번 줄 ${a.f || '개방'}${a.f ? '프렛' : ''}` : '음을 누르면 같은 음을 다른 줄로 옮길 수 있습니다';
    upB.disabled = !a || a.s >= n - 1; downB.disabled = !a || !a.s; scope.disabled = !a; undoB.disabled = !undo.length; resetB.hidden = !Object.keys(P.strings?.[strKey()] || {}).length;
    marks.replaceChildren(); if (!a || !tab?.boundsLookup) return;
    map.from.forEach((q, i) => { if (q !== sel.q || !map.list[i]) return; for (const bb of tab.boundsLookup.findBeats(map.list[i]) || []) for (const x of bb.notes || []) if (x.note.string === n - a.s) { const r = x.noteHeadBounds; marks.append(h('div', { class: 'pick', style: `left:${r.x - 4}px;top:${r.y - 4}px;width:${r.w + 8}px;height:${r.h + 8}px` })); } });
  }
  const setStr = (k, v) => { (P.strings ??= {})[k] = v; keep(); drawScore(); };
  const shift = (dir) => () => {
    const a = selNote(); if (!a) return; const k = strKey(), old = P.strings?.[k] || {}, bi = s.downs.findLastIndex((d) => d * 12 <= sel.q), lo = (s.downs[bi] ?? 0) * 12, hi = (s.downs[bi + 1] ?? 1e9) * 12, w = scope.value;
    const r = moveString(frets, curTuning(), P.capo, P.semi, old, dir, (q, x) => (w === 'one' ? q === sel.q && x.p === a.p : w === 'bar' ? q >= lo && q < hi : x.s === a.s && x.f === a.f));
    if (!r.moved) return toast(curTuning()[a.s + dir] == null ? '더 옮길 줄이 없습니다.' : '그 줄에서는 이 음을 낼 수 없거나, 함께 치는 음이 이미 있습니다.');
    undo.push([k, old]); setStr(k, r.strings); if (w !== 'one') toast(`${r.moved}개 음을 옮겼습니다.` + (r.stuck ? ` ${r.stuck}개는 옮길 수 없어 그대로 두었습니다.` : ''));
  };
  const upB = h('button', { class: 'small', title: '굵은 줄로 옮깁니다. 프렛 번호가 올라갑니다.', onclick: shift(1) }, '윗줄로 (프렛 ↑)'), downB = h('button', { class: 'small', title: '가는 줄로 옮깁니다. 프렛 번호가 내려갑니다.', onclick: shift(-1) }, '아랫줄로 (프렛 ↓)');
  const undoB = h('button', { class: 'small', onclick: () => { const u = undo.pop(); if (u) setStr(...u); } }, '되돌리기'), resetB = h('button', { class: 'small', hidden: true, onclick: () => { undo.push([strKey(), P.strings[strKey()]]); setStr(strKey(), {}); } }, '모두 처음대로');
  const moveBar = h('div', { class: 'row move', hidden: true }, upB, downB, scope, undoB, resetB, selTxt);
  function onLoad(sc) { map.list = sc.tracks[0].staves[0].bars.flatMap((b) => b.voices[0].beats); map.list.forEach((b, i) => map.beats.set(b.id, i)); studio.map = map; }
  function place() {
    if (!tab || !map.list?.length || !visible(paper)) return;
    const q = timeTick(s, player.now()) + 0.01, ix = map.index; let lo = 0, hi = ix.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ix[m] <= q) lo = m; else hi = m - 1; }
    if (lo === place.last) return;
    const b = tab.boundsLookup?.findBeat(map.list[lo]); if (!b) return;
    place.last = lo;
    const v = b.visualBounds, bar = b.barBounds.masterBarBounds.visualBounds;
    Object.assign(cur.style, { left: v.x - 3 + 'px', top: bar.y + 'px', width: Math.max(12, v.w + 6) + 'px', height: bar.h + 'px' }); cur.hidden = false;
    if (follow && player.playing) { const y = bar.y - 40; if (bar.y < paper.scrollTop || bar.y + bar.h > paper.scrollTop + paper.clientHeight) paper.scrollTo({ top: y, behavior: 'smooth' }); }
  }
  const scorePanel = h('section', { class: 'panel', 'data-p': 'score' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, stemSel, viewSel, tunSel, capoSel, h('button', { onclick: zoom(-0.1), 'aria-label': '악보 작게' }, '−'), h('button', { onclick: zoom(0.1), 'aria-label': '악보 크게' }, '+'), easyB, folB), moveBar, paper,
    h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'small', onclick: () => tab ? tab.print() : 0 }, '인쇄 / PDF'),
      h('button', { class: 'small', onclick: tryDo(async () => { const r = await api(`/songs/${s.id}/midi/${S.stem}`, { raw: true }); download(await r.blob(), `${s.title}-${LABEL[S.stem]}.mid`); }) }, 'MIDI'),
      h('button', { class: 'small', onclick: () => { if (!tab?.score) return; download(new Blob([new alphaTab.exporter.Gp7Exporter().export(tab.score, tab.settings)]), `${s.title}-${LABEL[S.stem]}.gp`); } }, 'Guitar Pro'),
      h('span', { class: 'small dim grow' }, 'AI가 소리를 듣고 옮긴 악보라 틀린 음이 있을 수 있습니다. 음표를 누르면 그 위치로 이동합니다.')));

  // --- 코드 ---
  const nowC = h('div', { class: 'big' }), nowS = h('div'), nxC = h('div', { class: 'big' }), nxS = h('div'), grid = h('div', { class: 'grid' }); let cells = [], cAt = -1, bAt = -1;
  function shapeSvg(c) {
    if (!c || c.root == null) return '';
    const f = chordShape((((c.root + P.semi - P.capo) % 12) + 12) % 12, c.q); if (!f) return '';
    const fr = f.filter((x) => x > 0), mx = Math.max(...fr), base = mx > 4 ? Math.min(...fr) : 1;
    let o = `<svg viewBox="0 0 92 112" role="img" aria-label="기타 코드 폼" fill="currentColor" stroke="currentColor">`;
    for (let i = 0; i < 6; i++) o += `<path d="M${18 + i * 12} 20V100" stroke-width="1"/>`;
    for (let i = 0; i < 5; i++) o += `<path d="M18 ${20 + i * 20}H78" stroke-width="${!i && base === 1 ? 4 : 1}"/>`;
    f.forEach((x, i) => { const X = 18 + i * 12; o += x > 0 ? `<circle cx="${X}" cy="${10 + (x - base + 1) * 20}" r="5" stroke="none"/>` : `<text x="${X}" y="13" font-size="11" text-anchor="middle" stroke="none">${x ? '×' : '○'}</text>`; });
    if (base > 1) o += `<text x="2" y="34" font-size="12" stroke="none">${base}</text>`;
    return o + '</svg>';
  }
  function drawChords() {
    const flat = keyInfo(s.key, P.semi).flat; cAt = bAt = -1;
    cells = s.downs.map((d, i) => {
      const e = s.downs[i + 1] ?? s.beats.length; const cs = s.chords.filter((c, j) => c.b < e && (s.chords[j + 1]?.b ?? 1e9) > d);
      return h('button', { onclick: () => player.seek(s.beats[d] + 0.001) }, cs.slice(0, 4).map((c) => h('span', {}, c.b < d ? (cs.length > 1 ? '·' : '𝄎') : pretty(chordName(c, P.semi, flat)))));
    });
    // 이전 마디와 같은 코드는 반복 기호 대신 이름을 흐리게 보여 읽기 쉽게
    cells.forEach((el, i) => { const sp0 = el.firstChild; if (sp0 && (sp0.textContent === '𝄎' || sp0.textContent === '·')) { const c = s.chords.findLast((x) => x.b <= s.downs[i]); sp0.textContent = c ? pretty(chordName(c, P.semi, flat)) : ''; sp0.className = 'dim'; } });
    grid.replaceChildren(...cells);
  }
  function placeChord() {
    if (!visible(grid)) return;
    const k = beatAt(s, player.now()) + 0.02, i = s.chords.findLastIndex((c) => c.b <= k), flat = keyInfo(s.key, P.semi).flat;
    if (i !== cAt) { cAt = i; const c = s.chords[i], n = s.chords[i + 1]; nowC.textContent = c ? pretty(chordName(c, P.semi, flat)) : ''; nowS.innerHTML = shapeSvg(c); nxC.textContent = n ? pretty(chordName(n, P.semi, flat)) : ''; nxS.innerHTML = shapeSvg(n); }
    const b = s.downs.findLastIndex((d) => d <= k);
    if (b !== bAt) { const first = bAt < 0; cells.forEach((x) => x.classList.remove('at')); bAt = b; const c = cells[b]; if (c) { c.classList.add('at'); if ((player.playing || first) && (c.offsetTop < grid.scrollTop || c.offsetTop + 50 > grid.scrollTop + grid.clientHeight)) grid.scrollTo({ top: c.offsetTop - 60, behavior: 'smooth' }); } }
  }
  const chordPanel = h('section', { class: 'panel', 'data-p': 'chord' }, h('div', { class: 'now' }, nowC, nowS, h('div', { class: 'row next' }, nxC, nxS)), h('p', { class: 'small dim' }, '코드 이름은 실제 들리는 음 기준이고, 폼 그림은 악보에서 고른 카포를 반영합니다.'), grid);

  // --- 전체 배치 ---
  const infoEl = h('span', { class: 'dim num' }), hq = h('span', { class: 'small dim' });
  function info() { infoEl.textContent = [keyInfo(s.key, P.semi).label, Math.round(s.bpm * P.speed) + ' BPM', s.meter + '박자'].join(' · '); }
  const order = [['mix', '믹서'], ['score', '악보'], ['chord', '코드'], ['prac', '연습']];
  const panels = { mix: mixPanel, score: scorePanel, chord: chordPanel, prac: pracPanel };
  const tabsM = h('div', { class: 'tabs mobile' }), tabsD = h('div', { class: 'tabs desktop', style: 'margin-bottom:14px' });
  const showTab = (k) => { for (const [n, p] of Object.entries(panels)) p.classList.toggle('show', n === k); [...tabsM.children].forEach((b, i) => press(b, order[i][0] === k)); if (k === 'score' || k === 'chord') side(k); after(); };
  const side = (k) => { scorePanel.classList.toggle('away', k !== 'score'); chordPanel.classList.toggle('away', k !== 'chord'); [...tabsD.children].forEach((b, i) => press(b, ['score', 'chord'][i] === k)); after(); };
  let aid; const after = () => { cancelAnimationFrame(aid); aid = requestAnimationFrame(() => { redraw.forEach((f) => f()); drawScore(); place.last = -1; cAt = bAt = -1; }); };
  tabsM.append(...order.map(([k, t]) => h('button', { onclick: () => showTab(k) }, t)));
  tabsD.append(h('button', { onclick: () => side('score') }, '악보'), h('button', { onclick: () => side('chord') }, '코드'));
  const go = h('button', { class: 'main go', 'aria-label': '재생' }, icon('play')), tm = h('span', { class: 'time num' }), loopB = h('button', { 'aria-label': '구간 반복 끄기/켜기', title: '구간 반복 (L)' }, icon('loop')), spDock = h('button', { class: 'num small', title: '속도 원래대로/느리게', onclick: () => rate(P.speed === 1 ? (P.slow || 0.75) : (P.slow = P.speed, 1), P.semi) });
  const piDock = h('button', { class: 'num small', title: '원래 음정으로', 'aria-label': '원래 음정으로', onclick: () => rate(P.speed, 0) });
  const semi = (d) => () => rate(P.speed, Math.max(-12, Math.min(12, P.semi + d))), tempo = (d) => () => rate(Math.max(0.25, Math.min(1.5, +(P.speed + d).toFixed(2))), P.semi);
  let lastLoop = null;
  const toggle = tryDo(async () => { if (rec) { rec.stop(); player.pause(); } else if (player.playing) player.pause(); else await player.play(cnt.checked ? s.meter : 0); });
  const togLoop = () => { if (player.loop) setLoop(0, 0); else if (lastLoop) setLoop(...lastLoop); else { barLoop(4)(); } };
  const bar = (d) => () => { const k = beatAt(s, player.now()), i = s.downs.findLastIndex((x) => x <= k + 0.05); const j = d < 0 && k - (s.downs[i] ?? 0) > 1 ? i : i + d; player.seek(j < 0 ? 0 : (s.beats[s.downs[Math.min(j, s.downs.length - 1)]] ?? 0) + 0.001); };
  go.onclick = toggle; loopB.onclick = togLoop;
  const dock = h('div', { class: 'dock' }, h('div', { class: 'in' }, tm, h('button', { 'aria-label': '이전 마디', onclick: bar(-1) }, icon('prev')), go, h('button', { 'aria-label': '다음 마디', onclick: bar(1) }, icon('next')), loopB),
    h('div', { class: 'in tune' }, h('span', { class: 'small dim' }, '음정'), h('button', { 'aria-label': '반음 내리기', title: '반음 내리기 ([)', onclick: semi(-1) }, '−'), piDock, h('button', { 'aria-label': '반음 올리기', title: '반음 올리기 (])', onclick: semi(1) }, '+'),
      h('span', { class: 'small dim' }, '속도'), h('button', { 'aria-label': '느리게', title: '5% 느리게 (↓)', onclick: tempo(-0.05) }, '−'), spDock, h('button', { 'aria-label': '빠르게', title: '5% 빠르게 (↑)', onclick: tempo(0.05) }, '+')));
  view.replaceChildren(h('div', { class: 'song' },
    h('div', { class: 'head' }, h('div', {}, h('h1', { class: 'title' }, s.title), infoEl), hq), wv, tabsM,
    h('div', { class: 'cols' }, h('div', {}, mixPanel, pracPanel), h('div', {}, tabsD, scorePanel, chordPanel))), dock);

  listen(player, 'state', () => { go.replaceChildren(icon(player.playing ? 'pause' : 'play')); go.setAttribute('aria-label', player.playing ? '일시정지' : '재생'); });
  listen(player, 'loopset', () => { if (player.loop) { lastLoop = player.loop; markA = null; } laps = 0; press(loopB, !!player.loop); loopTxt.textContent = player.loop ? `${mmss(player.loop[0])} ~ ${mmss(player.loop[1])}` : ''; });
  listen(player, 'problem', (e) => toast(e.detail));
  listen(window, 'keydown', (e) => {
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox' || dlg.open || e.ctrlKey || e.metaKey) return;
    const f = { ' ': toggle, l: togLoop, a: () => bA.click(), b: () => bB.click(), ArrowLeft: bar(-1), ArrowRight: bar(1), ArrowUp: tempo(0.05), ArrowDown: tempo(-0.05), '[': semi(-1), ']': semi(1) }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (f && !(e.target.type === 'range' && e.key.startsWith('Arrow'))) { e.preventDefault(); if (e.target.tagName === 'BUTTON') e.target.blur(); f(); }
  });
  let rz; listen(window, 'resize', () => { clearTimeout(rz); rz = setTimeout(() => redraw.forEach((f) => f()), 150); });
  const drawHq = (x) => { hq.className = 'small ' + (x.upgrade_error ? 'err' : 'dim'); hq.textContent = x.upgrade_error || (x.upgrading ? `${x.stage || '고음질 분리 대기 중'} ${Math.round((x.progress || 0) * 100)}%. 지금도 연주할 수 있습니다.` : s.rev === 'hq' ? '고음질 분리' : '빠른 분리'); hqB.hidden = !able || !!x.upgrading || s.rev === 'hq'; };
  let able = false; const hqB = h('button', { class: 'small', hidden: true, title: '더 정확한 모델로 다시 나눕니다. 끝나면 소리와 악보가 바뀝니다.', onclick: () => ask('고음질로 다시 분리할까요?', `처음 한 번은 모델 352MB를 받습니다. 그 뒤 분리에는 그래픽 성능에 따라 곡 길이의 절반에서 몇 배가 걸립니다. 하는 동안에도 연주할 수 있지만 이 탭은 열어 두세요.`, '시작', tryDo(async () => { const x = await api(`/songs/${s.id}/upgrade`, { method: 'POST' }); s.upgrading = true; s.upgrade_error = null; drawHq(x); watchHq(); })) }, '고음질로 다시 분리');
  hq.after(hqB); local?.canHq().then((v) => { able = v; drawHq(s); });
  drawHq(s);
  const watchHq = () => every(1500, async () => {
    if (!s.upgrading) return;
    try {
      const x = await api(`/songs/${s.id}/state`); drawHq(x); if (x.upgrading) return;
      s.upgrading = false; s.upgrade_error = x.upgrade_error;
      if (x.rev !== s.rev) { Object.assign(s, await straighten(await api('/songs/' + s.id))); player.swap(s); readPeaks(); redraw.forEach((f) => f()); toast('고음질 분리가 끝나 소리를 바꿨습니다.'); info(); drawChords(); drawScore(); }
      drawHq(s);
    } catch { /* 다음 주기에 재시도 */ }
  });
  if (s.upgrading) watchHq();
  if (navigator.mediaSession) { navigator.mediaSession.metadata = new MediaMetadata({ title: s.title, artist: s.artist || '' }); navigator.mediaSession.setActionHandler('play', toggle); navigator.mediaSession.setActionHandler('pause', toggle); }
  player.setRate(P.speed, P.semi); showRate(); applyMix(); drawLoops(); scoreOpts(); drawChords(); side('score'); showTab('mix');
  frames(() => {
    const t = player.now(); drawWave(); place(); placeChord();
    tm.textContent = player.count ? `${player.count}` : `${mmss(t)} / ${mmss(s.duration)}`; wv.setAttribute('aria-valuenow', Math.round(t));
  });
}
function download(blob, name) { const u = URL.createObjectURL(blob); h('a', { href: u, download: name }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000); }

// ---------- 튜너 ----------
function tunerPage() {
  const note = h('div', { class: 'note' }, '–'), hint = h('p', { class: 'dim num' }, '마이크를 켜고 한 줄씩 치세요.'), strings = h('div', { class: 'strings' });
  const sel = h('select', { 'aria-label': '악기와 튜닝', onchange: () => { store.set('tun', sel.value); draw(); } }, Object.keys(TUNER).map((k) => h('option', { value: k, selected: k === store.get('tun', '기타 표준') }, k)));
  const a4 = h('input', { type: 'number', min: 415, max: 466, value: localStorage.a4 || 440, style: 'width:84px', 'aria-label': '기준음 A4', onchange: () => { localStorage.a4 = Math.max(415, Math.min(466, +a4.value || 440)); a4.value = localStorage.a4; } });
  const m = h('div', { class: 'meter' });
  let ticks = ''; for (let i = -50; i <= 50; i += 10) { const a = i / 50 * 60 * Math.PI / 180, r = i % 50 ? 128 : 120; ticks += `<path d="M${160 + Math.sin(a) * r} ${160 - Math.cos(a) * r}L${160 + Math.sin(a) * 140} ${160 - Math.cos(a) * 140}" stroke="${i ? '#b3a899' : '#9fe0b0'}" stroke-width="${i ? 2 : 5}"/>`; }
  m.innerHTML = `<svg viewBox="20 10 280 160" aria-hidden="true">${ticks}<path id="nd" d="M160 160V36" stroke="#ff7a4d" stroke-width="4" stroke-linecap="round" style="transform-origin:160px 160px;transition:transform .1s"/><circle cx="160" cy="160" r="8" fill="#ff7a4d"/></svg>`;
  const nd = m.querySelector('#nd'); let btns = [];
  const draw = () => { btns = TUNER[sel.value].map((x) => [x, h('button', { title: '기준음 듣기', onclick: () => pluck(x) }, noteName(x))]); strings.replaceChildren(...btns.map((b) => b[1])); };
  const t = new Tuner((r) => {
    if (!r) { note.textContent = '–'; note.className = 'note'; nd.style.transform = 'rotate(0deg)'; btns.forEach(([, b]) => press(b, false)); return; }
    const l = TUNER[sel.value], near = l.length ? l.reduce((a, b) => (Math.abs(b - r.midi) < Math.abs(a - r.midi) ? b : a)) : Math.round(r.midi), c = (r.midi - near) * 100, ok = Math.abs(c) <= 4;
    note.textContent = noteName(near); note.className = 'note' + (ok ? ' good' : ''); nd.style.transform = `rotate(${Math.max(-60, Math.min(60, c / 50 * 60))}deg)`;
    hint.textContent = `${r.f.toFixed(1)}Hz (목표 ${freq(near).toFixed(1)}) · ` + (ok ? '맞았습니다' : c < 0 ? `${Math.round(-c)}센트 낮음, 조이세요` : `${Math.round(c)}센트 높음, 푸세요`);
    btns.forEach(([x, b]) => press(b, x === near));
  });
  const on = h('button', { class: 'main', onclick: tryDo(async () => {
    if (t.ctx) { t.stop(); on.textContent = '마이크 켜기'; return; }
    try { await t.start(); } catch (e) { throw new Error(e.name === 'NotAllowedError' ? '마이크 사용을 허용해 주세요.' : e.name === 'NotFoundError' ? '연결된 마이크가 없습니다.' : e.message); }
    if (!on.isConnected) return t.stop();
    on.textContent = '마이크 끄기';
  }) }, '마이크 켜기');
  leave.push(() => t.stop());
  view.replaceChildren(h('div', { class: 'tool' }, h('div', { class: 'row center' }, sel, h('label', { class: 'check' }, 'A4 =', a4, 'Hz')), m, note, hint, strings, h('div', {}, on))); draw();
}

// ---------- 메트로놈 ----------
function metroPage() {
  const bpm = h('div', { class: 'bpm num' }), dots = h('div', { class: 'dots' }), saved = store.get('metro', {});
  const mt = Object.assign(new Metronome((b) => [...dots.children].forEach((d, i) => d.classList.toggle('hit', i === b))), saved);
  const keep = () => store.set('metro', { bpm: mt.bpm, beats: mt.beats, sub: mt.sub, accents: mt.accents });
  const set = (v) => { mt.bpm = Math.max(30, Math.min(300, Math.round(v))); bpm.textContent = mt.bpm; sl.value = mt.bpm; keep(); };
  const sl = h('input', { type: 'range', min: 30, max: 300, 'aria-label': '빠르기', oninput: () => set(+sl.value) });
  const draw = () => dots.replaceChildren(...Array.from({ length: mt.beats }, (_, i) => h('button', { class: 'a' + (mt.accents[i] ?? 1), title: '누르면 강세가 바뀝니다', onclick: () => { mt.accents[i] = ((mt.accents[i] ?? 1) + 2) % 3; keep(); draw(); } }, i + 1)));
  let taps = [];
  const tap = () => { const n = performance.now(); if (taps.length && n - taps[taps.length - 1] > 2000) taps = []; taps.push(n); if (taps.length > 8) taps.shift(); if (taps.length > 2) set(60000 * (taps.length - 1) / (n - taps[0])); };
  const go = h('button', { class: 'main', style: 'min-width:140px;min-height:54px', onclick: () => { if (mt.on) mt.stop(); else mt.start(); go.textContent = mt.on ? '멈춤' : '시작'; } }, '시작');
  const beats = h('select', { 'aria-label': '박자', onchange: () => { mt.beats = +beats.value; keep(); draw(); } }, Array.from({ length: 12 }, (_, i) => h('option', { value: i + 1, selected: i + 1 === mt.beats }, `${i + 1}박`)));
  const sub = h('select', { 'aria-label': '세분', onchange: () => { mt.sub = +sub.value; keep(); } }, [[1, '4분음표'], [2, '8분음표'], [3, '셋잇단'], [4, '16분음표']].map(([v, t]) => h('option', { value: v, selected: v === mt.sub }, t)));
  leave.push(() => mt.stop());
  view.replaceChildren(h('div', { class: 'tool' }, bpm, h('div', { class: 'row' }, h('button', { onclick: () => set(mt.bpm - 1), 'aria-label': '1 느리게' }, '−'), h('div', { class: 'grow' }, sl), h('button', { onclick: () => set(mt.bpm + 1), 'aria-label': '1 빠르게' }, '+')), dots,
    h('div', { class: 'row center' }, beats, sub, h('button', { onpointerdown: tap }, '탭으로 맞추기')), h('div', {}, go)));
  set(mt.bpm); draw();
}

// ---------- 이동 ----------
async function route() {
  leave.splice(0).forEach((f) => f()); songPage.cur = null;
  const [, page, id] = location.hash.split('/');
  document.querySelectorAll('.top nav a').forEach((a) => a.classList.toggle('here', a.hash === '#/' + page));
  try {
    if (page === 'song') { view.replaceChildren(h('p', { class: 'dim', style: 'padding:20vh 0;text-align:center' }, '곡을 여는 중입니다.')); await songPage(id); }
    else if (page === 'yt' && local) await (await import('./yt.js')).ytPage({ id, h, view, toast, tryDo, store, mmss, every, listen, leave, press, liveSound: local.liveSound, warm: local.warm }); else if (page === 'tuner') tunerPage(); else if (page === 'metronome') metroPage(); else home();
  } catch (e) { view.replaceChildren(h('div', { class: 'home' }, h('p', { class: 'err', style: 'margin-top:20vh' }, e.message), h('p', {}, h('a', { class: 'dim', href: '#/' }, '처음으로')))); }
}
const pair = location.hash.match(/^#k=([\w-]+)$/);
if (pair && !local) { history.replaceState(null, '', '/#/'); await api('/pair', { method: 'POST', json: { key: pair[1] } }).catch((e) => toast(e.message)); }
addEventListener('hashchange', route);
window.__player = player;
route();
