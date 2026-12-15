// POST /api/add … 1件だけ追加する（iPhoneのショートカット／Siri用）
//   本文: {"title":"牛乳を買う","note":"","due":"2026-12-20","tag":"買い物"}
//   title だけでも可。Content-Type が text/plain なら本文をそのままタイトルにする。
import { MAX_TOTAL_ITEMS, authorize, json, loadItems, mergeItems, newId, readJson, saveItems } from '../_lib.js';

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
  const denied = await authorize(request, env);
  if (denied) return denied;

  const { value, error, text } = await readJson(request);
  let input = value;
  if (error) {
    const type = request.headers.get('content-type') || '';
    if (!type.startsWith('text/plain') || !text || !text.trim()) return error;
    input = { title: text };
  }
  if (!input || typeof input !== 'object' || typeof input.title !== 'string' || !input.title.trim()) {
    return json({ error: 'title_required' }, 400);
  }

  const now = Date.now();
  const rec = {
    id: newId(),
    title: input.title,
    note: input.note,
    due: input.due,
    tag: input.tag,
    done: false,
    doneAt: 0,
    createdAt: now,
    updatedAt: now,
  };
  const merged = mergeItems(await loadItems(env), [rec], now);
  if (merged.length > MAX_TOTAL_ITEMS) return json({ error: 'storage_full' }, 413);
  await saveItems(env, merged);
  return json({ ok: true, id: rec.id }, 201);
}
