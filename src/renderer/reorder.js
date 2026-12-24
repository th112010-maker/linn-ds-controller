// 用把手拖曳調整清單的順序。拖曳時清單不動，只用一條線標示會放在哪裡，放開才真的移動。
// 鍵盤操作由每一列的「上移」「下移」提供。
import { el, icon } from './ui.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
let drag = null;

export const grip = (title) => el('span', { class: 'grip', title, 'aria-hidden': 'true' }, icon('grip'));

/** 清單內容要更新時先放棄拖曳，否則會放到錯的位置。 */
export function cancelDrag() { if (drag) finish(false); }

/** @param onMove (曲目的 data-id, 要放在哪一列之前；空字串表示最後) */
export function sortable(list, onMove) {
  list.classList.add('sortable');
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.grip');
    if (!handle || e.button !== 0 || drag) return;
    e.preventDefault();
    const item = handle.closest('.row');
    const scroller = list.closest('.scroll') || list;
    drag = { list, item, handle, scroller, onMove, pointer: e.pointerId, from: e.clientY, y: e.clientY, scrolled: scroller.scrollTop, before: item.nextElementSibling, last: performance.now() };
    for (const a of item.getAnimations()) a.finish(); // 剛放開又馬上抓住
    handle.setPointerCapture(e.pointerId);
    item.classList.add('lifted');
    document.documentElement.classList.add('dragging');
    drag.frame = requestAnimationFrame(scroll);
  });
  list.addEventListener('pointermove', (e) => { if (e.pointerId === drag?.pointer) { drag.y = e.clientY; follow(); } });
  list.addEventListener('pointerup', (e) => { if (e.pointerId === drag?.pointer) finish(true); });
  for (const type of ['pointercancel', 'lostpointercapture']) list.addEventListener(type, (e) => { if (e.pointerId === drag?.pointer) finish(false); });
}

document.addEventListener('keydown', (e) => {
  if (!drag || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  finish(false);
}, true);

/** 曲目跟著滑鼠，並找出會放在哪裡：中線在滑鼠下方的第一列之前。 */
function follow() {
  const { list, item, scroller, from, y, scrolled } = drag;
  item.style.translate = `0 ${y - from + scroller.scrollTop - scrolled}px`;
  const view = scroller.getBoundingClientRect();
  const at = Math.max(view.top, Math.min(y, view.bottom)) - list.getBoundingClientRect().top - list.clientTop + list.scrollTop;
  const rows = [...list.children].filter((r) => r !== item);
  drag.before = rows.find((r) => r.offsetTop + r.offsetHeight / 2 > at) || null;
  if (drag.before === item.nextElementSibling) { delete list.dataset.drop; return; } // 原來的位置
  const end = rows.at(-1);
  list.style.setProperty('--drop-y', `${drag.before ? drag.before.offsetTop : end.offsetTop + end.offsetHeight}px`);
  list.dataset.drop = '';
}

/** 靠近上下邊緣時自動捲動，越靠近邊緣越快。 */
function scroll(now) {
  if (!drag) return;
  const { scroller, item, y } = drag;
  const view = scroller.getBoundingClientRect();
  const zone = Math.min(item.offsetHeight, view.height / 3);
  const push = y < view.top + zone ? (y - view.top - zone) / zone : y > view.bottom - zone ? (y - view.bottom + zone) / zone : 0;
  if (push) {
    const top = scroller.scrollTop;
    scroller.scrollTop += Math.max(-2, Math.min(2, push)) * 0.6 * Math.min(now - drag.last, 50);
    if (scroller.scrollTop !== top) follow();
  }
  drag.last = now;
  drag.frame = requestAnimationFrame(scroll);
}

function finish(drop) {
  const { list, item, handle, scroller, onMove, pointer, before, frame } = drag;
  drag = null; // 先清掉，放開指標時觸發的 lostpointercapture 才不會再進來
  cancelAnimationFrame(frame);
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  document.documentElement.classList.remove('dragging');
  delete list.dataset.drop;
  const view = scroller.getBoundingClientRect();
  const seen = [...list.children].filter((r) => { const b = r.getBoundingClientRect(); return r === item || (b.bottom > view.top && b.top < view.bottom); });
  const tops = new Map(seen.map((r) => [r, r.getBoundingClientRect().top]));
  item.style.translate = '';
  const moved = drop && before !== item.nextElementSibling;
  if (moved) list.moveBefore(item, before);
  for (const [r, top] of tops) {
    const shift = top - r.getBoundingClientRect().top;
    const slide = shift && !calm.matches ? r.animate({ translate: [`0 ${shift}px`, '0 0'] }, { duration: 160, easing: 'ease-out' }) : null;
    if (r === item) Promise.resolve(slide?.finished).catch(() => {}).then(() => { if (drag?.item !== item) item.classList.remove('lifted'); });
  }
  if (moved) onMove(item.dataset.id, before?.dataset.id || '');
}
