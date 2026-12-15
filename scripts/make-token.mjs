// 合言葉（同期用のトークン）を作る。英数字と - _ の43文字（256bit）。
//   node scripts/make-token.mjs                    … 合言葉だけ表示
//   node scripts/make-token.mjs https://example.pages.dev … 「合言葉つきのリンク」も表示
import { randomBytes } from 'node:crypto';

const token = randomBytes(32).toString('base64url');
console.log('合言葉:', token);
const base = process.argv[2];
if (base) {
  console.log('合言葉つきのリンク（スマホで開くと自動で同期設定される）:');
  console.log(base.replace(/\/+$/, '') + '/#k=' + token);
}
console.log('\nCloudflareに登録: npx wrangler pages secret put MEMO_TOKEN --project-name yarukoto-memo');
