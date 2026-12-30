// 유튜브 공식 플레이어로 구간 반복·속도 연습. 탭 소리를 공유하면 녹음해서 악기 분리로 넘긴다.
export function videoId(t) {
  let u; try { u = new URL(/\/\//.test(t) ? t.trim() : 'https://' + t.trim()); } catch { return null; }
  const h = u.hostname.toLowerCase(), v = h === 'youtu.be' ? u.pathname.slice(1).split('/')[0] : /(^|\.)youtube\.com$/.test(h) ? u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1] : null;
  return /^[\w-]{11}$/.test(v || '') ? v : null;
}
let api; const load = () => (api ??= new Promise((ok, no) => {
  if (window.YT?.Player) return ok(window.YT);
  window.onYouTubeIframeAPIReady = () => ok(window.YT);
  const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; s.onerror = () => { api = null; no(new Error('유튜브 플레이어를 불러오지 못했습니다.')); }; document.head.append(s);
}));
const BAD = { 2: '영상 주소가 잘못됐습니다.', 5: '이 영상은 재생할 수 없습니다.', 100: '없거나 비공개인 영상입니다.', 101: '올린 사람이 다른 사이트에서의 재생을 막은 영상입니다.', 150: '올린 사람이 다른 사이트에서의 재생을 막은 영상입니다.', 153: '이 브라우저 설정 때문에 유튜브 플레이어가 열리지 않습니다.' };
export const canCapture = () => !!navigator.mediaDevices?.getDisplayMedia && !!window.AudioWorkletNode && !/Android|iPhone|iPad|Firefox/.test(navigator.userAgent) && !(/Safari/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent));

export async function ytPage({ id, h, view, toast, tryDo, store, mmss, every, listen, leave, press, liveSound, warm }) {
  const key = 'yt-' + id, P = { loops: [], ...store.get(key, {}) }, keep = () => store.set(key, P);
  const box = h('div'), title = h('h1', { class: 'title' }, '유튜브 영상'), lt = h('span', { class: 'num small dim' }), tm = h('span', { class: 'num' }, '0:00');
  let p, loop = null, a = null, rate = 1, rec = null, gone = false; leave.push(() => { gone = true; rec?.cancel(); p?.destroy?.(); });
  const now = () => p?.getCurrentTime?.() || 0, dur = () => p?.getDuration?.() || 0;
  const pos = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': '재생 위치', oninput: () => { if (!rec) p?.seekTo?.(pos.value / 1000 * dur(), true); } });
  const setLoop = (x, y) => { loop = y - x > 0.3 ? [x, y] : null; lt.textContent = loop ? `${mmss(x)} ~ ${mmss(y)}` : ''; press(off, false); off.disabled = !loop; };
  const off = h('button', { disabled: true, onclick: () => setLoop(0, 0) }, '반복 끄기');
  const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5].map((v) => [v, h('button', { class: 'small', onclick: () => setRate(v) }, v * 100 + '%')]);
  const setRate = (v) => { rate = v; p?.setPlaybackRate?.(v); speeds.forEach(([x, b]) => press(b, x === v)); };
  const list = h('div', { class: 'loops' }), draw = () => list.replaceChildren(...P.loops.map((l, i) => h('span', {}, h('button', { class: 'small', onclick: () => { setLoop(l.a, l.b); setRate(l.rate || 1); p?.seekTo?.(l.a, true); p?.playVideo?.(); } }, l.name), h('button', { class: 'small dim', 'aria-label': l.name + ' 삭제', onclick: () => { P.loops.splice(i, 1); keep(); draw(); } }, '×'))));
  const name = h('input', { type: 'text', class: 'grow', placeholder: '구간 이름 (예: 솔로)', maxLength: 30, 'aria-label': '구간 이름' });
  const toggle = () => { if (rec || !p?.getPlayerState) return; if (p.getPlayerState() === 1) p.pauseVideo(); else p.playVideo(); };

  const st8 = h('span', { class: 'small dim num' });
  const cap = h('button', { class: 'main', onclick: tryDo(async () => {
    if (rec) return rec.finish();
    if (!dur()) throw new Error('영상이 준비되면 다시 눌러 주세요.');
    warm(true);
    if (dur() > 590) throw new Error('웹에서는 10분까지 분리할 수 있습니다.');
    let st; try { st = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: true, selfBrowserSurface: 'include' }); } catch (e) { if (e.name === 'NotAllowedError') throw new Error('탭 소리 공유를 허용해야 분리할 수 있습니다.'); throw new Error('이 브라우저에서는 탭 소리를 공유할 수 없습니다.'); }
    const end = () => st.getTracks().forEach((t) => t.stop());
    if (gone) return end();
    const quit = (m) => { end(); throw new Error(m); };
    if (!st.getAudioTracks().length) { end(); throw new Error('소리가 공유되지 않았습니다. 공유 창에서 탭 오디오 공유를 켜 주세요.'); }
    setLoop(0, 0); setRate(1); p.pauseVideo(); p.seekTo(0, true); p.unMute(); p.setVolume(100);
    const cx = new AudioContext({ sampleRate: 44100 }); await cx.resume(); await cx.audioWorklet.addModule('tap.js').catch(() => quit('녹음을 시작하지 못했습니다.'));
    const node = new AudioWorkletNode(cx, 'tap', { outputChannelCount: [2] }); cx.createMediaStreamSource(new MediaStream(st.getAudioTracks())).connect(node).connect(cx.destination);
    if (gone) { cx.close(); return end(); }
    const out = liveSound(title.textContent, dur()); let fin = false;
    node.port.onmessage = (e) => out.push(...e.data);
    const over = async (use) => {
      if (fin) return; fin = true; node.port.postMessage(false); await new Promise((r) => setTimeout(r, 120));
      end(); cx.close(); rec = null; cap.textContent = '녹음해서 악기 분리'; st8.textContent = '';
      if (!use || out.seconds() < 2) { out.cancel(); if (use) toast('녹음된 소리가 너무 짧습니다.'); return; }
      p.pauseVideo?.(); out.end(); if (!gone) location.hash = '#/song/' + out.song.id;
    };
    rec = { finish: () => over(true), cancel: () => over(false), hear: (on) => node.port.postMessage(on),
      show: () => { st8.textContent = out.song.status === 'error' ? out.song.error : `녹음 ${mmss(out.seconds())} · ${out.song.stage}`; } };
    st.getAudioTracks()[0].onended = () => over(true); cap.textContent = '여기까지만 분리'; p.playVideo();
  }) }, '녹음해서 악기 분리');

  view.replaceChildren(h('div', { class: 'home yt' }, title, h('div', { class: 'video' }, box), h('div', { class: 'row' }, tm, h('div', { class: 'grow' }, pos)),
    h('div', { class: 'row' }, h('button', { onclick: () => p?.seekTo?.(now() - 5, true) }, '−5초'), h('button', { onclick: toggle }, '재생 / 정지'), h('button', { onclick: () => p?.seekTo?.(now() + 5, true) }, '+5초'), speeds.map((s) => s[1])),
    h('section', { class: 'panel' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, '구간 반복'), lt),
      h('div', { class: 'row', style: 'margin:8px 0' }, h('button', { onclick: () => { a = now(); if (loop && loop[1] > a) setLoop(a, loop[1]); else toast('시작점을 찍었습니다. 끝날 곳에서 B를 누르세요.'); } }, 'A 시작'), h('button', { onclick: () => { const b = now(), x = loop?.[0] ?? a ?? 0; if (b - x < 0.3) return toast('B는 A보다 뒤에 있어야 합니다.'); setLoop(x, b); p.seekTo(x, true); } }, 'B 끝'), off),
      h('div', { class: 'row' }, name, h('button', { onclick: () => { if (!loop) return toast('먼저 반복 구간을 정하세요.'); P.loops.push({ name: name.value.trim() || lt.textContent, a: loop[0], b: loop[1], rate }); name.value = ''; keep(); draw(); } }, '저장')), list),
    h('section', { class: 'panel' }, h('h2', {}, '악기 분리와 악보'),
      canCapture() ? [h('p', { class: 'small', style: 'margin:6px 0 12px' }, '누르면 나오는 창에서 이 탭과 탭 오디오 공유를 허용하세요. 영상을 한 번 재생하는 동안 함께 분리해서, 끝나면 거의 바로 연습할 수 있습니다. 속도와 음정(반음)은 그 뒤에 바꿀 수 있습니다.'), h('div', { class: 'row' }, cap, st8)]
        : h('p', { class: 'small', style: 'margin:6px 0 12px' }, '이 브라우저에서는 유튜브 소리를 분리할 수 없습니다. PC의 크롬이나 엣지에서 이 링크를 열거나, 갖고 있는 음악 파일을 넣어 주세요.'))));
  if (canCapture()) warm(false);
  setRate(1); draw();
  const YT = await load(); if (gone) return;
  p = new YT.Player(box, { videoId: id, width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0 }, events: {
    onReady: () => { const t = p.getVideoData?.()?.title; if (t) title.textContent = t; p.setPlaybackRate(rate); },
    onStateChange: (e) => { const t = p.getVideoData?.()?.title; if (t) title.textContent = t; if (rec) rec.hear(e.data === 1); if (e.data === 0) { if (rec) rec.finish(); else if (loop) { p.seekTo(loop[0], true); p.playVideo(); } } },
    onError: (e) => toast(BAD[e.data] || '이 영상은 재생할 수 없습니다.') } });
  every(50, () => { const t = now(), d = dur(); rec?.show(); if (loop && t >= loop[1]) p.seekTo(loop[0], true); tm.textContent = `${mmss(t)} / ${mmss(d)}`; if (d && document.activeElement !== pos) pos.value = t / d * 1000; });
  listen(window, 'keydown', (e) => { if (/INPUT|BUTTON/.test(e.target.tagName) && e.target.type !== 'range') return; if (e.key === ' ') { e.preventDefault(); toggle(); } });
}
