// 곡 정보와 분리한 소리를 이 기기 안(IndexedDB)에 저장한다.
let open;
const db = () => (open ??= new Promise((ok, no) => {
  const r = indexedDB.open('hapjusil', 1);
  r.onupgradeneeded = () => ['songs', 'seg', 'practice', 'score'].forEach((n) => r.result.createObjectStore(n));
  r.onsuccess = () => ok(r.result); r.onerror = () => { open = null; no(new Error('이 브라우저에서는 저장소를 쓸 수 없습니다. 시크릿 창이면 일반 창으로 열어 주세요.')); };
}));
async function run(store, mode, f) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(store, mode), r = f(t.objectStore(store));
    t.oncomplete = () => ok(r?.result);
    t.onabort = t.onerror = () => no(t.error?.name === 'QuotaExceededError' ? new Error('기기에 저장 공간이 부족합니다. 안 쓰는 곡을 지워 주세요.') : t.error || new Error('저장하지 못했습니다.'));
  });
}
export const get = (s, k) => run(s, 'readonly', (o) => o.get(k));
export const all = (s) => run(s, 'readonly', (o) => o.getAll());
export const put = (s, k, v) => run(s, 'readwrite', (o) => o.put(v, k));
export const del = (s, k) => run(s, 'readwrite', (o) => o.delete(k));
export const wipe = (s, id) => run(s, 'readwrite', (o) => o.delete(IDBKeyRange.bound(id + '/', id + '/\uffff')));
export async function removeSong(id) { await del('songs', id); await del('practice', id); await wipe('seg', id); await wipe('score', id); }
