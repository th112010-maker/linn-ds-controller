'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SavedQueues } = require('../src/core/queues');
const { Controller } = require('../src/core/controller');
const { Settings } = require('../src/core/settings');
const { MockDS } = require('./mock/mock-ds');

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linn-queues-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'queues');
};
const track = (n) => ({ uri: `http://nas/${n}.flac`, metadata: `<DIDL-Lite>${n}</DIDL-Lite>` });

test('儲存的佇列：新增、取代、改名、刪除，重新啟動後還在', (t) => {
  const dir = folder(t);
  const q = new SavedQueues(dir);
  assert.deepEqual(q.list(), []);
  assert.equal(fs.existsSync(dir), false, '還沒儲存就不建立資料夾');
  assert.deepEqual(q.save('  晚餐  音樂 ', [track(1), track(2)]), { count: 2 });
  const [{ id, name, count }] = q.list();
  assert.deepEqual([name, count], ['晚餐 音樂', 2]);

  q.save('晚餐 音樂', [track(3)], id);
  q.rename(id, '晚餐');
  const again = new SavedQueues(dir);
  assert.deepEqual(again.list().map((x) => [x.id, x.name, x.count]), [[id, '晚餐', 1]]);
  assert.deepEqual(again.tracks(id), [track(3)]);

  again.remove(id);
  assert.deepEqual([again.list(), fs.readdirSync(dir)], [[], []]);
  assert.throws(() => again.tracks(id), /找不到/);
});

test('儲存的佇列：不接受空白名稱、空的佇列與不存在的代號', (t) => {
  const q = new SavedQueues(folder(t));
  assert.throws(() => q.save(' ', [track(1)]), /名稱/);
  assert.throws(() => q.save('空', []), /空的/);
  assert.throws(() => q.save('x', [track(1)], '../settings'), /找不到/);
  assert.throws(() => q.remove('../settings'), /找不到/);
  assert.throws(() => q.rename('沒有', 'x'), /找不到/);
});

test('儲存的佇列：損壞的檔案不影響其他佇列，也不會被刪除', (t) => {
  const dir = folder(t);
  new SavedQueues(dir).save('好的', [track(1)]);
  fs.writeFileSync(path.join(dir, 'bad.json'), '{"name":');
  fs.writeFileSync(path.join(dir, 'odd.json'), '{"name":"沒有曲目"}');
  const q = new SavedQueues(dir);
  assert.deepEqual(q.list().map((x) => x.name), ['好的']);
  assert.equal(fs.existsSync(path.join(dir, 'bad.json')), true);
  fs.writeFileSync(path.join(dir, `${q.list()[0].id}.json`), '');
  assert.throws(() => q.tracks(q.list()[0].id), /損壞/);
});

test('從播放器讀取佇列再放回去：順序、中繼資料與串流服務的曲目都不變', async (t) => {
  const mock = await new MockDS({ firmware: '' }).start();
  const c = new Controller(new Settings(), {});
  t.after(async () => { await c.stop(); await mock.stop(); });
  await c.addManual(mock.location);
  // 超過一次讀取的 50 首，並混入 LINN App 加入的 Qobuz 曲目
  const meta = mock.tracks[0].metadata;
  mock.tracks = Array.from({ length: 120 }, (_, i) => ({ id: 500 - i, uri: i === 60 ? 'qobuz://track?version=2&trackId=123' : `http://nas/${i}.flac`, metadata: meta, duration: 100 }));
  const before = mock.tracks.map(({ uri, metadata }) => ({ uri, metadata }));
  const saved = await c.queueTracks(mock.udn);
  assert.deepEqual(saved, before);

  assert.deepEqual(await c.restoreQueue(mock.udn, saved.slice(58, 62), 'end'), { added: 4, total: 4 });
  assert.equal(mock.tracks.length, 124);
  assert.notEqual(mock.s.state, 'Playing', '加到最後不會開始播放');
  await c.restoreQueue(mock.udn, saved, 'replace');
  assert.deepEqual(mock.tracks.map(({ uri, metadata }) => ({ uri, metadata })), before);
  assert.deepEqual([mock.s.state, mock.s.id], ['Playing', mock.tracks[0].id]);
});
