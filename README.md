# やることメモ

スマホ向けの小さなToDoメモ。メモは端末に保存し、「合言葉」を設定すると複数の端末で同期します。
Cloudflare Pages（静的ページ）＋ Pages Functions ＋ KV で動きます。

## できること

- 下の入力欄からすばやく追加。「詳細」でメモ・期限（今日／明日／1週間後）・分類を付けられる
- 分類ごとのタブと件数、分類は「いちばん早い期限」が近い順に並ぶ
- 期限の表示（今日・あとN日・N日超過）と、1週間以内の件数のまとめ
- 完了／未完了の切り替え、完了欄の折りたたみ、「完了を全部消す」（2回押しで実行）
- 削除は2回押しで実行
- 合言葉で端末間を同期（45秒ごと、画面を開いたとき、オンライン復帰時、「今すぐ更新」）
- オフライン中の変更は、復帰後に送られる
- 「合言葉つきのリンク」（`https://…/#k=合言葉`）を開くだけで同期設定
- iPhoneのショートカット／Siriから `POST /api/add` で追加
- 利用者ごとの注意書き（`public/instance.js`）
- ダークモード、ホーム画面に追加（PWA）

## 手元で動かす

```sh
npm run dev          # http://localhost:8788  （合言葉が表示される。KVはメモリ上）
npm test             # APIの単体テスト
npm run test:e2e     # ブラウザでの通し確認（playwright が必要）
```

## 公開する（Cloudflare Pages）

```sh
npm install
npx wrangler login
npx wrangler kv namespace create MEMOS            # 出た id を wrangler.toml の id に入れる
npx wrangler pages project create yarukoto-memo --production-branch main
npm run token -- https://yarukoto-memo.pages.dev   # 合言葉と「合言葉つきのリンク」を作る
npx wrangler pages secret put MEMO_TOKEN --project-name yarukoto-memo   # 作った合言葉を貼る
npx wrangler pages deploy public --project-name yarukoto-memo
```

スマホで「合言葉つきのリンク」を開くと同期が設定されます（リンクは他人に見せないでください）。
合言葉を変えるときは `MEMO_TOKEN` を入れ直し、各端末の「同期の設定」で貼り直します。

## API

どちらも `Authorization: Bearer <合言葉>` が必要です。

| | |
|---|---|
| `GET /api/memos` | 全メモ `{items:[...]}` |
| `POST /api/memos` | `{items:[...]}` を合流（`updatedAt` が新しい方が残る）。全メモを返す。1回500件まで |
| `POST /api/add` | `{"title":"…","note":"","due":"YYYY-MM-DD","tag":""}` を1件追加。`title` だけでも可。`text/plain` の本文はそのままタイトルになる |

メモの形: `id, title, note, due, tag, done, doneAt, createdAt, updatedAt`。削除は `{id, deleted:true, updatedAt}`（30日後に消える）。

## 制限・注意

- 全メモを1つのKV値に保存する、個人〜家族向けの作りです。同時に書き込むと、まれに片方の変更が後から再送されることがあります（`_d` の印で自動的に送り直されます）。
- KVは結果整合のため、別の拠点から読むと反映に数秒〜1分ほどかかることがあります。
- 保存できるのは削除の印を含めて5,000件までです。
- 合言葉は端末の `localStorage` に保存されます。共有端末では使わないでください。
