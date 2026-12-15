// ブラウザでの通し確認。ローカルサーバー(メモリKV)を立てて、スマホ幅のChromiumで操作する。
//   node tests/e2e.cjs            … 実行（失敗があれば終了コード1）
//   SHOT_DIR=/some/dir node ...   … 画面のスクリーンショットも保存
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

const TOKEN = 'e2e_token_0123456789_abcdefghijklmnopqrstuv';
const shotDir = process.env.SHOT_DIR || '';
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log('ok   ', name); }
  catch (e) { console.log('FAIL ', name, '\n     ', e.message.split('\n').join('\n      ')); process.exitCode = 1; }
};

(async () => {
  const { createApp } = await import('../scripts/dev-server.mjs');
  const { server, kv } = await createApp({ token: TOKEN });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const ctxOpts = { viewport: { width: 390, height: 780 }, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', hasTouch: true };

  const problems = [];
  const watch = (page, label) => {
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(`${label}: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${label}: pageerror ${e.message}`));
  };
  const shot = async (page, name) => { if (shotDir) await page.screenshot({ path: path.join(shotDir, name + '.png') }); };
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // ---------- 端末A: 同期なしで基本操作 ----------
  const ctxA = await browser.newContext(ctxOpts);
  const A = await ctxA.newPage();
  watch(A, 'A');
  await A.goto(base + '/');

  await step('最初は「まだメモがありません」と同期なしの表示', async () => {
    await A.getByText('まだメモがありません').waitFor();
    assert.match(await A.locator('#sync-text').innerText(), /同期なし/);
    assert.equal(await A.locator('#tabs').isHidden(), true);
    await shot(A, '01-empty');
  });

  await step('下の入力欄から追加できる（空は追加されない）', async () => {
    await A.locator('#quick').fill('   ');
    await A.getByRole('button', { name: '追加', exact: true }).click();
    await A.getByText('まだメモがありません').waitFor();
    await A.locator('#quick').fill('牛乳を買う');
    await A.getByRole('button', { name: '追加', exact: true }).click();
    await A.locator('.item .t', { hasText: '牛乳を買う' }).waitFor();
    assert.equal(await A.locator('#quick').inputValue(), '');
    assert.match(await A.locator('#summary').innerText(), /未完了 1件/);
  });

  await step('詳細シートで期限・分類・メモつきで追加、期限チップが効く', async () => {
    await A.locator('#quick').fill('歯医者の予約');
    await A.locator('#btn-detail').click();
    assert.equal(await A.locator('#f-title').inputValue(), '歯医者の予約');
    await A.locator('#f-note').fill('平日の夕方がよい');
    await A.locator('[data-days="1"]').click();
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
    assert.equal(await A.locator('#f-due').inputValue(), ymd(tomorrow));
    await A.locator('[data-days="clear"]').click();
    assert.equal(await A.locator('#f-due').inputValue(), '');
    await A.locator('[data-days="0"]').click();
    await A.locator('#f-tag').fill('健康');
    await shot(A, '02-editor');
    await A.locator('#editor').getByRole('button', { name: '保存' }).click();
    const row = A.locator('.item', { hasText: '歯医者の予約' });
    await row.waitFor();
    assert.match(await row.locator('.pill').innerText(), /今日/);
    assert.match(await row.locator('.nt').innerText(), /平日の夕方/);
    assert.equal(await A.locator('#sheet').isHidden(), true);
  });

  await step('タイトルが空だと保存できない', async () => {
    await A.locator('#btn-detail').click();
    await A.locator('#editor').getByRole('button', { name: '保存' }).click();
    await A.getByText('タイトルを入力してください').waitFor();
    assert.equal(await A.locator('#sheet').isHidden(), false);
    await A.keyboard.press('Escape');
    assert.equal(await A.locator('#sheet').isHidden(), true);
  });

  await step('分類タブ: 件数表示、切替、追加先の分類が変わる', async () => {
    const tabs = A.locator('.tab');
    assert.deepEqual((await tabs.allInnerTexts()).map((s) => s.replace(/\s+/g, '')), ['すべて2', '健康1', 'メモ1']);
    await A.locator('.tab', { hasText: '健康' }).click();
    assert.equal(await A.locator('.item').count(), 1);
    assert.equal(await A.locator('#quick').getAttribute('placeholder'), '「健康」に追加');
    await A.locator('#quick').fill('水を飲む');
    await A.getByRole('button', { name: '追加', exact: true }).click();
    await A.locator('.item .t', { hasText: '水を飲む' }).waitFor();
    await A.locator('.tab', { hasText: 'すべて' }).click();
    await A.locator('.group-head', { hasText: '健康' }).waitFor();
    assert.match(await A.locator('.group-head', { hasText: '健康' }).innerText(), /2件/);
    await shot(A, '03-tabs');
  });

  await step('リロードしても残る（端末に保存）。選んだタブも覚えている', async () => {
    await A.locator('.tab', { hasText: '健康' }).click();
    await A.reload();
    await A.locator('.item .t', { hasText: '歯医者の予約' }).waitFor();
    assert.equal(await A.locator('.tab[aria-selected="true"]').innerText().then((s) => s.includes('健康')), true);
    await A.locator('.tab', { hasText: 'すべて' }).click();
  });

  await step('期限の見た目: 今日・過去は警告色、遠い先は通常色', async () => {
    const mk = async (title, off) => {
      await A.locator('#quick').fill(title);
      await A.locator('#btn-detail').click();
      const d = new Date(); d.setDate(d.getDate() + off);
      await A.locator('#f-due').fill(ymd(d));
      await A.locator('#editor').getByRole('button', { name: '保存' }).click();
      await A.locator('.item', { hasText: title }).waitFor();
    };
    await mk('過去の件', -3);
    await mk('遠い先の件', 30);
    assert.match(await A.locator('.item', { hasText: '過去の件' }).locator('.pill').innerText(), /3日超過/);
    assert.ok(await A.locator('.item', { hasText: '過去の件' }).locator('.pill.over').count());
    assert.ok(await A.locator('.item', { hasText: '歯医者の予約' }).locator('.pill.warn').count());
    assert.equal(await A.locator('.item', { hasText: '遠い先の件' }).locator('.pill.warn, .pill.over').count(), 0);
    assert.match(await A.locator('#summary').innerText(), /1週間以内に期限 2件/);
  });

  await step('完了にする→完了欄へ。戻せる。「全部消す」は2回押しで実行', async () => {
    await A.getByRole('button', { name: '「牛乳を買う」を完了にする' }).click();
    await A.getByText('完了にしました').waitFor();
    assert.equal(await A.locator('.item', { hasText: '牛乳を買う' }).count(), 0);
    await A.getByRole('button', { name: /完了 1件/ }).click();
    await A.locator('.item.is-done', { hasText: '牛乳を買う' }).waitFor();
    await shot(A, '04-done');
    await A.getByRole('button', { name: '「牛乳を買う」を未完了に戻す' }).click();
    await A.locator('.item:not(.is-done)', { hasText: '牛乳を買う' }).waitFor();
    await A.getByRole('button', { name: '「牛乳を買う」を完了にする' }).click();
    // 完了欄は開いたままなので、そのまま「全部消す」が見える
    const clr = A.getByRole('button', { name: '完了を全部消す' });
    await clr.click();
    await A.getByRole('button', { name: 'もう一度押すと全部消します' }).waitFor();
    assert.equal(await A.locator('.item', { hasText: '牛乳を買う' }).count(), 1);
    await A.getByRole('button', { name: 'もう一度押すと全部消します' }).click();
    await A.getByText('完了したメモを消しました').waitFor();
    assert.equal(await A.locator('.item', { hasText: '牛乳を買う' }).count(), 0);
  });

  await step('編集して保存、削除は2回押しで実行', async () => {
    await A.locator('.item .body', { hasText: '水を飲む' }).click();
    assert.equal(await A.locator('#f-title').inputValue(), '水を飲む');
    await A.locator('#f-title').fill('水を2リットル飲む');
    await A.locator('#editor').getByRole('button', { name: '保存' }).click();
    await A.locator('.item .t', { hasText: '水を2リットル飲む' }).waitFor();
    await A.locator('.item .body', { hasText: '水を2リットル飲む' }).click();
    await A.locator('#btn-delete').click();
    assert.equal(await A.locator('.item .t', { hasText: '水を2リットル飲む' }).count(), 1);
    await A.locator('#btn-delete').click();
    await A.getByText('削除しました').waitFor();
    assert.equal(await A.locator('.item .t', { hasText: '水を2リットル飲む' }).count(), 0);
  });

  await step('HTMLを書いても文字として表示される（スクリプトは動かない）', async () => {
    await A.locator('#quick').fill('<img src=x onerror="window.__xss=1"><b>太字</b>');
    await A.getByRole('button', { name: '追加', exact: true }).click();
    await A.locator('.item .t', { hasText: '<b>太字</b>' }).waitFor();
    assert.equal(await A.evaluate(() => window.__xss), undefined);
    assert.equal(await A.locator('.item .t img').count(), 0);
    // 後片付け
    await A.locator('.item .body', { hasText: '<b>太字</b>' }).click();
    await A.locator('#btn-delete').click();
    await A.locator('#btn-delete').click();
  });

  // ---------- 同期 ----------
  await step('合言葉の形式が違うと設定できない', async () => {
    await A.locator('#btn-cfg').click();
    await A.locator('#f-key').fill('short');
    await A.locator('#cfg-form').getByRole('button', { name: '保存して同期' }).click();
    await A.getByText('合言葉の形式が違います').waitFor();
    await A.locator('#cfg-close').click();
  });

  await step('違う合言葉だと「合言葉が合いません」', async () => {
    await A.locator('#btn-cfg').click();
    await A.locator('#f-key').fill('wrong_token_0123456789_abcdefghijklmnop');
    await A.locator('#cfg-form').getByRole('button', { name: '保存して同期' }).click();
    await A.getByText(/合言葉が合いません/).waitFor();
    await A.locator('#btn-cfg').click();
    await A.locator('#cfg-off').click();
    assert.match(await A.locator('#sync-text').innerText(), /同期なし/);
  });

  await step('正しい合言葉で同期。端末のメモがサーバーに送られる', async () => {
    await A.locator('#btn-cfg').click();
    await A.locator('#f-key').fill(TOKEN);
    await A.locator('#cfg-form').getByRole('button', { name: '保存して同期' }).click();
    await A.getByText(/同期済み/).waitFor();
    const stored = JSON.parse(kv._map.get('memos:v1'));
    const titles = stored.filter((x) => !x.deleted).map((x) => x.title).sort();
    assert.deepEqual(titles, ['歯医者の予約', '過去の件', '遠い先の件'].sort());
    assert.equal(await A.locator('#btn-refresh').isHidden(), false);
    await shot(A, '05-synced');
  });

  // ---------- 端末B: 「合言葉つきのリンク」で開く ----------
  const ctxB = await browser.newContext(ctxOpts);
  const B = await ctxB.newPage();
  watch(B, 'B');
  await B.goto(base + '/#k=' + TOKEN);

  await step('端末B: リンクを開くだけで同期され、メモが届く。URLから合言葉が消える', async () => {
    await B.locator('.item .t', { hasText: '歯医者の予約' }).waitFor();
    assert.equal(await B.locator('.item').count(), 3);
    assert.equal(new URL(B.url()).hash, '');
    assert.match(await B.locator('#sync-text').innerText(), /同期済み/);
  });

  await step('端末Bで完了→端末Aで「今すぐ更新」すると反映される', async () => {
    await B.getByRole('button', { name: '「歯医者の予約」を完了にする' }).click();
    await B.getByText(/同期済み/).waitFor();
    await B.waitForFunction(() => JSON.parse(localStorage.getItem('yarukoto-memo-v2')).every((x) => !x._d));
    await A.locator('#btn-refresh').click();
    // 端末Aは完了欄を開いたままなので、完了のほうに移ったことを確認する
    await A.locator('.item.is-done', { hasText: '歯医者の予約' }).waitFor();
    assert.equal(await A.locator('.item:not(.is-done)', { hasText: '歯医者の予約' }).count(), 0);
    assert.equal(await A.locator('.item:not(.is-done)').count(), 2);
  });

  await step('端末Bで削除→端末Aに伝わる。新規追加も伝わる', async () => {
    await B.locator('.item .body', { hasText: '過去の件' }).click();
    await B.locator('#btn-delete').click();
    await B.locator('#btn-delete').click();
    await B.locator('#quick').fill('Bから追加');
    await B.getByRole('button', { name: '追加', exact: true }).click();
    await B.waitForFunction(() => JSON.parse(localStorage.getItem('yarukoto-memo-v2')).every((x) => !x._d));
    await A.locator('#btn-refresh').click();
    await A.locator('.item .t', { hasText: 'Bから追加' }).waitFor();
    assert.equal(await A.locator('.item', { hasText: '過去の件' }).count(), 0);
  });

  await step('ショートカット用 /api/add で追加→画面に出る。合言葉なしは拒否', async () => {
    const no = await fetch(base + '/api/add', { method: 'POST', body: JSON.stringify({ title: 'x' }) });
    assert.equal(no.status, 401);
    const ok = await fetch(base + '/api/add', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Siriから追加', tag: '音声' }),
    });
    assert.equal(ok.status, 201);
    await A.locator('#btn-refresh').click();
    await A.locator('.item .t', { hasText: 'Siriから追加' }).waitFor();
    await A.locator('.tab', { hasText: '音声' }).waitFor();
  });

  await step('オフライン中の変更は、復帰後に送られる', async () => {
    await ctxA.setOffline(true);
    await A.locator('#quick').fill('電波なしで追加');
    await A.getByRole('button', { name: '追加', exact: true }).click();
    await A.locator('.item .t', { hasText: '電波なしで追加' }).waitFor();
    await A.getByText(/同期できませんでした/).waitFor();
    await ctxA.setOffline(false);
    await A.locator('#btn-refresh').click();
    await A.getByText(/同期済み/).waitFor();
    const stored = JSON.parse(kv._map.get('memos:v1'));
    assert.ok(stored.some((x) => x.title === '電波なしで追加'));
  });

  await step('同期を解除しても、この端末のメモは消えない', async () => {
    const before = await A.locator('.item').count();
    await A.locator('#btn-cfg').click();
    await A.locator('#cfg-off').click();
    assert.match(await A.locator('#sync-text').innerText(), /同期なし/);
    assert.equal(await A.locator('.item').count(), before);
  });

  await step('セキュリティヘッダー: CSPが付き、合言葉なしでAPIは読めない', async () => {
    const r = await fetch(base + '/');
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(base + '/api/memos')).status, 401);
    assert.equal((await fetch(base + '/_headers')).status, 404);
  });

  await step('ダークモードでも崩れない（スクリーンショットのみ）', async () => {
    const ctxD = await browser.newContext({ ...ctxOpts, colorScheme: 'dark' });
    const D = await ctxD.newPage();
    watch(D, 'D');
    await D.goto(base + '/#k=' + TOKEN);
    await D.locator('.item').first().waitFor();
    await shot(D, '06-dark');
    await ctxD.close();
  });

  await step('コンソールにエラー・警告（CSP違反を含む）が出ていない', async () => {
    assert.deepEqual(problems.filter((p) => !/401|Failed to load resource/.test(p)), []);
  });

  await browser.close();
  server.close();
  console.log(`\n${passed} 件の確認が通りました${process.exitCode ? '（失敗あり）' : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
