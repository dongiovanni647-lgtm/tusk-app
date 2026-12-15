// 家族カレンダー(原本) → ICSフィード の橋渡しWorker。読み取り専用。
//   GET /private/<PRIVATE_TOKEN>.ics … 【仕事】以外。iPhoneで購読して家族と共有する用
//   GET /all/<ALL_TOKEN>.ics         … 仕事＋プライベート。Googleカレンダーで購読する用（リマインド付き）
// 設定: UPSTREAM_BASE（変数）、UPSTREAM_KEY / PRIVATE_TOKEN / ALL_TOKEN（シークレット）
import { buildCalendar } from './ics.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const ROUTE_RE = /^\/(private|all)\/([A-Za-z0-9_-]{20,200})\.ics$/;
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

export default {
  async fetch(request, env) {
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
