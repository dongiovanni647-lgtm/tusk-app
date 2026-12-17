import test from 'node:test';
import assert from 'node:assert/strict';
import bridge from '../src/index.js';
import { validDate, validateEvent } from '../src/add.js';

const ADD = 'add_token_0123456789_abcdefghijklmnop';
const PRIV = 'private_token_0123456789_abcdefghij';
const ALL = 'all_token_0123456789_abcdefghijklmn';
const KEY = 'upstream_key_value';
const env = { UPSTREAM_BASE: 'https://up.example/', UPSTREAM_KEY: KEY, PRIVATE_TOKEN: PRIV, ALL_TOKEN: ALL, ADD_TOKEN: ADD };
const members = [{ id: 'm1', name: 'パパ' }, { id: 'm2', name: 'ママ' }, { id: 'm3', name: 'ゆう' }, { id: 'm4', name: 'ゆう' }];
const existing = [{ id: 'e1', title: '歯医者', date: '2026-12-20', time: '10:00', endTime: '' }];

// 原本の代わり。GET /api/data と POST /api/events だけを受ける。受けた呼び出しを記録する。
async function withUpstream(fn, { onEvents } = {}) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method || 'GET', path: u.pathname, headers: init.headers || {}, body: init.body });
    if (u.pathname === '/api/data') return new Response(JSON.stringify({ members, events: existing }), { status: 200 });
    if (u.pathname === '/api/events' && init.method === 'POST') return onEvents ? onEvents() : new Response('{"ok":true}', { status: 200 });
    return new Response('nope', { status: 404 });
  };
  try { await fn(calls); } finally { globalThis.fetch = orig; }
}
const post = (body, { token = ADD, e = env, method = 'POST', raw } = {}) =>
  bridge.fetch(new Request(`https://bridge.example/add/${token}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : raw ?? JSON.stringify(body) }), e);
const good = { title: '七五三の撮影', date: '2026-12-25', time: '10:00', endTime: '11:00', place: '写真館', memo: '着物を持参', who: ['パパ', 'm2'] };

test('入力検証: 正しい予定を通し、whoはidにそろえる', () => {
  const r = validateEvent(good, members);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { title: '七五三の撮影', place: '写真館', memo: '着物を持参', date: '2026-12-25', time: '10:00', endTime: '11:00', repeat: '', until: '', who: ['m1', 'm2'] });
  assert.deepEqual(validateEvent({ title: 'x', date: '2026-12-25' }, members).value.who, []);
});

test('入力検証: 日付・時刻・くり返し・項目名', () => {
  assert.equal(validDate('2026-02-29'), false);
  assert.equal(validDate('2028-02-29'), true);
  assert.equal(validDate('1999-12-31'), false);
  assert.equal(validDate('2026-1-5'), false);
  const bad = (o) => validateEvent({ title: 'x', date: '2026-12-25', ...o }, members);
  for (const o of [{ date: '2026-13-01' }, { time: '24:00' }, { time: '9:00' }, { endTime: '11:00' }, { repeat: 'hourly' }, { until: '2027-01-01' }, { repeat: 'weekly', until: '2026-12-01' }, { who: 'パパ' }, { who: ['ぱぱ'] }, { who: ['ゆう'] }, { title: '   ' }, { title: 'a'.repeat(101) }, { memo: 'a'.repeat(501) }, { title: 'a\nb' }, { place: 'a\u0000b' }, { memo: 'a\u202Eb' }, { title: 5 }]) {
    assert.equal(bad(o).ok, false, JSON.stringify(o).slice(0, 60));
  }
  for (const k of ['id', 'createdBy', 'updatedBy', 'done', '__proto__x']) assert.equal(bad({ [k]: 'x' }).ok, false, k);
  for (const v of [null, [], 'text', 5]) assert.equal(validateEvent(v, members).ok, false);
  assert.equal(bad({ repeat: 'weekly', until: '2027-03-31' }).ok, true);
  assert.equal(bad({ memo: '1行目\r\n2行目' }).value.memo, '1行目\n2行目');
});

test('追加: 原本には POST /api/events だけを、合言葉をヘッダーで送る', async () => {
  await withUpstream(async (calls) => {
    const r = await post(good);
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.duplicate, false);
    assert.doesNotMatch(JSON.stringify(body), new RegExp(KEY));
    const writes = calls.filter((c) => c.method !== 'GET');
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'POST');
    assert.equal(writes[0].path, '/api/events');
    assert.equal(writes[0].headers['x-key'], KEY);
    assert.deepEqual(JSON.parse(writes[0].body), body.event);
    assert.deepEqual(JSON.parse(writes[0].body).who, ['m1', 'm2']);
    assert.ok(!calls.some((c) => c.method === 'PUT' || c.method === 'DELETE'));
  });
});

test('追加: 同じ予定の再送は二重に登録しない', async () => {
  await withUpstream(async (calls) => {
    const r = await post({ title: '歯医者', date: '2026-12-20', time: '10:00' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).duplicate, true);
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  });
});

test('認証: 合言葉違いは404で原本を呼ばない／他の合言葉では書き込めない', async () => {
  await withUpstream(async (calls) => {
    assert.equal((await post(good, { token: PRIV })).status, 404);
    assert.equal((await post(good, { token: ALL })).status, 404);
    assert.equal((await post(good, { token: 'x'.repeat(30) })).status, 404);
    assert.equal(calls.length, 0);
    // フィードの合言葉と同じ値を ADD_TOKEN にすると設定ミスとして止める
    assert.equal((await post(good, { token: PRIV, e: { ...env, ADD_TOKEN: PRIV } })).status, 503);
    assert.equal((await post(good, { e: { ...env, ADD_TOKEN: ALL } })).status, 503);
    // 未設定・短すぎる
    assert.equal((await post(good, { e: { ...env, ADD_TOKEN: undefined } })).status, 503);
    assert.equal((await post(good, { e: { ...env, ADD_TOKEN: 'short' } })).status, 503);
    assert.equal((await post(good, { e: { ...env, UPSTREAM_KEY: '' } })).status, 503);
    assert.equal(calls.length, 0);
  });
});

test('メソッド・本文: POST以外は405、壊れたJSONは400、大きすぎは413', async () => {
  await withUpstream(async (calls) => {
    assert.equal((await post(null, { method: 'GET' })).status, 405);
    assert.equal((await post(null, { method: 'PUT', raw: '{}' })).status, 405);
    assert.equal((await post(null, { method: 'DELETE', raw: '{}' })).status, 405);
    assert.equal((await post(null, { raw: '{oops' })).status, 400);
    assert.equal((await post(null, { raw: JSON.stringify({ title: 'x'.repeat(5000), date: '2026-12-25' }) })).status, 413);
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  });
});

test('エラー: 検証に通らない入力は400で、書き込まない。原本の失敗は502', async () => {
  await withUpstream(async (calls) => {
    const r = await post({ ...good, id: 'e1' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /id/);
    assert.equal((await post({ ...good, who: ['だれか'] })).status, 400);
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  });
  await withUpstream(async () => {
    const r = await post(good);
    assert.equal(r.status, 502);
    const t = await r.text();
    assert.doesNotMatch(t, new RegExp(KEY));
    assert.doesNotMatch(t, /secret-detail/);
  }, { onEvents: () => new Response('secret-detail', { status: 500 }) });
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network'); };
  try { assert.equal((await post(good)).status, 502); } finally { globalThis.fetch = orig; }
});

test('フィードの合言葉では、これまでどおりICSが取れる（追加の口が既存の動作を壊していない）', async () => {
  await withUpstream(async () => {
    const r = await bridge.fetch(new Request(`https://bridge.example/private/${PRIV}.ics`), env);
    assert.equal(r.status, 200);
    assert.equal((await bridge.fetch(new Request(`https://bridge.example/private/${PRIV}.ics`, { method: 'POST' }), env)).status, 405);
  });
});
