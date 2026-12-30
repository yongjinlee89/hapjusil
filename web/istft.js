// 역변환을 따로 돌려, 그동안 GPU가 다음 조각을 계산하게 한다.
import { inverse } from './demucs.js';
onmessage = ({ data: { spec, wave } }) => { inverse(spec, wave); postMessage(wave, [wave.buffer]); };
