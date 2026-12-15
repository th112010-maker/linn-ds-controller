// 擷取聲音並交給主程序送到 LINN。YouTube 網站只擷取它自己的聲音；合輯在瀏覽器裡播放，所以擷取整台電腦的聲音。
// 擷取期間那個聲音不會從電腦喇叭出來，停止後自動恢復。
import { $, setText, run } from './ui.js';
import { t } from './i18n.js';
import { api, state, current } from './state.js';

let capture = null; // { from, mute, close }
let starting = null;
const listeners = [];
export const onCast = (fn) => { listeners.push(fn); };
export const capturing = () => capture?.from;
export const castingTo = (d) => Boolean(d && state.cast?.connected && state.cast.udn === d.udn);

async function openCapture(from) {
  await api.captureFrom(from);
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  for (const track of stream.getVideoTracks()) track.stop(); // 只需要聲音
  const context = new AudioContext({ sampleRate: 48000 });
  await context.audioWorklet.addModule('worklet.js');
  const tap = new AudioWorkletNode(context, 'tap', { channelCount: 2, channelCountMode: 'explicit' });
  tap.port.onmessage = (e) => api.castData(new Uint8Array(e.data));
  context.createMediaStreamSource(stream).connect(tap);
  const [track] = stream.getAudioTracks();
  track.onended = () => stopCast(); // 例如拔掉了音效裝置
  return { from, mute() { tap.port.onmessage = null; }, close() { track.onended = null; track.stop(); context.close(); } };
}

/** 電腦喇叭會在擷取結束時恢復；稍等一下，讓影片先停下來。 */
function closeCapture() {
  const old = capture;
  capture = null;
  old?.mute(); // 換來源時，新舊的聲音不能混在一起送
  if (old) setTimeout(() => old.close(), 300);
}

/** 開始送到目前選取的播放器；成功才會結束等待。from：pc 整台電腦；music、video 只有那個網站。 */
export function startCast(from = 'pc') {
  const d = current();
  if (castingTo(d) && capture?.from === from) return Promise.resolve();
  starting ??= (async () => {
    try {
      if (!d) throw new Error(t('請先選擇播放器'));
      if (!state.castSupported) throw new Error(t('目前只有 Windows 版能把電腦的聲音送到 LINN'));
      if (state.cast && !castingTo(d)) await stopCast(); // 換了播放器
      if (capture && capture.from !== from) closeCapture();
      capture ??= await openCapture(from).catch(() => { throw new Error(t('無法擷取電腦的聲音，請確認電腦有可用的音效裝置')); });
      if (castingTo(d)) return; // 只是換了聲音的來源，LINN 繼續收
      const { blocked } = await api.castStart(d.udn);
      if (blocked) throw Object.assign(new Error(blocked), { blocked: true });
    } catch (e) {
      closeCapture();
      throw e;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

export async function stopCast() {
  await run(api.castStop());
  closeCapture();
}

/** 連不上時說明怎麼開放防火牆；其他錯誤由呼叫的地方顯示。 */
export function explainCastError(e) {
  if (!e.blocked) return false;
  setText($('cast-help-text'), e.message);
  if (!$('cast-help').open) $('cast-help').showModal();
  return true;
}

export function castChanged(cast) {
  const before = state.cast;
  state.cast = cast;
  if (before?.connected && !cast) {
    for (const fn of listeners) fn('ended'); // 先讓影片暫停，再把電腦喇叭打開
    closeCapture();
  }
  for (const fn of listeners) fn('change');
}
