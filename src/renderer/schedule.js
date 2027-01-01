// 排程頁與排程編輯視窗。
import { $, el, confirm, fillRows, run, toast } from './ui.js';
import { t, dateText } from './i18n.js';
import { api, state, current } from './state.js';

const DAY_NAMES = [t('日'), t('一'), t('二'), t('三'), t('四'), t('五'), t('六')];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** 例如「週一至週五」「週一、三、五」「每天」。 */
function daysText(days) {
  const picked = WEEK_ORDER.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  if (picked.length === 7) return t('每天');
  const name = (i) => DAY_NAMES[WEEK_ORDER[i]];
  const consecutive = picked.at(-1) - picked[0] === picked.length - 1;
  return picked.length > 2 && consecutive ? t('週{0}至週{1}', name(picked[0]), name(picked.at(-1))) : t('週{0}', picked.map(name).join(t('、')));
}

/** 例如「今天 18:00」「12/21（週一） 09:00」。 */
function whenText(ms) {
  const d = new Date(ms);
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const gap = Math.round((midnight(d) - midnight(new Date())) / 86400000);
  const day = gap === 0 ? t('今天') : gap === 1 ? t('明天') : dateText(d);
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const linns = () => state.devices.filter((d) => !d.local); // 「這台電腦」要開著視窗才有聲音，不能排程
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const roomName = (s) => state.devices.find((d) => d.udn === s.udn)?.room || s.room || t('未知的播放器');

function planStatus(s) {
  if (!s.enabled) return [t('已停用')];
  if (s.result && !s.result.ok) return [s.current ? t('{0} {1}。會持續重試到結束時間', whenText(s.result.at), s.result.text) : t('{0} {1}', whenText(s.result.at), s.result.text), true];
  if (s.current) return [t('進行中，{0} 結束', whenText(s.current.end))];
  return [s.next ? t('下次 {0}', whenText(s.next.start)) : t('沒有接下來的播放日期')];
}

export function renderSchedules() {
  if (state.view !== 'schedule') return;
  const { items, skip, keepAwake, autoStart } = state.schedules;
  fillRows($('plan-rows'), items.map((s) => {
    const [status, bad] = planStatus(s);
    const content = s.content.type === 'radio' ? t('電台：{0}', s.content.title) : s.content.from === 'resume' ? t('播放佇列（接續）') : t('播放佇列');
    const detail = [roomName(s), content, s.volume === null ? '' : t('音量 {0}', s.volume), s.endAction === 'standby' ? t('結束後待機') : ''].filter(Boolean).join(' · ');
    const toggle = el('input', { type: 'checkbox', checked: s.enabled, 'aria-label': t('啟用「{0}」', s.name), data: { action: 'enable' } });
    toggle.onchange = async () => { await run(api.enableSchedule(s.id, toggle.checked)); refreshSchedules(); };
    const button = (text, action, onclick, label = t('{0}「{1}」', text, s.name)) => el('button', { type: 'button', 'aria-label': label, onclick, data: { action } }, text);
    return el('li', { class: s.enabled ? 'plan-item' : 'plan-item off', data: { id: s.id } },
      el('div', { class: 'plan-head' }, el('b', {}, s.name), el('label', { class: 'check' }, toggle, t('啟用'))),
      el('p', { class: 'plan-time' }, `${daysText(s.days)} ${s.start}–${s.end}`),
      el('p', { class: 'dim' }, detail),
      el('p', { class: bad ? 'error' : 'plan-status' }, status),
      el('div', { class: 'plan-tools' },
        button(t('編輯'), 'edit', () => openPlan(s)),
        button(t('立即試播'), 'run', () => tryPlan(s)),
        Object.assign(button(t('刪除'), 'delete', () => deletePlan(s)), { className: 'danger plan-delete' })));
  }));
  $('plan-hint').hidden = items.length > 0;

  const upcoming = skip.filter((r) => r.to >= isoDay(new Date()));
  const short = (iso) => { const [y, m, d] = iso.split('-').map(Number); return dateText(new Date(y, m - 1, d), true); };
  fillRows($('skip-rows'), upcoming.map((r) => {
    const text = r.from === r.to ? short(r.from) : t('{0} 至 {1}', short(r.from), short(r.to));
    return el('li', { data: { id: `${r.from}${r.to}` } }, el('span', {}, text),
      el('button', { type: 'button', 'aria-label': t('移除 {0}', text), data: { action: 'remove' }, onclick: () => run(api.saveSkipDates(upcoming.filter((x) => x !== r))) }, t('移除')));
  }));
  $('keep-awake').checked = keepAwake;
  $('auto-start').checked = Boolean(autoStart);
  $('auto-start-row').hidden = autoStart === null;
}

async function refreshSchedules() {
  state.schedules = (await api.state()).schedules;
  renderSchedules();
}

async function tryPlan(s) {
  toast(t('正在「{0}」試播…', roomName(s)));
  if (await run(api.runSchedule(s.id).then(() => true))) toast(t('試播成功。試播不會自動結束，請自行停止。'));
}

async function deletePlan(s) {
  if (!await confirm(t('刪除排程？'), t('「{0}」之後不會再自動播放。', s.name), t('刪除排程'))) return;
  await run(api.removeSchedule(s.id));
  $('plan-add').focus();
}

let editing = null;
let presets = [];
let presetTimer;
let keepChoice = false; // 使用者已經選過電台，重新整理清單時保留
const planField = (name) => $('plan-form').elements[name];
const dayBoxes = [...$('plan-days').querySelectorAll('input')];

function openPlan(s) {
  const d = current()?.local ? linns()[0] : current();
  const onRadio = d?.sources[d.sourceIndex]?.type === 'Radio';
  editing = s || {
    id: '', name: t('上班日音樂'), udn: d?.udn || '', room: d?.room, days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', enabled: true, volume: null, endAction: 'stop',
    content: onRadio ? { type: 'radio', id: d.radio.currentId } : { type: 'playlist', from: 'first', repeat: true },
  };
  const players = linns().map((x) => ({ udn: x.udn, text: x.online ? t('{0}（{1}）', x.room, x.modelName) : t('{0}（{1}），離線', x.room, x.modelName) }));
  if (s && !players.some((p) => p.udn === s.udn)) players.unshift({ udn: s.udn, text: t('{0}，離線', s.room || t('未知的播放器')) });
  $('plan-title').textContent = s ? t('編輯排程') : t('新增排程');
  $('plan-name').value = editing.name;
  $('plan-player').replaceChildren(...players.map((p) => el('option', { value: p.udn }, p.text)));
  $('plan-player').value = editing.udn;
  for (const box of dayBoxes) box.checked = editing.days.includes(Number(box.value));
  dayBoxes[0].setCustomValidity('');
  $('plan-start').value = editing.start;
  $('plan-end').value = editing.end;
  planField('content').value = editing.content.type;
  $('plan-from').value = editing.content.from || 'first';
  $('plan-repeat').checked = editing.content.repeat !== false;
  planField('ending').value = editing.endAction;
  $('plan-volume-on').checked = editing.volume !== null;
  $('plan-volume').value = editing.volume ?? '';
  $('plan-error').textContent = '';
  keepChoice = false;
  presets = [];
  syncPlan();
  loadPresets();
  $('plan').showModal();
  $('plan-form').scrollTop = 0;
  shadeActions();
}

/** 下面還有內容沒看到時，按鈕列上緣加陰影，看得出可以往下捲。 */
function shadeActions() {
  const f = $('plan-form');
  f.classList.toggle('more', f.scrollHeight - f.scrollTop - f.clientHeight > 2);
}
$('plan-form').addEventListener('scroll', shadeActions, { passive: true });
new ResizeObserver(shadeActions).observe($('plan-form'));

/** 只顯示和目前選擇有關的欄位。 */
function syncPlan() {
  const type = planField('content').value;
  $('plan-playlist').hidden = type !== 'playlist';
  $('plan-radio').hidden = type !== 'radio';
  $('plan-end-help').hidden = !$('plan-start').value || !$('plan-end').value || $('plan-end').value >= $('plan-start').value;
  const d = state.devices.find((x) => x.udn === $('plan-player').value);
  $('plan-volume-row').hidden = Boolean(d && !d.volume && !$('plan-volume-on').checked); // 已設定過音量就不因暫時離線而隱藏
  $('plan-volume').max = d?.volume?.limit ?? 100;
  $('plan-volume').disabled = !$('plan-volume-on').checked || $('plan-volume-row').hidden;
  if (!$('plan-volume').disabled && !$('plan-volume').value) $('plan-volume').value = d?.volume?.value ?? 30;
  shadeActions(); // 顯示或藏起欄位後，內容的高度變了
}

async function loadPresets() {
  const udn = $('plan-player').value;
  const all = udn ? await api.lists(udn).then((r) => r.radio, () => []) : [];
  if (udn !== $('plan-player').value) return;
  // 剛連線時電台內容會陸續讀到；還沒讀到的先不列出，稍後再補上。
  const list = all.filter((p) => p.uri);
  const loading = list.length < all.length;
  clearTimeout(presetTimer);
  if (loading) presetTimer = setTimeout(() => { if ($('plan').open) loadPresets(); }, 500);
  const chosen = keepChoice ? presets[Number($('plan-preset').value)] : null;
  const saved = chosen || (editing.content.type === 'radio' && editing.udn === udn ? editing.content : null);
  const match = saved && (list.find((p) => saved.uri && p.uri === saved.uri) || list.find((p) => p.id === saved.id));
  presets = saved?.title && !match ? [saved, ...list] : list;
  $('plan-preset').replaceChildren(...presets.map((p, i) => el('option', { value: String(i) }, p.title || t('未命名'))));
  if (presets.length) $('plan-preset').value = String(Math.max(0, presets.indexOf(match || saved)));
  $('plan-preset').hidden = !presets.length;
  $('plan-preset-help').hidden = presets.length > 0;
  $('plan-preset-help').textContent = loading ? t('正在讀取電台…') : t('這台播放器沒有電台預設，或目前離線。');
  syncPlan();
}

$('plan-add').onclick = () => openPlan(null);
$('plan-cancel').onclick = () => $('plan').close();
$('plan-player').onchange = () => { keepChoice = false; syncPlan(); loadPresets(); };
$('plan-preset').onchange = () => { keepChoice = true; };
$('plan-form').addEventListener('input', () => { dayBoxes[0].setCustomValidity(''); $('plan-error').textContent = ''; syncPlan(); });
$('plan-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const days = dayBoxes.filter((b) => b.checked).map((b) => Number(b.value));
  if (!days.length) {
    dayBoxes[0].setCustomValidity(t('請至少選擇一天'));
    dayBoxes[0].reportValidity();
    return;
  }
  const udn = $('plan-player').value;
  const preset = presets[Number($('plan-preset').value)];
  try {
    await api.saveSchedule({
      id: editing.id, enabled: editing.enabled, name: $('plan-name').value, udn, room: state.devices.find((d) => d.udn === udn)?.room || editing.room,
      days, start: $('plan-start').value, end: $('plan-end').value,
      content: planField('content').value === 'radio' ? { type: 'radio', id: preset?.id, uri: preset?.uri, title: preset?.title }
        : { type: 'playlist', from: $('plan-from').value, repeat: $('plan-repeat').checked },
      volume: $('plan-volume').disabled ? null : Number($('plan-volume').value),
      endAction: planField('ending').value,
    });
  } catch (err) {
    $('plan-error').textContent = err.message;
    $('plan-error').scrollIntoView({ block: 'nearest' });
    return;
  }
  $('plan').close();
});

$('skip-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const from = $('skip-from').value;
  try {
    await api.saveSkipDates([...state.schedules.skip.filter((r) => r.to >= isoDay(new Date())), { from, to: $('skip-to').value || from }]);
    $('skip-form').reset();
    $('skip-error').textContent = '';
  } catch (err) {
    $('skip-error').textContent = err.message;
  }
});
$('keep-awake').onchange = (e) => run(api.saveSettings({ keepAwake: e.target.checked }));
$('auto-start').onchange = async (e) => { await run(api.setAutoStart(e.target.checked)); refreshSchedules(); };
