# family-ics-bridge

家族カレンダー（原本）の予定を、カレンダーアプリが読める **ICSフィード** に変換する小さな Cloudflare Worker です。
元のツールは読むだけで、書き換えません。

| フィード | URL | 中身 | 使い道 |
|---|---|---|---|
| プライベート | `/private/<PRIVATE_TOKEN>.ics` | `【仕事】` で始まらない予定のみ。リマインド（VALARM）なし | iPhone のカレンダー購読、家族への共有 |
| 全部 | `/all/<ALL_TOKEN>.ics` | 仕事＋プライベート。リマインド付き | Google カレンダーに購読 → ミューズがリマインド |

## 区分のルール

- タイトルの**先頭**が `【仕事】`（`[仕事]`・`［仕事］` も可）なら仕事、それ以外はプライベート。
- 途中に「仕事」とあっても仕事とは見なしません。
- 予定の説明欄に「区分: 仕事 / プライベート」と「対象: メンバー名」を自動で入れます。

## デプロイ

```sh
cd bridge
npx wrangler secret put UPSTREAM_KEY   # 家族カレンダーの合言葉（key=… の値）
npx wrangler secret put PRIVATE_TOKEN  # 20文字以上。`[A-Za-z0-9_-]`
npx wrangler secret put ALL_TOKEN      # PRIVATE_TOKEN とは別の値
npx wrangler deploy
```

- 合言葉は `wrangler.toml` やリポジトリに書かないでください（Worker のシークレットにだけ置きます）。
- `PRIVATE_TOKEN` と `ALL_TOKEN` は別の値にしてください。家族に渡すのは `PRIVATE_TOKEN` のURLだけです。
  `ALL_TOKEN` のURLには仕事の予定も含まれます。
- 合言葉が未設定・短すぎるときは、フィードは 503 を返します。違うときは 404 です。

## 購読のしかた

- **iPhone**: 設定 → カレンダー → アカウント → アカウントを追加 → その他 → 照会カレンダーを追加 に
  `https://<worker>/private/<PRIVATE_TOKEN>.ics` を入れます。
- **Google カレンダー**: 他のカレンダー → ＋ → URLで追加 に `https://<worker>/all/<ALL_TOKEN>.ics` を入れます。
  （パソコンのブラウザから行います。）

## 確認できていないこと（注意）

- Google カレンダーが購読フィードを再取得する間隔は、数時間〜1日程度と言われますが、**実測していません**。
  直前の予定のリマインドには向かない可能性があります。
- Google カレンダーが、購読フィード内のリマインド（VALARM）を取り込むかは**確認していません**。
  取り込まれない場合は、ミューズ側の通知設定（「◯分前」など）で補ってください。
- 実際の Cloudflare 環境と iPhone では動かしていません。テストは Node 上で行いました。

## テスト

```sh
npm test      # リポジトリ直下。API と ICS のテストを実行
```

ICS の作成ロジック（折り返し・終日・夜またぎ・くり返し・区分）と、Worker の認証・エラー処理をテストしています。
実データ形式の予定35件を作成し、`icalendar`（Python）で読み込めることも確認しました（データはコミットしていません）。
