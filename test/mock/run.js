'use strict';
// 在本機啟動一組模擬裝置，沒有真機時也能試用介面。
const { MockDS } = require('./mock-ds');
const { MockServer } = require('./mock-server');

(async () => {
  const devices = [
    new MockDS({ id: '01', room: '客廳', model: 'Klimax DSM' }),
    new MockDS({ id: '02', room: '書房', model: 'Majik DSM', events: 'refuse' }),
    new MockDS({ id: '03', room: '主臥室', model: 'Akurate DS', transport: false, volume: false }),
  ];
  for (const d of devices) await d.start();
  const server = await new MockServer({ catalog: true, search: 'none' }).start();
  console.log('在程式的「系統 › 手動加入」貼上這些網址：\n');
  for (const d of devices) console.log(`${d.o.room}(${d.o.model})\n  ${d.location}`);
  console.log(`${server.name}\n  ${server.location}\n\n按 Ctrl+C 結束。`);
})();
