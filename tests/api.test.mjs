import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest as memos } from '../functions/api/memos.js';
import { onRequest as add } from '../functions/api/add.js';
import { mergeItems, sanitize } from '../functions/_lib.js';
import { memoryKV } from '../scripts/dev-server.mjs';

const TOKEN = 'test_token_0123456789_abcdefghijklmnop';
const mkEnv = () => ({ MEMOS: memoryKV(), MEMO_TOKEN: TOKEN });
const auth = { authorization: 'Bearer ' + TOKEN };
const call = (fn, env, { method = 'GET', headers = auth, body, path = '/api/memos' } = {}) =>
  fn({ request: new Request('http://x' + path, { method, headers, body }), env });
const post = (fn, env, obj, headers = { ...auth, 'content-type': 'application/json' }, path) =>
  call(fn, env, { method: 'POST', headers, body: JSON.stringify(obj), path });
const item = (o = {}) => ({
  id: 'm1', title: 'テスト', note: '', due: '', tag: '', done: false, doneAt: 0, createdAt: 1000, updatedAt: 2000, ...o,
});

test('合言葉が未設定なら 503', async () => {
  const r = await call(memos, { MEMOS: memoryKV() });
  assert.equal(r.status, 503);
  const r2 = await call(memos, { MEMOS: memoryKV(), MEMO_TOKEN: 'short' });
  assert.equal(r2.status, 503);
});

test('KVが未接続なら 503', async () => {
  assert.equal((await call(memos, { MEMO_TOKEN: TOKEN })).status, 503);
});

test('合言葉なし・違い・形式違いは 401', async () => {
  const env = mkEnv();
  assert.equal((await call(memos, env, { headers: {} })).status, 401);
  assert.equal((await call(memos, env, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call(memos, env, { headers: { authorization: TOKEN } })).status, 401);
  assert.equal((await call(memos, env, { headers: { authorization: 'Bearer ' + TOKEN + 'x' } })).status, 401);
});

test('最初のGETは空の一覧', async () => {
  const r = await call(memos, mkEnv());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { items: [] });
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('POSTで追加し、全体を返す', async () => {
  const env = mkEnv();
  const r = await post(memos, env, { items: [item()] });
  assert.equal(r.status, 200);
  const { items } = await r.json();
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'テスト');
  const g = await (await call(memos, env)).json();
  assert.deepEqual(g.items, items);
});

test('古い updatedAt は新しい内容を上書きしない／同じか新しければ上書きする', async () => {
  const env = mkEnv();
  await post(memos, env, { items: [item({ title: '新しい', updatedAt: 5000 })] });
  let { items } = await (await post(memos, env, { items: [item({ title: '古い', updatedAt: 4000 })] })).json();
  assert.equal(items[0].title, '新しい');
  ({ items } = await (await post(memos, env, { items: [item({ title: '同時刻', updatedAt: 5000 })] })).json());
  assert.equal(items[0].title, '同時刻');
  ({ items } = await (await post(memos, env, { items: [item({ title: 'さらに新しい', updatedAt: 6000 })] })).json());
  assert.equal(items[0].title, 'さらに新しい');
});

test('削除の印は他端末へ伝わる', async () => {
  const env = mkEnv();
  const t = Date.now();
  await post(memos, env, { items: [item({ updatedAt: t - 1000 })] });
  const r = await post(memos, env, { items: [{ id: 'm1', deleted: true, updatedAt: t }] });
  const { items } = await r.json();
  assert.deepEqual(items, [{ id: 'm1', deleted: true, updatedAt: t }]);
  // 削除の印より古い更新が後から届いても、復活しない
  const late = await post(memos, env, { items: [item({ updatedAt: t - 500 })] });
  assert.deepEqual((await late.json()).items, [{ id: 'm1', deleted: true, updatedAt: t }]);
});

test('30日より古い削除の印は消える', () => {
  const now = 100 * 86400000;
  const out = mergeItems(
    [{ id: 'old', deleted: true, updatedAt: now - 31 * 86400000 }, { id: 'new', deleted: true, updatedAt: now - 29 * 86400000 }],
    [], now);
  assert.deepEqual(out.map((x) => x.id), ['new']);
});

test('sanitize: 文字数の上限・空白除去・不正な期限・不正なid', () => {
  assert.equal(sanitize({ id: 'bad id!', title: 'x', updatedAt: 1 }), null);
  assert.equal(sanitize({ id: 'a', title: '   ', updatedAt: 1 }), null);
  assert.equal(sanitize({ id: 'a', updatedAt: 1 }), null);
  assert.equal(sanitize(null), null);
  const r = sanitize({ id: 'a', title: '  ' + 'あ'.repeat(600) + '  ', note: 'n'.repeat(6000), due: '2026/12/20', tag: 't'.repeat(100), done: 'yes', updatedAt: -5 });
  assert.equal(r.title.length, 500);
  assert.equal(r.note.length, 5000);
  assert.equal(r.tag.length, 60);
  assert.equal(r.due, '');
  assert.equal(r.done, false);
  assert.equal(r.updatedAt, 0);
  assert.equal(sanitize({ id: 'a', title: 'x', due: '2026-12-20', done: true, doneAt: 77, updatedAt: 1 }).doneAt, 77);
  assert.equal(sanitize({ id: 'a', title: 'x', done: false, doneAt: 77, updatedAt: 1 }).doneAt, 0);
});

test('不正な1件が混じっても、残りは保存される', async () => {
  const env = mkEnv();
  const r = await post(memos, env, { items: [item(), { id: '??', title: 'x' }, 'str', null, item({ id: 'm2' })] });
  const { items } = await r.json();
  assert.deepEqual(items.map((x) => x.id).sort(), ['m1', 'm2']);
});

test('items が無い・JSONでない・多すぎるときはエラー', async () => {
  const env = mkEnv();
  assert.equal((await post(memos, env, {})).status, 400);
  assert.equal((await post(memos, env, { items: 'x' })).status, 400);
  const bad = await call(memos, env, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
  const many = Array.from({ length: 501 }, (_, i) => item({ id: 'm' + i }));
  assert.equal((await post(memos, env, { items: many })).status, 413);
  const ok = Array.from({ length: 500 }, (_, i) => item({ id: 'm' + i }));
  assert.equal((await post(memos, env, { items: ok })).status, 200);
});

test('GET/POST以外は 405', async () => {
  const r = await call(memos, mkEnv(), { method: 'DELETE' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('allow'), 'GET, POST');
});

test('/api/add: タイトルだけで追加できる（ショートカット用）', async () => {
  const env = mkEnv();
  const r = await post(add, env, { title: '牛乳を買う' }, { ...auth, 'content-type': 'application/json' }, '/api/add');
  assert.equal(r.status, 201);
  const { id } = await r.json();
  const { items } = await (await call(memos, env)).json();
  assert.equal(items.length, 1);
  assert.equal(items[0].id, id);
  assert.equal(items[0].title, '牛乳を買う');
  assert.equal(items[0].done, false);
  assert.ok(items[0].createdAt > 0 && items[0].updatedAt >= items[0].createdAt);
});

test('/api/add: 期限・分類つき、text/plain、エラー', async () => {
  const env = mkEnv();
  const j = { ...auth, 'content-type': 'application/json' };
  const r = await post(add, env, { title: '提出', due: '2026-12-20', tag: '仕事', note: 'メモ' }, j, '/api/add');
  assert.equal(r.status, 201);
  const t = await call(add, env, { method: 'POST', headers: { ...auth, 'content-type': 'text/plain' }, body: '声で追加', path: '/api/add' });
  assert.equal(t.status, 201);
  const { items } = await (await call(memos, env)).json();
  const byTitle = Object.fromEntries(items.map((x) => [x.title, x]));
  assert.equal(byTitle['提出'].due, '2026-12-20');
  assert.equal(byTitle['提出'].tag, '仕事');
  assert.ok(byTitle['声で追加']);
  assert.equal((await post(add, env, { title: '  ' }, j, '/api/add')).status, 400);
  assert.equal((await post(add, env, { note: 'x' }, j, '/api/add')).status, 400);
  assert.equal((await call(add, env, { method: 'GET', path: '/api/add' })).status, 405);
  assert.equal((await call(add, env, { method: 'POST', headers: {}, body: '{}', path: '/api/add' })).status, 401);
});
