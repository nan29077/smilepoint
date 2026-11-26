// 화면 파일(index.html, app.js, views/*.js)의 ?v= 버전을 한 번에 바꿉니다.
// 서버가 ?v=가 붙은 파일을 1년 동안 캐시하므로, 화면 코드를 고친 뒤에는 꼭 실행하세요.
//   node tools/bump-version.mjs            → 오늘 날짜+시각으로
//   node tools/bump-version.mjs 원하는값    → 지정한 값으로 (영문·숫자·.-_)
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const stamp = new Date(Date.now() + 9 * 3600000).toISOString().slice(2, 16).replace(/[-T:]/g, '');
const next = process.argv[2] ?? `r${stamp}`;
if (!/^[\w.-]{1,40}$/.test(next)) { console.error('버전은 영문·숫자·.-_ 40자 이내로 입력해 주세요.'); process.exit(1); }
const files = ['index.html', 'app.js', ...readdirSync(join(root, 'views')).filter(name => name.endsWith('.js')).map(name => join('views', name))];
let count = 0;
for (const file of files) {
  const path = join(root, file);
  const before = readFileSync(path, 'utf8');
  const after = before.replace(/\?v=[\w.-]+/g, () => { count++; return `?v=${next}`; });
  if (after !== before) writeFileSync(path, after);
}
console.log(`?v=${next} 로 ${count}곳을 바꿨습니다.`);
