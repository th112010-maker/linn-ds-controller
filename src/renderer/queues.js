// 儲存播放佇列，以及載入、改名、刪除已儲存的佇列（檔案由 core/queues.js 管理）。
import { $, confirm, fillRows, iconButton, row, run, setText, toast } from './ui.js';
import { t, language } from './i18n.js';
import { api, state, current } from './state.js';

const day = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'zh-TW', { dateStyle: 'medium' });
let saved = [];
let editing = null; // 正在改名的佇列；null 表示儲存目前的佇列
let target = ''; // 按下「儲存佇列」時選取的播放器

function showError(text) {
  setText($('queue-name-error'), text);
  if (text) { $('queue-name').setAttribute('aria-invalid', 'true'); $('queue-name').focus(); } else $('queue-name').removeAttribute('aria-invalid');
}

async function refresh() {
  const list = await run(api.queueList());
  if (list) saved = list;
  return Boolean(list);
}

// ---- 儲存與改名 -----------------------------------------------------------

function askName(q = null) {
  editing = q;
  target = state.selected;
  setText($('queue-name-title'), q ? t('重新命名佇列') : t('儲存播放佇列'));
  $('queue-name').value = q ? q.name : t('佇列 {0}', day.format(new Date()));
  $('queue-name-help').hidden = Boolean(q);
  showError('');
  $('queue-name-dialog').showModal();
  $('queue-name').select();
}
$('queue-save').onclick = async () => { if (await refresh()) askName(); };
$('queue-name').addEventListener('input', () => showError(''));
$('queue-name-cancel').onclick = () => $('queue-name-dialog').close();

$('queue-name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('queue-name-save');
  if (button.disabled) return;
  const name = $('queue-name').value.replace(/\s+/g, ' ').trim();
  if (!name) { showError(t('請輸入佇列名稱')); return; }
  const same = saved.find((q) => q.name === name && q.id !== editing?.id);
  if (same && editing) { showError(t('已經有同名的佇列')); return; }
  if (same && !await confirm(t('取代「{0}」？', name), t('原本儲存的 {0} 首會換成目前的播放佇列。', same.count), t('取代'))) return;
  button.disabled = true;
  try {
    if (editing) await api.queueRename(editing.id, name);
    else toast(t('已儲存「{1}」，共 {0} 首', (await api.queueSave(target, name, same?.id)).count, name));
    $('queue-name-dialog').close();
    if (editing) await showList();
  } catch (err) {
    showError(err.message);
  } finally {
    button.disabled = false;
  }
});

// ---- 已儲存的佇列 ---------------------------------------------------------

async function showList() {
  if (!await refresh()) return;
  const online = Boolean(current()?.online);
  $('queue-list-hint').hidden = saved.length > 0;
  fillRows($('queue-list-rows'), saved.map((q) => row({
    id: q.id, title: q.name, detail: [t('{0} 首', q.count), day.format(q.saved)].join(' · '), fallback: 'queue', label: t('播放'), disabled: !online, onclick: () => load(q, 'replace'),
    tools: [
      Object.assign(iconButton('plus', t('把「{0}」加到佇列最後', q.name), () => load(q, 'end'), { action: 'end' }), { disabled: !online }),
      iconButton('edit', t('重新命名「{0}」', q.name), () => askName(q), { action: 'rename' }),
      iconButton('close', t('刪除「{0}」', q.name), () => remove(q), { action: 'remove' }),
    ],
  })));
  if (!$('queue-list').open) $('queue-list').showModal();
}
$('queue-saved').onclick = showList;
$('queue-list-close').onclick = () => $('queue-list').close();

async function load(q, mode) {
  const d = current();
  if (!d) return;
  const { count } = d.playlist;
  if (mode === 'replace' && count && !await confirm(t('播放「{0}」？', q.name), t('「{1}」目前佇列裡的 {0} 首會被取代。', count, d.room), t('取代並播放'))) return;
  $('queue-list').close();
  toast(t('正在載入「{0}」…', q.name));
  const r = await run(api.queueLoad(d.udn, q.id, mode));
  if (!r) return;
  toast(r.added < r.total ? t('佇列已滿，只加入了 {0} 首', r.added) : t('{1}，共 {0} 首', r.total, mode === 'replace' ? t('正在「{0}」播放', d.room) : t('已加到佇列最後')));
}

async function remove(q) {
  if (!await confirm(t('刪除「{0}」？', q.name), t('只會刪除這份儲存的佇列，音樂檔案和播放器目前的佇列不受影響。'), t('刪除'))) return;
  await run(api.queueRemove(q.id));
  await showList();
  if (!$('queue-list').contains(document.activeElement)) $('queue-list-close').focus();
}
