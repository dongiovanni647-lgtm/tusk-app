// GET  /api/memos        … 全メモを返す
// POST /api/memos        … {items:[...]} を合流させ、全メモを返す
import { MAX_POST_ITEMS, MAX_TOTAL_ITEMS, authorize, json, loadItems, mergeItems, readJson, saveItems } from '../_lib.js';

export async function onRequest({ request, env }) {
  const denied = await authorize(request, env);
  if (denied) return denied;

  if (request.method === 'GET') {
    return json({ items: await loadItems(env) });
  }

  if (request.method === 'POST') {
    const { value, error } = await readJson(request);
    if (error) return error;
    const incoming = value && Array.isArray(value.items) ? value.items : null;
    if (!incoming) return json({ error: 'items_required' }, 400);
    if (incoming.length > MAX_POST_ITEMS) return json({ error: 'too_many_items' }, 413);

    const merged = mergeItems(await loadItems(env), incoming);
    if (merged.length > MAX_TOTAL_ITEMS) return json({ error: 'storage_full' }, 413);
    await saveItems(env, merged);
    return json({ items: merged });
  }

  return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
}
