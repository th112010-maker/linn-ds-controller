// 檔案管理員檢視左側的資料夾樹。展開時才向伺服器讀取下一層，讀過就記住。
import { $, el, icon } from './ui.js';
import { t } from './i18n.js';
import { api } from './state.js';

const MAX_PAGES = 20; // 一層最多讀 2000 個項目
const box = $('tree');
let tree = { server: '', nodes: new Map(), path: [], open: () => {} };

/** 換伺服器時整棵重來。 */
export function resetTree(server) {
  tree = { ...tree, server, nodes: new Map(), path: [] };
  box.replaceChildren();
}

const nodeOf = (id) => {
  if (!tree.nodes.has(id)) tree.nodes.set(id, { open: false, children: null, loading: false, error: '' });
  return tree.nodes.get(id);
};

/** 顯示目前位置，並展開通往它的每一層。path 的第一項是根目錄。 */
export function showTree(path, open) {
  const moved = path.map((p) => p.id).join('/') !== tree.path.map((p) => p.id).join('/');
  Object.assign(tree, { path, open });
  if (moved) for (const p of path.slice(0, Math.max(1, path.length - 1))) expand(p.id);
  render();
  if (moved) reveal(box.querySelector('[aria-selected="true"]'));
}

async function expand(id) {
  const node = nodeOf(id);
  const { server, nodes } = tree;
  node.open = true;
  if (node.children || node.loading) return;
  Object.assign(node, { loading: true, error: '' });
  try {
    const found = [];
    for (let start = 0, i = 0; i < MAX_PAGES; i++) {
      const page = await api.browse(server, id, start);
      const folders = page.items.filter((x) => x.isContainer);
      found.push(...folders);
      start += page.returned;
      // 資料夾排在曲目前面；整頁都是曲目就不必再往下讀。
      if (!page.returned || start >= page.total || !folders.length) break;
    }
    node.children = found;
  } catch (e) {
    node.open = false;
    node.error = e.message;
  }
  node.loading = false;
  if (nodes === tree.nodes) render();
}

const toggle = (id, open) => { if (open) expand(id); else nodeOf(id).open = false; render(); };

function branch(item, parents, focusId) {
  const node = nodeOf(item.id);
  const path = [...parents, item];
  const leaf = node.children ? !node.children.length : item.childCount === 0;
  const selected = item.id === tree.path.at(-1)?.id;
  const label = item.title || t('未命名');
  const li = el('li', { role: 'treeitem', tabIndex: item.id === focusId ? 0 : -1, 'aria-label': label, 'aria-selected': String(selected), 'aria-level': String(path.length), data: { id: item.id } },
    el('div', { class: 'node', title: node.error ? t('讀取失敗：{0}', node.error) : label },
      el('span', { class: 'twist' }, leaf ? '' : icon('right')), icon(parents.length ? 'folder' : 'network'), el('span', {}, label)));
  li.path = path;
  if (!leaf) li.setAttribute('aria-expanded', String(node.open));
  if (node.open && node.children?.length) li.append(el('ul', { role: 'group' }, ...node.children.map((c) => branch(c, path, focusId))));
  else if (node.open && node.loading) li.append(el('p', { class: 'dim' }, t('讀取中…')));
  return li;
}

/** 只捲到看得見名稱為止；整列可能比可見範圍寬，直接捲整列會把左邊切掉。 */
const reveal = (li) => li?.querySelector('.node > span:last-child').scrollIntoView({ block: 'nearest', inline: 'nearest' });
const visible = () => [...box.querySelectorAll('[role="treeitem"]')];

function render() {
  const root = tree.path[0];
  if (!root) return;
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.id : '';
  const top = box.scrollTop;
  const previous = focused || tree.path.at(-1).id;
  box.replaceChildren(branch(root, [], previous));
  // 目前的資料夾可能被收在沒展開的地方；樹裡一定要有一個能用 Tab 進入的項目。
  if (!box.querySelector('[tabindex="0"]')) box.firstChild.tabIndex = 0;
  box.scrollTop = top;
  if (focused) (visible().find((n) => n.dataset.id === focused) || box.firstChild).focus({ preventScroll: true });
}

box.addEventListener('click', (e) => {
  const li = e.target.closest('[role="treeitem"]');
  if (!li || !e.target.closest('.node')) return;
  if (e.target.closest('.twist') && li.hasAttribute('aria-expanded')) toggle(li.dataset.id, li.getAttribute('aria-expanded') !== 'true');
  else tree.open(li.path);
});
box.addEventListener('keydown', (e) => {
  const li = e.target.closest('[role="treeitem"]');
  if (!li || e.altKey || e.ctrlKey || e.metaKey) return;
  const list = visible();
  const i = list.indexOf(li);
  const expanded = li.getAttribute('aria-expanded');
  const go = (n) => { if (n) { for (const x of list) x.tabIndex = x === n ? 0 : -1; n.focus({ preventScroll: true }); reveal(n); } };
  const act = {
    ArrowDown: () => go(list[i + 1]), ArrowUp: () => go(list[i - 1]), Home: () => go(list[0]), End: () => go(list.at(-1)),
    ArrowRight: () => (expanded === 'false' ? toggle(li.dataset.id, true) : go(li.querySelector('[role="treeitem"]'))),
    ArrowLeft: () => (expanded === 'true' ? toggle(li.dataset.id, false) : go(li.parentElement.closest('[role="treeitem"]'))),
    Enter: () => tree.open(li.path), ' ': () => tree.open(li.path),
  }[e.key];
  if (!act) return;
  e.preventDefault();
  e.stopPropagation(); // 空白鍵在別處是播放／暫停
  act();
});
