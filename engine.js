// 재생 엔진: 필요한 6초 조각만 받아 디코딩하고 AudioWorklet에 넘긴다.
export const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
const SR = 44100, KEEP_AHEAD = 3;

export class Player extends EventTarget {
  constructor() {
    super();
    this.ctx = null; this.song = null; this.pos = 0; this.playing = false; this.stalled = false;
    this.speed = 1; this.semi = 0; this.loop = null; this.click = { on: false, vol: 0.6 };
    this.have = new Map(); this.busy = new Set(); this.gains = STEMS.map(() => [1, 1]);
    this.stamp = 0; this.fails = 0;
  }
  // 브라우저 정책상 첫 터치 안에서 호출해야 소리가 난다.
  async wake() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR, latencyHint: 'interactive' });
      if (!this.ctx.audioWorklet) throw new Error('이 주소에서는 소리를 재생할 수 없습니다. PC는 localhost, 휴대폰은 https 주소로 접속해 주세요.');
      this.starting = this.ctx.audioWorklet.addModule('worklet.js').then(() => {
        this.node = new AudioWorkletNode(this.ctx, 'stem-engine', { numberOfInputs: 0, outputChannelCount: [2] });
        this.node.port.onmessage = (e) => this.on(e.data);
        this.node.connect(this.ctx.destination);
        if (this.song) this.sync();
      });
    }
    if (navigator.audioSession && !this.recording) navigator.audioSession.type = 'playback';
    if (this.ctx.state !== 'running') this.ctx.resume();
    await this.starting;
  }
  send(m, tr) { this.node?.port.postMessage(m, tr || []); }
  open(song) {
    this.close();
    this.song = song; this.pos = 0; this.speed = 1; this.semi = 0; this.loop = null;
    this.gains = STEMS.map(() => [1, 1]);
    this.sync();
  }
  sync() {
    const s = this.song;
    this.have.clear(); this.busy.clear();
    this.send({ t: 'init', names: STEMS, len: s.n, segLen: s.seg });
    const dn = new Set(s.downs);
    this.send({ t: 'beats', beats: s.beats.map((b) => b * SR), downs: s.beats.map((_, i) => dn.has(i)) });
    this.send({ t: 'gain', g: this.gains });
    this.send({ t: 'rate', speed: this.speed, semi: this.semi });
    this.send({ t: 'click', ...this.click });
    if (this.loop) this.sendLoop();
    this.send({ t: 'seek', pos: this.pos * SR });
    this.fill();
  }
  close() {
    this.pause();
    this.abort?.abort(); this.abort = new AbortController();
    this.song = null; this.have.clear(); this.busy.clear();
  }
  // 고음질 분리가 끝나면 재생을 멈추지 않고 조각만 갈아끼운다.
  swap(song) { this.song = song; for (const k of this.have.keys()) this.have.set(k, 'old'); this.fill(); }

  wanted() {
    const s = this.song, L = s.seg / SR, last = Math.ceil(s.n / s.seg) - 1, out = [];
    const add = (i) => { if (i >= 0 && i <= last && !out.includes(i)) out.push(i); };
    const cur = Math.floor(this.pos / L);
    add(cur);
    const inLoop = this.loop && this.pos < this.loop[1];
    const end = inLoop ? Math.floor((this.loop[1] - 0.001) / L) : last;
    for (let i = 1; i <= KEEP_AHEAD; i++) if (cur + i <= Math.max(end, cur)) add(cur + i);
    if (inLoop) { const a = Math.floor(this.loop[0] / L); add(a); add(a + 1); if (this.loop[0] % L < 0.1) add(a - 1); add(end); }
    return out;
  }
  fill() {
    if (!this.song || !this.node) return;
    const want = this.wanted();
    const drop = [...this.have.keys()].filter((i) => !want.includes(i) && i !== want[0] - 1);
    if (drop.length) { drop.forEach((i) => this.have.delete(i)); this.send({ t: 'drop', ids: drop }); }
    for (const i of want) {
      if (this.busy.size >= 2) break;
      if (this.busy.has(i) || this.have.get(i) === this.song.rev) continue;
      this.load(i);
    }
  }
  async load(i) {
    const s = this.song, rev = s.rev, sig = this.abort.signal;
    this.busy.add(i);
    try {
      const data = await Promise.all(STEMS.map(async (n) => {
        if (!s.present[n].includes(i)) return null;
        if (this.source) return this.source(s, n, i);
        const r = await fetch(`/api/songs/${s.id}/seg/${rev}/${n}_${i}.flac`, { signal: sig });
        if (!r.ok) throw new Error(r.status);
        const b = await this.ctx.decodeAudioData(await r.arrayBuffer());
        return [b.getChannelData(0).slice(), b.getChannelData(b.numberOfChannels > 1 ? 1 : 0).slice()];
      }));
      if (sig.aborted || this.song?.id !== s.id) return;
      this.have.set(i, rev); this.fails = 0;
      this.send({ t: 'seg', i, data }, data.filter(Boolean).flatMap((d) => [d[0].buffer, d[1].buffer]));
    } catch (e) {
      if (sig.aborted) return;
      if (++this.fails === 4) this.dispatchEvent(new CustomEvent('problem', { detail: '소리를 불러오지 못하고 있습니다. 화면을 새로 고쳐 주세요.' }));
      await new Promise((r) => setTimeout(r, Math.min(4000, 400 * this.fails)));
    } finally {
      if (!sig.aborted) { this.busy.delete(i); this.fill(); }
    }
  }
  on(m) {
    if (m.t === 'pos') {
      this.pos = m.pos / SR; this.stamp = performance.now();
      this.stalled = m.stalled; this.count = m.count;
      this.fill();
    } else if (m.t === 'end') this.pause();
    else this.emit(m.t);
  }
  emit(t) { this.dispatchEvent(new Event(t)); }
  // 화면용 현재 위치: 메시지 사이를 보간하고 출력 지연을 뺀다.
  now() {
    if (!this.playing || this.stalled || this.count) return this.pos;
    const lag = (this.ctx?.outputLatency || 0.02);
    return Math.max(0, this.pos + (Math.min(0.1, (performance.now() - this.stamp) / 1000) - lag) * this.speed);
  }
  async play(countIn = 0) {
    await this.wake();
    if (!this.song) return;
    this.playing = true; this.stamp = performance.now(); this.fill();
    const i = Math.max(0, this.song.beats.findIndex((b) => b >= this.pos)), b = this.song.beats;
    const gap = ((b[i + 1] ?? b[i] + 0.5) - b[i]) / this.speed * SR;
    this.send({ t: 'play', count: countIn, gap, bar: this.song.meter });
    this.emit('state');
    try { this.lock = await navigator.wakeLock?.request('screen'); } catch { /* 배터리 절약 모드 */ }
  }
  pause() { this.playing = false; this.send({ t: 'pause' }); this.lock?.release(); this.lock = null; this.emit('state'); }
  seek(t) {
    if (!this.song) return;
    this.pos = Math.max(0, Math.min(t, this.song.duration - 0.05)); this.stamp = performance.now();
    this.send({ t: 'seek', pos: this.pos * SR }); this.fill(); this.emit('seek');
  }
  setLoop(a, b) { a = Math.max(0, a); this.loop = b - a > 0.2 ? [a, b] : null; this.sendLoop(); this.fill(); this.emit('loopset'); }
  sendLoop() { this.send(this.loop ? { t: 'loop', a: Math.round(this.loop[0] * SR), b: Math.round(this.loop[1] * SR) } : { t: 'unloop' }); }
  setRate(speed, semi) { this.speed = speed; this.semi = semi; this.send({ t: 'rate', speed, semi }); this.emit('rate'); }
  setGains(g) { this.gains = g; this.send({ t: 'gain', g }); }
  setClick(on, vol) { this.click = { on, vol }; this.send({ t: 'click', on, vol }); }
}
