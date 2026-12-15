(() => {
  'use strict';

  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const $ = (id) => document.getElementById(id);
  const CHECK =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const NO_TAG = 'メモ';
  const LS_ITEMS = 'yarukoto-memo-v2';
  const LS_TOKEN = 'yarukoto-memo-token';
  const LS_TAB = 'yarukoto-memo-tab';
  const LS_ACK = 'yarukoto-memo-ack';
  const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
  const TOMBSTONE_MS = 30 * 86400000;

  // all: この端末に保存している全メモ（削除の印を含む）。_d は「まだサーバーへ送っていない」印。
  let all = [];
  let items = []; // all から削除済みを除いたもの
  let showDone = false;
  let tab = '*';
  let editingId = null;
  let armedDelete = null;
  let armedClear = null;
  let toastTimer = null;
  let syncState = 'off';
  let lastSync = null;
  let syncing = false;
  let syncAgain = false;

  /* ---------- 小さな道具 ---------- */
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 保存できない環境では画面を開いている間だけ有効 */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* noop */ } },
  };
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const c of kids) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(c));
    }
    return el;
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const startOfToday = () => { const t = new Date(); t.setHours(0, 0, 0, 0); return t; };
  const daysUntil = (s) => Math.round((parseYmd(s) - startOfToday()) / 86400000);
  const fmtDue = (s) => { const d = parseYmd(s); return (d.getMonth() + 1) + '/' + d.getDate() + '(' + WD[d.getDay()] + ')'; };
  const relDue = (s) => {
    const n = daysUntil(s);
    if (n < 0) return Math.abs(n) + '日超過';
    if (n === 0) return '今日';
    if (n === 1) return '明日';
    return 'あと' + n + '日';
  };
  const newId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const toast = (msg) => {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  };
  const tagOf = (it) => (it.tag || '').trim() || NO_TAG;
  const scopeItems = () => (tab === '*' ? items : items.filter((i) => tagOf(i) === tab));
  const currentTag = () => (tab === '*' || tab === NO_TAG ? '' : tab);
  const getToken = () => store.get(LS_TOKEN) || '';

  /* ---------- データ（端末に保存＋同期） ---------- */
  function loadLocal() {
    try { all = JSON.parse(store.get(LS_ITEMS) || '[]'); } catch (e) { all = []; }
    if (!Array.isArray(all)) all = [];
    refreshItems();
  }
  function persist() { store.set(LS_ITEMS, JSON.stringify(all)); }
  function refreshItems() {
    items = all.filter((x) => x && !x.deleted && typeof x.title === 'string');
  }
  function upsert(rec) {
    const i = all.findIndex((x) => x.id === rec.id);
    const prev = i >= 0 ? all[i].updatedAt || 0 : 0;
    rec.updatedAt = Math.max(Date.now(), prev + 1);
    rec._d = true;
    if (i >= 0) all[i] = rec; else all.push(rec);
    persist();
    refreshItems();
    render();
    sync();
  }
  const find = (id) => all.find((x) => x.id === id && !x.deleted);
  function put(id, data) {
    const old = find(id);
    upsert(Object.assign({}, data, { id, createdAt: old ? old.createdAt : data.createdAt || Date.now() }));
  }
  function patch(id, data) {
    const old = find(id);
    if (old) upsert(Object.assign({}, old, data));
  }
  function remove(id) { upsert({ id, deleted: true }); }
  const strip = (x) => { const c = Object.assign({}, x); delete c._d; return c; };

  // サーバーの内容を取り込む。同じidは updatedAt が新しい方を残す。
  function mergeRemote(remote) {
    const map = new Map(all.map((x) => [x.id, x]));
    const seen = new Set();
    remote.forEach((r) => {
      if (!r || typeof r.id !== 'string') return;
      seen.add(r.id);
      const l = map.get(r.id);
      if (!l || (r.updatedAt || 0) >= (l.updatedAt || 0)) map.set(r.id, Object.assign({}, r));
    });
    // サーバーに無い（初期化された等）のに端末にある分は、次の同期で送り直す
    map.forEach((x) => { if (!seen.has(x.id) && !x.deleted) x._d = true; });
    all = [...map.values()].filter((x) => !(x.deleted && Date.now() - (x.updatedAt || 0) > TOMBSTONE_MS));
    persist();
    refreshItems();
  }

  function setStatus(s) { syncState = s; renderFoot(); }

  async function sync() {
    const token = getToken();
    if (!token) { setStatus('off'); return; }
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    setStatus('busy');
    try {
      const dirty = all.filter((x) => x._d).map(strip);
      const opts = { cache: 'no-store', headers: { authorization: 'Bearer ' + token } };
      if (dirty.length) {
        opts.method = 'POST';
        opts.headers['content-type'] = 'application/json';
        opts.body = JSON.stringify({ items: dirty });
      }
      const res = await fetch('/api/memos', opts);
      if (res.status === 401) { setStatus('auth'); return; }
      if (res.status === 503) { setStatus('unbound'); return; }
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      mergeRemote(Array.isArray(data.items) ? data.items : []);
      lastSync = new Date();
      setStatus('ok');
      render();
    } catch (e) {
      setStatus('error');
    } finally {
      syncing = false;
      if (syncAgain) { syncAgain = false; sync(); }
    }
  }

  /* ---------- 画面 ---------- */
  const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);

  // タブの並びは「その分類を初めて使った順」。期限が変わってもタブは入れ替わらない。
  function tabList() {
    const first = new Map();
    items.forEach((it) => {
      const k = tagOf(it), c = it.createdAt || 0;
      if (!first.has(k) || c < first.get(k)) first.set(k, c);
    });
    return [...first.keys()].sort((a, b) => {
      if (a === NO_TAG) return 1;
      if (b === NO_TAG) return -1;
      return first.get(a) - first.get(b) || a.localeCompare(b, 'ja');
    });
  }

  function setTab(k) {
    tab = k;
    store.set(LS_TAB, k);
    render();
  }

  function renderTabs(tags) {
    const bar = $('tabs');
    bar.textContent = '';
    if (!items.length) { bar.hidden = true; return; }
    bar.hidden = false;
    let active = null;
    ['*'].concat(tags).forEach((k) => {
      const on = k === tab;
      const n = items.filter((i) => !i.done && (k === '*' || tagOf(i) === k)).length;
      const b = h('button', {
        class: 'tab', type: 'button', role: 'tab', 'aria-selected': String(on),
        onclick: () => setTab(k),
      }, k === '*' ? 'すべて' : k, h('span', { class: 'c' }, String(n)));
      bar.append(b);
      if (on) active = b;
    });
    if (active) bar.scrollLeft = Math.max(0, active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2);
  }

  function renderHeader() {
    const t = new Date();
    $('today').textContent = (t.getMonth() + 1) + '/' + t.getDate() + '(' + WD[t.getDay()] + ')';
    const s = $('summary');
    s.textContent = '';
    const scope = scopeItems();
    const open = scope.filter((i) => !i.done);
    const soon = open.filter((i) => i.due && daysUntil(i.due) <= 7).length;
    if (!open.length) {
      s.append(scope.length ? (tab === '*' ? 'すべて完了しました' : 'この分類は完了しました') : '');
      return;
    }
    s.append('未完了 ', h('b', null, open.length + '件'));
    if (soon) s.append(' ・ ', h('span', { class: 'hot' }, '1週間以内に期限 ' + soon + '件'));
  }

  function renderFoot() {
    const st = $('sync-text');
    const token = getToken();
    st.className = 'st';
    const hhmm = lastSync ? pad(lastSync.getHours()) + ':' + pad(lastSync.getMinutes()) : '';
    const text = {
      off: '同期なし（この端末だけに保存）',
      busy: '同期中…',
      ok: '同期済み ' + hhmm,
      error: '同期できませんでした（あとで自動でやり直します）',
      auth: '合言葉が合いません。「同期の設定」を確認してください',
      unbound: 'サーバーの準備中です',
    }[syncState] || '';
    st.textContent = text;
    if (syncState === 'ok') st.classList.add('ok');
    if (syncState === 'error' || syncState === 'auth') st.classList.add('bad');
    $('btn-refresh').hidden = !token;
  }

  function pill(it) {
    if (!it.due) return null;
    const n = daysUntil(it.due);
    const cls = 'pill' + (it.done ? '' : n < 0 ? ' over' : n <= 7 ? ' warn' : '');
    return h('span', { class: cls }, fmtDue(it.due) + (it.done ? '' : ' ・ ' + relDue(it.due)));
  }

  function row(it) {
    const dot = h('span', { class: 'dot' });
    dot.innerHTML = CHECK;
    const chk = h('button', {
      class: 'chk', type: 'button',
      'aria-label': it.done ? '「' + it.title + '」を未完了に戻す' : '「' + it.title + '」を完了にする',
      onclick: () => toggle(it),
    }, dot);
    const body = h('button', { class: 'body', type: 'button', onclick: () => openEditor(it.id) },
      h('span', { class: 't' }, it.title),
      it.note ? h('span', { class: 'nt' }, it.note) : null,
      pill(it));
    return h('li', { class: 'item' + (it.done ? ' is-done' : '') }, chk, body);
  }

  function renderDone(done) {
    const wrap = h('section', { class: 'group done-group' });
    const toggleBtn = h('button', {
      class: 'link', type: 'button', 'aria-expanded': String(showDone),
      onclick: () => { showDone = !showDone; render(); },
    }, '完了 ' + done.length + '件 ' + (showDone ? '▲' : '▼'));
    const bar = h('div', { class: 'done-bar' }, toggleBtn);
    if (showDone) {
      const clr = h('button', {
        class: 'link' + (armedClear ? ' armed' : ''), type: 'button',
        onclick: () => {
          if (!armedClear) {
            armedClear = setTimeout(() => { armedClear = null; render(); }, 3000);
            render();
            return;
          }
          clearTimeout(armedClear);
          armedClear = null;
          done.forEach((d) => remove(d.id));
          toast('完了したメモを消しました');
        },
      }, armedClear ? 'もう一度押すと全部消します' : '完了を全部消す');
      bar.append(clr);
    }
    wrap.append(bar);
    if (showDone) {
      const ul = h('ul', { class: 'card' });
      done.slice().sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).forEach((d) => ul.append(row(d)));
      wrap.append(ul);
    }
    return wrap;
  }

  function render() {
    const tags = tabList();
    if (tab !== '*' && !tags.includes(tab)) tab = '*';
    $('quick').placeholder = currentTag() ? '「' + currentTag() + '」に追加' : 'やることを入力';
    renderHeader();
    renderTabs(tags);
    renderFoot();
    const main = $('main');
    main.textContent = '';
    const scope = scopeItems();
    const open = scope.filter((i) => !i.done);
    const done = scope.filter((i) => i.done);
    if (!open.length && !done.length) {
      main.append(h('div', { class: 'state' },
        h('strong', null, 'まだメモがありません'),
        '下の入力欄に書いて「追加」を押すと、ここに並びます。期限や詳しいメモは「詳細」から入れられます。'));
      return;
    }
    if (!open.length) main.append(h('div', { class: 'state slim' }, '未完了のメモはありません'));
    const groups = new Map();
    open.forEach((it) => {
      const k = tagOf(it);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    });
    // 分類は「いちばん早い期限」が近い順。「メモ」（分類なし）は最後。
    const firstDue = (list) => list.reduce((m, i) => (i.due && i.due < m ? i.due : m), '9999-99-99');
    const order = [...groups.keys()].sort((a, b) => {
      if (a === NO_TAG) return 1;
      if (b === NO_TAG) return -1;
      const da = firstDue(groups.get(a)), db = firstDue(groups.get(b));
      return da < db ? -1 : da > db ? 1 : a.localeCompare(b, 'ja');
    });
    order.forEach((k) => {
      const list = groups.get(k).sort(byCreated);
      const ul = h('ul', { class: 'card' });
      list.forEach((it) => ul.append(row(it)));
      main.append(h('section', { class: 'group' },
        tab === '*' ? h('h2', { class: 'group-head' }, k, h('span', { class: 'n' }, list.length + '件')) : null,
        ul));
    });
    if (done.length) main.append(renderDone(done));
  }

  /* ---------- 操作 ---------- */
  function toggle(it) {
    const now = !it.done;
    patch(it.id, { done: now, doneAt: now ? Date.now() : 0 });
    if (now) toast('完了にしました');
  }

  function quickAdd(title) {
    const tag = currentTag();
    put(newId(), { title, note: '', due: '', tag, done: false, doneAt: 0, createdAt: Date.now() });
    toast(tag ? '「' + tag + '」に追加しました' : '追加しました');
  }

  /* ---------- メモの編集シート ---------- */
  function renderTagChips() {
    const box = $('tag-chips');
    box.textContent = '';
    const tags = [...new Set(items.map((i) => (i.tag || '').trim()).filter(Boolean))];
    const cur = $('f-tag').value.trim();
    tags.forEach((t) => {
      box.append(h('button', {
        class: 'chip', type: 'button', 'aria-pressed': String(t === cur),
        onclick: () => { $('f-tag').value = t === $('f-tag').value.trim() ? '' : t; renderTagChips(); },
      }, t));
    });
  }

  function openEditor(id, prefill) {
    const it = id ? find(id) : null;
    editingId = it ? it.id : null;
    $('sheet-title').textContent = it ? 'メモを編集' : '新しいメモ';
    $('f-title').value = it ? it.title : prefill || '';
    $('f-note').value = it ? it.note || '' : '';
    $('f-due').value = it ? it.due || '' : '';
    $('f-tag').value = it ? it.tag || '' : currentTag();
    $('btn-delete').hidden = !it;
    resetDelete();
    renderTagChips();
    $('sheet').hidden = false;
    document.documentElement.classList.add('lock');
    if (!it) $('f-title').focus();
  }

  function closeEditor() {
    $('sheet').hidden = true;
    document.documentElement.classList.remove('lock');
    editingId = null;
    resetDelete();
  }

  function resetDelete() {
    if (armedDelete) clearTimeout(armedDelete);
    armedDelete = null;
    const b = $('btn-delete');
    b.classList.remove('armed');
    b.textContent = '削除';
  }

  function saveEditor() {
    const title = $('f-title').value.trim();
    if (!title) { $('f-title').focus(); toast('タイトルを入力してください'); return; }
    const it = editingId ? find(editingId) : null;
    put(it ? it.id : newId(), {
      title,
      note: $('f-note').value.trim(),
      due: $('f-due').value || '',
      tag: $('f-tag').value.trim(),
      done: it ? !!it.done : false,
      doneAt: it ? it.doneAt || 0 : 0,
      createdAt: it ? it.createdAt || Date.now() : Date.now(),
    });
    closeEditor();
    toast('保存しました');
  }

  /* ---------- 同期の設定シート ---------- */
  function openCfg() {
    const on = !!getToken();
    $('cfg-help').textContent = on
      ? '同期は設定済みです。解除しても、この端末のメモは消えません。'
      : '管理画面（READMEの手順）で作った「合言葉」を貼り付けてください。「合言葉つきのリンク」を開くと、自動で設定されます。';
    $('f-key').value = '';
    $('voice').hidden = !on;
    $('cfg-off').hidden = !on;
    $('cfg').hidden = false;
    document.documentElement.classList.add('lock');
  }
  function closeCfg() {
    $('cfg').hidden = true;
    document.documentElement.classList.remove('lock');
  }

  /* ---------- 配線 ---------- */
  $('addbar').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('quick').value.trim();
    if (!v) { $('quick').focus(); return; }
    quickAdd(v);
    $('quick').value = '';
  });
  $('btn-detail').addEventListener('click', () => {
    const v = $('quick').value.trim();
    $('quick').value = '';
    openEditor(null, v);
  });
  $('editor').addEventListener('submit', (e) => { e.preventDefault(); saveEditor(); });
  $('btn-cancel').addEventListener('click', closeEditor);
  $('scrim').addEventListener('click', closeEditor);
  $('f-tag').addEventListener('input', renderTagChips);
  $('btn-delete').addEventListener('click', () => {
    if (!editingId) return;
    if (!armedDelete) {
      const b = $('btn-delete');
      b.classList.add('armed');
      b.textContent = 'もう一度押すと削除';
      armedDelete = setTimeout(resetDelete, 3000);
      return;
    }
    remove(editingId);
    closeEditor();
    toast('削除しました');
  });
  document.querySelectorAll('[data-days]').forEach((b) => {
    b.addEventListener('click', () => {
      const v = b.getAttribute('data-days');
      if (v === 'clear') { $('f-due').value = ''; return; }
      const d = startOfToday();
      d.setDate(d.getDate() + Number(v));
      $('f-due').value = ymd(d);
    });
  });

  $('btn-cfg').addEventListener('click', openCfg);
  $('cfg-close').addEventListener('click', closeCfg);
  $('cfg-scrim').addEventListener('click', closeCfg);
  $('cfg-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const k = $('f-key').value.trim();
    if (!TOKEN_RE.test(k)) { toast('合言葉の形式が違います'); return; }
    store.set(LS_TOKEN, k);
    closeCfg();
    toast('同期を設定しました');
    sync();
  });
  $('cfg-off').addEventListener('click', () => {
    store.del(LS_TOKEN);
    closeCfg();
    setStatus('off');
    toast('同期を解除しました');
  });
  $('btn-refresh').addEventListener('click', () => { sync(); });

  // ショートカットに貼る値をコピーする（合言葉そのものは画面に出さない）
  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
      return;
    } catch (e) { /* 古い表示環境では下の方法で試す */ }
    const t = h('textarea', { readonly: 'readonly', class: 'offscreen' });
    t.value = text;
    document.body.append(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    t.remove();
    toast(ok ? okMsg : 'コピーできませんでした');
  }
  $('cp-url').addEventListener('click', () => copyText(location.origin + '/api/add', 'URLをコピーしました'));
  $('cp-auth').addEventListener('click', () => {
    const k = getToken();
    if (k) copyText('Bearer ' + k, '認証の値をコピーしました');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('sheet').hidden) closeEditor();
    if (!$('cfg').hidden) closeCfg();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });
  window.addEventListener('online', () => sync());
  setInterval(() => { if (!document.hidden) sync(); }, 45000);

  /* ---------- 利用者ごとの注意書き（instance.js の notice） ---------- */
  const NOTICE = (window.INSTANCE && window.INSTANCE.notice) || null;
  function initNotice() {
    if (!NOTICE) return;
    const card = $('notice-card');
    card.append(
      h('h2', null, NOTICE.title || 'ご利用上の注意'),
      h('ul', null, ...(NOTICE.items || []).map((t) => h('li', null, t))),
      h('button', {
        class: 'btn primary', type: 'button',
        onclick: () => { store.set(LS_ACK, String(NOTICE.version)); card.hidden = true; },
      }, NOTICE.ack || '確認しました'));
    $('btn-notice').hidden = false;
    $('btn-notice').addEventListener('click', () => {
      card.hidden = !card.hidden;
      if (!card.hidden) card.scrollIntoView({ block: 'nearest' });
    });
    // 内容を変えたとき（version を上げたとき）は、確認済みの人にもう一度表示する
    card.hidden = store.get(LS_ACK) === String(NOTICE.version);
  }

  /* ---------- 起動 ---------- */
  // 「#k=合言葉」つきのリンクから同期を設定する。#以降はサーバーへ送られない。設定後はURLから消す。
  const m = /[#&]k=([A-Za-z0-9_-]{20,200})/.exec(location.hash);
  if (m) {
    store.set(LS_TOKEN, m[1]);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* noop */ }
    setTimeout(() => toast('同期を設定しました'), 300);
  }
  tab = store.get(LS_TAB) || '*';
  loadLocal();
  render();
  initNotice();
  sync();
})();
