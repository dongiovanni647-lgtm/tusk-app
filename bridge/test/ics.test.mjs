import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, buildCalendar, endOf, esc, fold, isWork, toVevent } from '../src/ics.js';
import bridge from '../src/index.js';

const NOW = new Date('2026-12-15T02:00:00Z');
const members = [{ id: 'm1', name: 'パパ' }, { id: 'm2', name: 'ママ' }];
const ev = (o = {}) => ({ id: 'e1', title: '歯医者', date: '2026-12-20', time: '', endTime: '', who: ['m1'], place: '', memo: '', repeat: '', until: '', ...o });
const unfold = (s) => s.replace(/\r\n /g, '');
const lines = (s) => unfold(s).split('\r\n').filter(Boolean);

test('区分: 先頭が【仕事】なら仕事。途中にあっても仕事ではない', () => {
  assert.equal(isWork('【仕事】会議'), true);
  assert.equal(isWork('  【仕事】会議'), true);
  assert.equal(isWork('[仕事]会議'), true);
  assert.equal(isWork('［仕事］会議'), true);
  assert.equal(isWork('【 仕事 】会議'), true);
  assert.equal(isWork('会議【仕事】'), false);
  assert.equal(isWork('仕事の相談'), false);
  assert.equal(isWork('【仕事以外】'), false);
  assert.equal(isWork(''), false);
  assert.equal(isWork(undefined), false);
});

test('エスケープと日付計算', () => {
  assert.equal(esc('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('折り返し: 75オクテット以内・文字の途中で切らない・戻すと元通り', () => {
  const long = 'DESCRIPTION:' + '日本語のメモ、'.repeat(40) + 'end';
  const folded = fold(long);
  for (const l of folded.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75, l);
  assert.equal(folded.replace(/\r\n /g, ''), long);
  assert.equal(fold('SHORT:x'), 'SHORT:x');
});

test('終了時刻: 省略・同じ・夜をまたぐ', () => {
  assert.deepEqual(endOf('2026-12-20', '09:00', ''), { date: '2026-12-20', time: '10:00' });
  assert.deepEqual(endOf('2026-12-20', '09:00', '09:00'), { date: '2026-12-20', time: '10:00' });
  assert.deepEqual(endOf('2026-12-20', '09:00', '11:30'), { date: '2026-12-20', time: '11:30' });
  assert.deepEqual(endOf('2026-12-20', '23:30', ''), { date: '2026-12-21', time: '00:30' });
  assert.deepEqual(endOf('2026-12-20', '22:00', '06:00'), { date: '2026-12-21', time: '06:00' });
});

test('時刻つき・終日の VEVENT', () => {
  const t = toVevent(ev({ time: '15:30', endTime: '16:30', place: '歯科, 2階', memo: '保険証\nお薬手帳', who: ['m1', 'm2'] }), { names: { m1: 'パパ', m2: 'ママ' }, now: NOW }).join('\n');
  assert.match(t, /DTSTART;TZID=Asia\/Tokyo:20261220T153000/);
  assert.match(t, /DTEND;TZID=Asia\/Tokyo:20261220T163000/);
  assert.match(t, /LOCATION:歯科\\, 2階/);
  assert.match(t, /DESCRIPTION:区分: プライベート\\n対象: パパ、ママ\\n保険証\\nお薬手帳/);
  assert.match(t, /UID:e1@family-ics-bridge/);
  const d = toVevent(ev(), { now: NOW }).join('\n');
  assert.match(d, /DTSTART;VALUE=DATE:20261220/);
  assert.match(d, /DTEND;VALUE=DATE:20261221/);
  assert.doesNotMatch(d, /VALARM/);
});

test('不正な予定は捨てる', () => {
  assert.equal(toVevent(null), null);
  assert.equal(toVevent(ev({ id: 5 })), null);
  assert.equal(toVevent(ev({ title: '  ' })), null);
  assert.equal(toVevent(ev({ date: '2026/12/20' })), null);
  // 時刻が不正なら終日として扱う
  assert.match(toVevent(ev({ time: '25:99' })).join('\n'), /DTSTART;VALUE=DATE/);
});

test('くり返し: 毎日・毎週・毎月・毎年、終了日つきは UTC の UNTIL', () => {
  const r = (o) => toVevent(ev(o), { now: NOW }).find((l) => l.startsWith('RRULE'));
  assert.equal(r({ repeat: 'daily' }), 'RRULE:FREQ=DAILY');
  assert.equal(r({ repeat: 'weekly' }), 'RRULE:FREQ=WEEKLY');
  assert.equal(r({ repeat: 'monthly' }), 'RRULE:FREQ=MONTHLY');
  assert.equal(r({ repeat: 'yearly' }), 'RRULE:FREQ=YEARLY');
  assert.equal(r({ repeat: 'yearly', until: '2030-12-31' }), 'RRULE:FREQ=YEARLY;UNTIL=20301231');
  assert.equal(r({ repeat: 'weekly', time: '10:00', until: '2027-03-31' }), 'RRULE:FREQ=WEEKLY;UNTIL=20270331T145959Z');
  assert.equal(r({ repeat: 'bogus' }), undefined);
  assert.equal(r({}), undefined);
});

test('プライベートのフィードに【仕事】は入らない／全部のフィードには入り、リマインドが付く', () => {
  const events = [
    ev({ id: 'p1', title: '七五三撮影', time: '10:00' }),
    ev({ id: 'w1', title: '【仕事】ケア会議', time: '15:30' }),
    ev({ id: 'w2', title: '【仕事】休日当番' }),
    ev({ id: 'bad', title: 'x', date: 'oops' }),
  ];
  const priv = buildCalendar(events, members, { kind: 'private', now: NOW });
  assert.match(priv, /七五三撮影/);
  assert.doesNotMatch(priv, /ケア会議|休日当番|仕事/);
  assert.doesNotMatch(priv, /VALARM/);
  assert.equal((priv.match(/BEGIN:VEVENT/g) || []).length, 1);

  const all = buildCalendar(events, members, { kind: 'all', alarm: true, now: NOW });
  assert.equal((all.match(/BEGIN:VEVENT/g) || []).length, 3);
  assert.match(all, /CATEGORIES:仕事/);
  assert.match(all, /CATEGORIES:プライベート/);
  assert.match(all, /TRIGGER:-PT30M/);
  assert.match(all, /TRIGGER:PT9H/);
});

test('カレンダー全体の形: CRLF、VTIMEZONE、日付順', () => {
  const out = buildCalendar([ev({ id: 'b', date: '2026-12-22', title: 'B' }), ev({ id: 'a', date: '2026-12-21', title: 'A' })], members, { now: NOW });
  assert.ok(out.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(out.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(out), '改行はすべてCRLF');
  assert.match(out, /BEGIN:VTIMEZONE\r\nTZID:Asia\/Tokyo/);
  assert.ok(out.indexOf('SUMMARY:A') < out.indexOf('SUMMARY:B'));
  assert.match(lines(out).find((l) => l.startsWith('X-WR-CALNAME')), /プライベート/);
  assert.deepEqual(lines(buildCalendar(null, null)).slice(-1), ['END:VCALENDAR']);
});

/* ---------- Worker ---------- */
const PRIV = 'private_token_0123456789_abcdefghij';
const ALL = 'all_token_0123456789_abcdefghijklmn';
const env = { UPSTREAM_BASE: 'https://up.example/', UPSTREAM_KEY: 'upstream_key_value', PRIVATE_TOKEN: PRIV, ALL_TOKEN: ALL };
const upstream = { version: 1, members, events: [ev({ id: 'p1', title: '家族旅行' }), ev({ id: 'w1', title: '【仕事】会議' })] };

async function withFetch(impl, fn) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return impl(url, init); };
  try { await fn(calls); } finally { globalThis.fetch = orig; }
}
const get = (path, e = env, method = 'GET') => bridge.fetch(new Request('https://bridge.example' + path, { method }), e);
const ok = () => new Response(JSON.stringify(upstream), { status: 200 });

test('Worker: 正しい合言葉で取得でき、元のAPIにはキーをヘッダーで送る', async () => {
  await withFetch(ok, async (calls) => {
    const r = await get(`/private/${PRIV}.ics`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/calendar/);
    const body = await r.text();
    assert.match(body, /家族旅行/);
    assert.doesNotMatch(body, /会議/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://up.example/api/data');
    assert.equal(calls[0].init.headers['x-key'], 'upstream_key_value');
    assert.doesNotMatch(calls[0].url, /key=/);
    const a = await (await get(`/all/${ALL}.ics`)).text();
    assert.match(a, /家族旅行/);
    assert.match(a, /会議/);
    assert.match(a, /VALARM/);
  });
});

test('Worker: 合言葉が違う・入れ替え・形式違いは404で、元のAPIを呼ばない', async () => {
  await withFetch(ok, async (calls) => {
    assert.equal((await get(`/private/${ALL}.ics`)).status, 404); // 全部用の合言葉では private は開けない
    assert.equal((await get(`/all/${PRIV}.ics`)).status, 404);
    assert.equal((await get('/private/short.ics')).status, 404);
    assert.equal((await get('/')).status, 404);
    assert.equal((await get(`/private/${PRIV}.txt`)).status, 404);
    assert.equal(calls.length, 0);
  });
});

test('Worker: 設定不足は503、元のAPIの失敗は502（詳細は返さない）', async () => {
  await withFetch(ok, async () => {
    assert.equal((await get(`/private/${PRIV}.ics`, { ...env, UPSTREAM_KEY: '' })).status, 503);
    assert.equal((await get(`/private/${PRIV}.ics`, { ...env, PRIVATE_TOKEN: 'short' })).status, 503);
  });
  await withFetch(() => new Response('boom', { status: 500 }), async () => {
    const r = await get(`/private/${PRIV}.ics`);
    assert.equal(r.status, 502);
    assert.doesNotMatch(await r.text(), /upstream_key_value|boom/);
  });
  await withFetch(() => { throw new Error('network'); }, async () => {
    assert.equal((await get(`/all/${ALL}.ics`)).status, 502);
  });
});

test('Worker: GET/HEAD 以外は405、HEADは本文なし', async () => {
  await withFetch(ok, async () => {
    assert.equal((await get(`/private/${PRIV}.ics`, env, 'POST')).status, 405);
    const h = await get(`/private/${PRIV}.ics`, env, 'HEAD');
    assert.equal(h.status, 200);
    assert.equal(await h.text(), '');
  });
});

/* ---------- かなのしるし（し／ぷ／りょ） ---------- */
import { categoryOf, classify } from '../src/ics.js';

test('しるし: し=仕事、ぷ=プライベート、りょ=両方。無印はプライベート', () => {
  assert.deepEqual(classify('し会議'), { cat: '仕事', title: '会議' });
  assert.deepEqual(classify('し 会議'), { cat: '仕事', title: '会議' });
  assert.deepEqual(classify('し　会議'), { cat: '仕事', title: '会議' });
  assert.deepEqual(classify('し:会議'), { cat: '仕事', title: '会議' });
  assert.deepEqual(classify('し・ケア会議'), { cat: '仕事', title: 'ケア会議' });
  assert.deepEqual(classify('ぷ歯医者'), { cat: 'プライベート', title: '歯医者' });
  assert.deepEqual(classify('りょ 引っ越しの立ち会い'), { cat: '両方', title: '引っ越しの立ち会い' });
  assert.deepEqual(classify('りょ参観日'), { cat: '両方', title: '参観日' });
  assert.deepEqual(classify('七五三撮影'), { cat: 'プライベート', title: '七五三撮影' });
  assert.deepEqual(classify('し ミーティング'), { cat: '仕事', title: 'ミーティング' });
  assert.deepEqual(classify('しミーティング'), { cat: '仕事', title: 'ミーティング' });
});

test('しるし: ひらがなの言葉は誤判定しない（空白で区切れば付けられる）', () => {
  assert.equal(categoryOf('しゅくだい'), 'プライベート');
  assert.equal(categoryOf('しかくい箱'), 'プライベート');
  assert.equal(categoryOf('りょうり教室'), 'プライベート');
  assert.equal(categoryOf('ぷりん買う'), 'プライベート');
  assert.equal(categoryOf('しょうがっこう'), 'プライベート');
  assert.deepEqual(classify('し しごと終わり'), { cat: '仕事', title: 'しごと終わり' });
  assert.deepEqual(classify('りょ りょうり教室'), { cat: '両方', title: 'りょうり教室' });
});

test('しるし: しるしだけ・途中・かっこ形式', () => {
  assert.deepEqual(classify('し'), { cat: 'プライベート', title: 'し' });
  assert.deepEqual(classify('し '), { cat: 'プライベート', title: 'し' });
  assert.equal(categoryOf('会議し'), 'プライベート');
  assert.equal(categoryOf('【仕事】会議'), '仕事');
  assert.equal(categoryOf('[両方]参観'), '両方');
  assert.equal(categoryOf('［プライベート］散歩'), 'プライベート');
  assert.deepEqual(classify(undefined), { cat: 'プライベート', title: '' });
});

test('フィード: しるしは件名から外れ、両方はプライベートにも入る', () => {
  const events = [
    ev({ id: 'a', title: 'し ケア会議', time: '15:00' }),
    ev({ id: 'b', title: 'ぷ 歯医者', time: '10:00' }),
    ev({ id: 'c', title: 'りょ 参観日', time: '09:00' }),
    ev({ id: 'd', title: '七五三' }),
  ];
  const priv = buildCalendar(events, members, { kind: 'private', now: NOW });
  assert.doesNotMatch(priv, /ケア会議/);
  assert.match(priv, /SUMMARY:歯医者/);
  assert.match(priv, /SUMMARY:参観日/);
  assert.match(priv, /SUMMARY:七五三/);
  assert.doesNotMatch(priv, /SUMMARY:ぷ|SUMMARY:りょ/);
  assert.match(priv, /区分: 両方/);
  const all = buildCalendar(events, members, { kind: 'all', alarm: true, now: NOW });
  assert.equal((all.match(/BEGIN:VEVENT/g) || []).length, 4);
  assert.match(all, /SUMMARY:ケア会議/);
  assert.match(all, /CATEGORIES:両方/);
  assert.match(all, /CATEGORIES:仕事/);
  assert.doesNotMatch(all, /SUMMARY:し/);
});
