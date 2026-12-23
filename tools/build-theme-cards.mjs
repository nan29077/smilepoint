// 공유 카드·파비콘과 정적 호스팅용 테마별 링크를 다시 만듭니다.
// 실행 환경에만 Playwright와 Chromium이 필요합니다. 서비스 서버에는 필요하지 않습니다.
// node tools/build-theme-cards.mjs           (전체)
// node tools/build-theme-cards.mjs blue snow (일부)
// CHROME_PATH를 지정하면 설치된 Chrome으로 렌더링합니다.
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { themes } from '../views/themes.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../', import.meta.url);
const file = name => new URL(name, root);
const index = await readFile(file('index.html'), 'utf8');
const base = new URL(index.match(/name="smilepoint-static-demo" content="([^,"]+)/)[1]);
const coin = await readFile(file('assets/smile-coin-v1.svg'), 'utf8');
const ids = process.argv.slice(2);
const chosen = themes.filter(t => t.id !== 'original' && (!ids.length || ids.includes(t.id)));
if (ids.some(id => !chosen.some(t => t.id === id))) throw new Error('생성할 테마 ID를 확인해 주세요.');
const html = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const services = '포인트 교환 · 계좌 출금 · 쿠폰 쇼핑';

// 링크 수집기는 앱을 실행하지 않으므로 정적 HTML에서 이미지와 문구를 모두 읽을 수 있어야 합니다.
function sharePage({ id, name }, slogan) {
  const url = html(new URL(`share/${id}.html`, base));
  const image = html(new URL(`assets/theme-${id}-share.jpg`, base));
  const title = html(`스마일 포인트 · ${slogan}`);
  const alt = html(`스마일 포인트 · ${name} · ${slogan}`);
  const description = html(`${slogan} 웹하드 포인트 교환부터 계좌 출금과 쿠폰 쇼핑까지 스마일 포인트에서.`);
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${title}</title>
  <meta property="og:type" content="website">
  <meta property="og:locale" content="ko_KR">
  <meta property="og:site_name" content="스마일 포인트">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${alt}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${alt}">
  <link rel="icon" type="image/svg+xml" href="../assets/theme-${id}.svg">
  <link rel="apple-touch-icon" sizes="180x180" href="../assets/theme-${id}-touch.png">
  <script>location.replace('../?theme=${id}')</script>
</head>
<body><a href="../?theme=${id}">${title}</a></body>
</html>
`;
}

function card(theme, icon, photo, lines) {
  const { kind, deep, light, pop } = theme;
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><style>
    body { margin:0; font-family:"Noto Sans KR","Malgun Gothic",sans-serif; color:white; }
    main { width:1200px; height:630px; position:relative; background:${deep}; overflow:hidden; }
    .photo { position:absolute; inset:0 0 0 auto; height:100%; width:100%; object-position:72% center; object-fit:cover; }
    .building .photo { width:auto; min-width:720px; left:74%; transform:translateX(-50%); object-position:center; }
    .gradient { position:absolute; inset:0; background:linear-gradient(90deg,${deep} 38%,${deep}ee 43%,${deep}ba 48%,transparent 61%); }
    .copy { position:relative; padding:64px 70px; }
    header { display:flex; align-items:center; gap:17px; font-size:36px; font-weight:800; line-height:1.1; letter-spacing:-.065em; }
    header svg { width:78px; height:78px; }
    small { display:block; margin:10px 0 0 2px; font:700 15px Arial,sans-serif; letter-spacing:4.7px; }
    h1 { display:flex; flex-direction:column; justify-content:center; align-items:flex-start; margin:43px 0 0; width:495px;
      height:212px; font-size:76px; line-height:1.25; letter-spacing:-.064em; font-weight:800; }
    h1 span { white-space:nowrap; }
    h1 span + span { color:${pop}; }
    p { font-size:27px; letter-spacing:-.02em; font-weight:600; margin:47px 0 0; }
    p::before { content:""; display:block; width:58px; height:4px; background:${pop}; opacity:.85; margin-bottom:22px; }
    aside { width:180px; height:180px; display:grid; place-items:center; background:${light}; }
    aside svg { width:162px; height:162px; }
  </style><body><main class="${kind}">
    <img class="photo" alt="" src="data:image/webp;base64,${photo}">
    <div class="gradient"></div>
    <div class="copy">
      <header>${icon}<div>스마일 포인트<small>SMILE POINT</small></div></header>
      <h1>${lines.map(line => `<span>${html(line)}</span>`).join('')}</h1>
      <p>${services}</p>
    </div>
  </main><aside>${icon}</aside></body></html>`;
}

// 띄어쓰기를 보존하고 두 줄의 길이가 균형을 이루도록 나눕니다.
function headline(slogan) {
  if (slogan.includes('\n')) return slogan.split('\n');
  const words = slogan.split(' ');
  const choices = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
  const score = ([a, b]) => Math.abs(a.length - b.length) - (a.endsWith(',') ? 2 : 0);
  return choices.sort((a, b) => score(a) - score(b))[0] ?? [slogan];
}

await mkdir(file('share/'), { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 810 } });
  for (const theme of chosen) {
    const { id, main, pop } = theme;
    const prefix = `assets/theme-${id}`;
    const lines = headline(theme.slogan);
    const photo = await readFile(file(theme.photo), 'base64');
    const icon = coin.replace('#18563e', main).replace('#d6f5a5', pop);
    await page.setContent(card(theme, icon, photo, lines));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await document.querySelector('.photo').decode();
      const title = document.querySelector('h1');
      let size = parseFloat(getComputedStyle(title).fontSize);
      while (title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight) {
        if (size <= 44) throw new Error('슬로건이 카드 폭을 초과합니다.');
        title.style.fontSize = --size + 'px';
      }
    });
    const touch = await page.locator('aside').screenshot();
    const share = await page.locator('main').screenshot({ type: 'jpeg', quality: 93 });
    await Promise.all([
      writeFile(file(`${prefix}.svg`), icon),
      writeFile(file(`${prefix}-touch.png`), touch),
      writeFile(file(`${prefix}-share.jpg`), share),
      writeFile(file(`share/${id}.html`), sharePage(theme, lines.join(' '))),
    ]);
    console.log(`${id} · ${lines.join(' ')}`);
  }
} finally {
  await browser.close();
}
