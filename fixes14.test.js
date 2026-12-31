// 14차 점검(날짜를 옮겨 돌린 점검·화면 점검)에서 찾은 문제의 재발 방지 테스트
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as S from './state.js';
import { dashboard } from './views/dashboard.js';

// 내 지갑 화면에서 '이번 달 적립' 카드만 잘라 낸다.
const monthCard = html => /<article class="metric">(?:(?!<\/article>)[\s\S])*이번 달 적립[\s\S]*?<\/article>/.exec(html)?.[0] ?? '';
// u1의 기존 거래를 지우고 적립 거래만 넣는다 (화면 계산만 보는 테스트라 원장 합계는 맞추지 않는다).
function walletWith(entries) {
  const state = S.normalize(S.freshState(), false);
  state.transactions = state.transactions.filter(row => row.userId !== 'u1');
  for (const [date, points] of entries) state.transactions.unshift({ id: 'SP-T' + state.transactions.length, userId: 'u1', type: 'attendance', points, status: 'complete', date, memo: '출석체크' });
  return dashboard(state, S.account(state, 'u1'), 'overview', {});
}

// ───────── 1. '이번 달 적립' 증감은 지난달 같은 날짜까지와 비교한다 ─────────
// 이전에는 이 카드에 '최근 7일 대 그 전 7일' 증감이 붙어 있어 카드 이름과 뜻이 맞지 않았다.
test('내 지갑: 이번 달 적립의 증감은 지난달 같은 날짜까지의 적립과 비교한다', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-10T03:00:00Z') }); // 한국 시간 3월 10일 낮
  const card = monthCard(walletWith([
    ['2027-03-05T03:00:00Z', 300], // 이번 달
    ['2027-02-03T03:00:00Z', 200], // 지난달 1~10일 → 비교 대상
    ['2027-02-20T03:00:00Z', 5000], // 지난달 11일 이후 → 비교에서 뺀다
  ]));
  assert.match(card, /<strong>300 <small>P<\/small><\/strong>/, '이번 달 적립 합계');
  assert.match(card, /▲ 50%/, '300 P 대 지난달 같은 기간 200 P → 50% 증가');
  assert.match(card, /지난달 같은 기간 대비/);
});

test('내 지갑: 월초에 지난달 전체와 비교해 크게 줄어든 것처럼 보이지 않는다 (해가 바뀌는 1월 1일 포함)', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T15:20:00Z') }); // 한국 시간 2027년 1월 1일 00:20
  // 지난달(12월)에 적립이 많았어도 12월 1일에는 없었다면, 1월 1일 새벽에 '▼ 100%'를 붙이지 않는다.
  const quiet = monthCard(walletWith([['2026-12-15T03:00:00Z', 9000], ['2026-12-30T03:00:00Z', 4000]]));
  assert.doesNotMatch(quiet, /class="trend/, '비교할 값이 양쪽 다 0이면 증감을 표시하지 않는다');
  assert.match(quiet, /교환·출석·이벤트 합계/);
  // 12월 1일(한국 시간)에 적립이 있었다면 그날과 비교한다.
  const first = monthCard(walletWith([['2026-12-01T01:00:00Z', 100], ['2026-12-31T15:10:00Z', 150]]));
  assert.match(first, /▲ 50%/, '1월 1일 150 P 대 12월 1일 100 P');
});

// ───────── 2. 좁은 화면에서 안내 띠·이벤트 카드의 글 칸이 지나치게 좁아지지 않는다 ─────────
test('화면: 모바일에서 안내 띠와 이벤트 카드는 글 칸이 좁아지면 버튼을 아래 줄로 내린다', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 760px\) \{[^}]*\}?[\s\S]*?\.notice-bar > span \{ flex: 1 1 190px; \}/);
  assert.match(css, /@media \(max-width: 560px\) \{[\s\S]*?\.event-card div \{ flex: 1 1 150px; \}/);
});
