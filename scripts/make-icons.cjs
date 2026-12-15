// public/icon.svg から PNG アイコン（PWA / ホーム画面用）を作る。playwright が必要。
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.resolve(__dirname, '..', 'public');
const svg = fs.readFileSync(path.join(pub, 'icon.svg'), 'utf8');
const targets = [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
];

(async () => {
  const browser = await chromium.launch();
  for (const [name, size] of targets) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    // iOSは角丸を自分で付けるので、apple-touch-icon は全面塗りにする
    const full = name === 'apple-touch-icon.png';
    const body = full ? svg.replace('rx="14"', 'rx="0"') : svg;
    await page.setContent(`<body style="margin:0;background:transparent">${body.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
    await page.screenshot({ path: path.join(pub, name), omitBackground: !full });
    await page.close();
    console.log('wrote', name);
  }
  await browser.close();
})();
