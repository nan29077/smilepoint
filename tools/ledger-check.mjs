// 데이터 파일 원장 점검 — 서버를 켜지 않고 db.json(또는 백업 파일)을 점검한다. 파일은 읽기만 한다.
//   실행: npm run ledger                       (data/db.json)
//         npm run ledger -- data/backups/db-2026-12-01.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as S from '../state.js';

const file = process.argv[2] || join(process.env.DATA_DIR || 'data', 'db.json');
let state;
try { state = S.normalize(JSON.parse(readFileSync(file, 'utf8')), false); }
catch (error) { console.error(`[원장 점검] ${file}을 읽지 못했습니다: ${error.message}`); process.exit(2); }
const problems = S.ledgerCheck(state);
const members = state.accounts.filter(item => item.role === 'user' && item.status !== 'deleted').length;
console.log(`${file} · 회원 ${members.toLocaleString('ko-KR')}명 · 거래 ${state.transactions.length.toLocaleString('ko-KR')}건 · 정산서 ${(state.statements ?? []).length}건`);
if (!problems.length) { console.log('원장 점검: 이상 없음'); process.exit(0); }
console.log(`원장 점검: 확인이 필요한 항목 ${problems.length}건`);
for (const item of problems) console.log(`  - [${item.code}] ${item.title} · ${item.ref}${item.detail ? ' · ' + item.detail : ''}`);
process.exit(1);
