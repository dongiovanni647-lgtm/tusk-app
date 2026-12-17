// 家族カレンダー(原本) の橋渡しWorker。
//   GET  /private/<PRIVATE_TOKEN>.ics … 仕事（し）以外。iPhoneで購読して家族と共有する用
//   GET  /all/<ALL_TOKEN>.ics         … 仕事＋プライベート。Googleカレンダーで購読する用（リマインド付き）
//   POST /add/<ADD_TOKEN>             … 予定を1件「追加」するだけの書き込み口（更新・削除はできない）
// 設定: UPSTREAM_BASE（変数）、UPSTREAM_KEY / PRIVATE_TOKEN / ALL_TOKEN / ADD_TOKEN（シークレット）
import { buildCalendar } from './ics.js';
import { MAX_BODY, isDuplicate, validateEvent } from './add.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const ROUTE_RE = /^\/(private|all)\/([A-Za-z0-9_-]{20,200})\.ics$/;
const ADD_RE = /^\/add\/([A-Za-z0-9_-]{20,200})$/;
const enc = new TextEncoder();

async function same(a, b) {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const xa = new Uint8Array(x);
  const ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

const text = (body, status, extra = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra } });

const json = (obj, status) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

// 予定の追加。ADD_TOKEN が合っていて、入力が検証を通ったものだけを、UPSTREAM_KEY で原本の POST /api/events に送る。
async function handleAdd(request, env, given) {
  const want = env.ADD_TOKEN;
  const others = [env.PRIVATE_TOKEN, env.ALL_TOKEN];
  // ADD_TOKEN は他の合言葉と別の値でなければならない（フィードのURLを知る人に書き込みを許さない）
  if (typeof want !== 'string' || !TOKEN_RE.test(want) || others.includes(want) || !env.UPSTREAM_BASE || !env.UPSTREAM_KEY) {
    return text('not configured', 503);
  }
  if (!(await same(given, want))) return text('not found', 404);
  if (request.method !== 'POST') return text('method not allowed', 405, { allow: 'POST' });

  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY) return json({ ok: false, error: '大きすぎます' }, 413);
  const raw = await request.text();
  if (enc.encode(raw).length > MAX_BODY) return json({ ok: false, error: '大きすぎます' }, 413);
  let input;
  try {
    input = JSON.parse(raw);
  } catch (e) {
    return json({ ok: false, error: 'JSONとして読めません' }, 400);
  }

  const base = env.UPSTREAM_BASE.replace(/\/+$/, '');
  let data;
  try {
    const res = await fetch(base + '/api/data', { headers: { 'x-key': env.UPSTREAM_KEY }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return json({ ok: false, error: 'upstream error' }, 502);
    data = await res.json();
  } catch (e) {
    return json({ ok: false, error: 'upstream unreachable' }, 502);
  }

  const v = validateEvent(input, data && data.members);
  if (!v.ok) return json({ ok: false, error: v.error }, 400);
  // 再送しても二重に登録しない
  if (isDuplicate(v.value, data && data.events)) return json({ ok: true, duplicate: true, event: v.value }, 200);

  let res;
  try {
    res = await fetch(base + '/api/events', {
      method: 'POST',
      headers: { 'x-key': env.UPSTREAM_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(v.value),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    return json({ ok: false, error: 'upstream unreachable' }, 502);
  }
  // 原本のエラー本文は返さない（内容が分からないため）
  if (!res.ok) return json({ ok: false, error: 'upstream rejected', upstreamStatus: res.status }, 502);
  return json({ ok: true, duplicate: false, event: v.value }, 201);
}

export default {
  async fetch(request, env) {
    const add = ADD_RE.exec(new URL(request.url).pathname);
    if (add) return handleAdd(request, env, add[1]);
    if (request.method !== 'GET' && request.method !== 'HEAD') return text('method not allowed', 405, { allow: 'GET, HEAD' });
    const url = new URL(request.url);
    const m = ROUTE_RE.exec(url.pathname);
    if (!m) return text('not found', 404);
    const kind = m[1];

    const want = kind === 'all' ? env.ALL_TOKEN : env.PRIVATE_TOKEN;
    if (typeof want !== 'string' || !TOKEN_RE.test(want) || !env.UPSTREAM_BASE || !env.UPSTREAM_KEY) {
      return text('not configured', 503);
    }
    if (!(await same(m[2], want))) return text('not found', 404);

    let data;
    try {
      const res = await fetch(env.UPSTREAM_BASE.replace(/\/+$/, '') + '/api/data', {
        headers: { 'x-key': env.UPSTREAM_KEY },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return text('upstream error', 502);
      data = await res.json();
    } catch (e) {
      return text('upstream unreachable', 502);
    }

    const body = buildCalendar(data && data.events, data && data.members, { kind, alarm: kind === 'all' });
    return new Response(request.method === 'HEAD' ? null : body, {
      status: 200,
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'cache-control': 'private, max-age=300',
        'x-robots-tag': 'noindex, nofollow',
        'x-content-type-options': 'nosniff',
        'content-disposition': `inline; filename="family-${kind}.ics"`,
      },
    });
  },
};
