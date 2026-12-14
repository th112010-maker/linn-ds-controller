// 各模組共用的狀態。內容由主程序推送，介面只負責顯示與下指令。
import { run } from './ui.js';
import { t } from './i18n.js';

export const api = window.linn;
export const state = { devices: [], servers: [], scan: {}, settings: {}, schedules: { items: [], skip: [] }, selected: '', view: 'now', albums: [], cast: null };
export const lists = { udn: '', rev: {}, playlist: [], radio: [], pins: [] };

// 播放器正在播 YouTube 的聲音時，畫面與播放鍵改由 YouTube 提供（見 youtube.js）。
export const takeover = { show: (d) => d, command: () => false };
export const current = () => {
  const d = state.devices.find((x) => x.udn === state.selected);
  return d && takeover.show(d);
};
export const command = (name, ...args) => (takeover.command(name, args) ? undefined : state.selected ? run(api.command(state.selected, name, args)) : undefined);

const STATE_TEXT = { Playing: t('播放中'), Paused: t('已暫停'), Buffering: t('緩衝中'), Waiting: t('等待中'), Stopped: t('已停止') };
export const statusOf = (d) => (!d.online ? t('離線') : d.standby ? t('待機') : STATE_TEXT[d.transport.state] || '');
