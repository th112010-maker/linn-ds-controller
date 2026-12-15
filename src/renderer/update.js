// 新版本：通知、下載進度與安裝。檢查與下載都在主程序（core/updater.js）。
import { $, confirm, run, toast } from './ui.js';
import { t } from './i18n.js';
import { api, state } from './state.js';

let told = ''; // 這次啟動已經通知過的版本，不重複跳出
let asked = false; // 使用者剛按了「檢查更新」，結果要告訴他

const mb = (bytes) => Math.max(1, Math.round(bytes / 1048576));

function statusText(u) {
  switch (u.status) {
    case 'checking': return t('正在檢查更新…');
    case 'none': return t('已是最新版本');
    case 'available': return u.error || t('有新版本 {0}', u.version);
    case 'downloading': return t('正在下載新版本… {0}%', u.progress || 0);
    case 'ready': return t('新版本 {0} 已下載完成', u.version);
    case 'error': return t('無法檢查更新：{0}', u.error);
    default: return '';
  }
}

async function download() {
  const u = state.update;
  if (!u.canInstall) { run(api.updateOpen()); return; }
  if (!await confirm(t('下載新版本 {0}？', u.version), t('安裝檔約 {0} MB。下載完成後再按「安裝並重新啟動」，程式會關閉並安裝新版，再自動開啟；設定、排程與合輯都會保留。', mb(u.size)), t('下載'))) return;
  toast(t('正在下載新版本，完成後會通知你。'));
  run(api.updateDownload());
}

const install = () => run(api.updateInstall());

function changed(u) {
  const before = state.update?.status;
  state.update = u;
  setTextOf(u);
  if (u.status === 'available' && !u.error && told !== u.version) {
    told = u.version;
    toast(t('有新版本 {0}', u.version), false, [
      { label: u.canInstall ? t('立即更新') : t('前往下載'), onclick: download },
      ...(u.canInstall ? [{ label: t('更新內容'), onclick: () => run(api.updateOpen()) }] : []),
    ]);
  } else if (u.status === 'ready' && before !== 'ready') {
    toast(t('新版本 {0} 已下載完成', u.version), false, [{ label: t('安裝並重新啟動'), onclick: install }]);
  } else if (u.status === 'available' && u.error && before === 'downloading') {
    toast(u.error, true);
  } else if (asked && ['none', 'error'].includes(u.status)) {
    toast(statusText(u), u.status === 'error');
  }
  if (u.status !== 'checking') asked = false;
}

function setTextOf(u) {
  $('update-status').textContent = statusText(u);
  $('update-check').disabled = ['checking', 'downloading'].includes(u.status);
  $('update-install').hidden = u.status !== 'ready';
  $('update-get').hidden = u.status !== 'available';
  $('update-get').textContent = u.canInstall ? t('立即更新') : t('前往下載');
}

$('update-check').onclick = () => { asked = true; told = ''; run(api.updateCheck()); };
$('update-get').onclick = download;
$('update-install').onclick = install;
api.on('update', changed);

export function renderUpdate() { setTextOf(state.update); }
