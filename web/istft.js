// 역변환을 따로 돌려, 그동안 GPU가 다음 조각을 계산하게 한다.
import { inverse } from './demucs.js';
import * as R from './roformer.js';
import { drumHits } from './music.js';
onmessage = ({ data: { spec, wave, drums, mask } }) => {
  if (drums) return postMessage(drumHits(drums).map(([t, , p]) => ({ t, p })));
  if (mask) { const w = R.inverse(mask, spec); return postMessage(w, [w.buffer]); }
  inverse(spec, wave); postMessage(wave, [wave.buffer]);
};
