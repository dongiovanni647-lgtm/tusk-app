// 共通の道具（Cloudflare Pages Functions 用）。ここは onRequest を持たないのでルートにはならない。

export const KEY = 'memos:v1';
export const MAX_POST_ITEMS = 500; // 1回の同期で受け取る最大件数
export const MAX_TOTAL_ITEMS = 5000; // 保存できる最大件数（削除の印を含む）
export const MAX_BODY_BYTES = 1_000_000;
export const TOMBSTONE_MS = 30 * 86400000; // 削除の印を残す期間

const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

// 文字列の長さに依らず同じ時間で比べる（SHA-256にしてから比較）
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const xa = new Uint8Array(x);
  const ya = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i] ^ ya[i];
  return diff === 0;
}

// 認証に通らなければ Response を返す。通れば null。
export async function authorize(request, env) {
  if (!env || !env.MEMOS || typeof env.MEMO_TOKEN !== 'string' || !TOKEN_RE.test(env.MEMO_TOKEN)) {
    return json({ error: 'unbound' }, 503);
  }
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
  if (!m || !(await safeEqual(m[1], env.MEMO_TOKEN))) {
    return json({ error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' });
  }
  return null;
}

export async function readJson(request) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY_BYTES) return { error: json({ error: 'too_large' }, 413) };
  let text;
  try {
    text = await request.text();
  } catch (e) {
    return { error: json({ error: 'bad_request' }, 400) };
  }
  if (text.length > MAX_BODY_BYTES) return { error: json({ error: 'too_large' }, 413) };
  try {
    return { value: JSON.parse(text), text };
  } catch (e) {
    return { error: json({ error: 'bad_json' }, 400), text };
  }
}

const num = (v) => (Number.isFinite(v) && v >= 0 && v <= 8.64e15 ? Math.floor(v) : 0);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// 受け取った1件を、保存してよい形に整える。使えないものは null。
export function sanitize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return null;
  const updatedAt = num(raw.updatedAt);
  if (raw.deleted === true) return { id: raw.id, deleted: true, updatedAt };
  const title = str(raw.title, 500);
  if (!title) return null;
  const done = raw.done === true;
  return {
    id: raw.id,
    title,
    note: str(raw.note, 5000),
    due: typeof raw.due === 'string' && DUE_RE.test(raw.due) ? raw.due : '',
    tag: str(raw.tag, 60),
    done,
    doneAt: done ? num(raw.doneAt) : 0,
    createdAt: num(raw.createdAt),
    updatedAt,
  };
}

// 新しい方（updatedAt が大きい方）を残して合流する。同じなら受け取った方を優先。
export function mergeItems(existing, incoming, now = Date.now()) {
  const map = new Map();
  for (const x of existing) if (x && typeof x.id === 'string') map.set(x.id, x);
  for (const raw of incoming) {
    const rec = sanitize(raw);
    if (!rec) continue;
    const cur = map.get(rec.id);
    if (!cur || rec.updatedAt >= (cur.updatedAt || 0)) map.set(rec.id, rec);
  }
  return [...map.values()].filter((x) => !(x.deleted && now - (x.updatedAt || 0) > TOMBSTONE_MS));
}

export async function loadItems(env) {
  const v = await env.MEMOS.get(KEY, 'json');
  return Array.isArray(v) ? v : [];
}

export async function saveItems(env, items) {
  await env.MEMOS.put(KEY, JSON.stringify(items));
}

export function newId() {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return 'm' + Date.now().toString(36) + [...a].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 8);
}
