// 동시 요청 점검 (npm run check:race)
// 임시 데이터로 데모 서버를 띄우고, 같은 순간에 여러 요청을 보내도 잔액·재고·상태가 어긋나지 않는지 확인한다.
//   출금 30건 · 같은 출금에 승인/반려/회원 취소 · 재고보다 많은 주문 · 확정 요청 · 같은 확정 요청에 승인/거절 · 선물 · 출석 → 마지막에 원장 점검
import { serverErrors, startServer } from './ui-check/lib.mjs';
const server = await startServer({ WEBHOOK_DELIVERY: 'on' });
const base = server.base;
const post = async (cookie, op, payload = {}) => { const r = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ op, payload }) }); let body = {}; try { body = await r.json(); } catch {} return { status: r.status, body, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] }; };
const login = async id => (await post('', 'loginAs', { id })).cookie;
const state = async cookie => (await (await fetch(base + '/api/state', { headers: { cookie } })).json()).state;
const S = await import('../state.js');
const out = []; const ok = (name, pass, detail = '') => { out.push(pass); console.log(`${pass ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`); };
const u = await login('u1'), a = await login('a1'), p = await login('p1');

// 1) 출금 30건 동시 (금액을 달리해 중복 요청 방지에 걸리지 않게): 합계가 출금 가능 금액을 넘지 않아야 한다
let st = await state(u); let b = S.balances(st, 'u1');
const amounts = Array.from({ length: 30 }, (_, i) => 10000 + i * 100);
let rs = await Promise.all(amounts.map(amount => post(u, 'withdraw', { amount })));
st = await state(u); let b2 = S.balances(st, 'u1');
const accepted = rs.map((r, i) => r.status === 200 ? amounts[i] : 0).reduce((x, y) => x + y, 0);
ok('출금 30건 동시: 접수 합계 ≤ 출금 가능', accepted <= b.withdrawable && b2.available === b.available - accepted && b2.available >= 0, `출금 가능 ${b.withdrawable} · 접수 ${rs.filter(r => r.status === 200).length}건 ${accepted} P · 상태 ${[...new Set(rs.map(r => r.status))]} · 남은 사용 가능 ${b2.available}`);

// 2) 같은 출금을 관리자가 승인·반려 동시에 + 회원이 취소 동시에: 하나만 성공
const adminState = await state(a);
const pend = adminState.transactions.filter(r => r.type === 'withdrawal' && r.status === 'pending' && r.userId === 'u1');
let multi = 0;
for (const row of pend.slice(0, 6)) {
  const r3 = await Promise.all([post(a, 'review', { id: row.id, status: 'complete' }), post(a, 'review', { id: row.id, status: 'rejected', reason: '동시 반려 점검' }), post(u, 'cancel', { id: row.id })]);
  if (r3.filter(r => r.status === 200).length !== 1) multi++;
}
ok('같은 출금에 승인·반려·회원 취소 동시: 한 가지만 처리', multi === 0, `점검 ${Math.min(6, pend.length)}건`);

// 3) 쿠폰 재고 3개에 주문 20건 동시 (회원 1명, 수량을 달리할 수 없으므로 순차 간격 없이): 재고를 넘지 않아야 한다
{ const item = (await state(a)).products.find(x => x.id === 'coffee'); await post(a, 'updateProduct', { productId: 'coffee', cost: item.cost, stock: 3, active: true, supplyPrice: item.supplyPrice }); }
await post(u, 'charge', { amount: 100000 });
await new Promise(r => setTimeout(r, 300));
const u2 = await login('u1');
const u3 = await login('u1');
// 중복 요청 방지(같은 내용 3초)에 걸리지 않게 수량을 달리한 주문 5건: 합계 15개 > 재고 3개
rs = await Promise.all([1, 2, 3, 4, 5].map((quantity, i) => post([u, u2, u3][i % 3], 'order', { productId: 'coffee', quantity })));
st = await state(a);
const coffee = st.products.find(x => x.id === 'coffee');
const soldQty = rs.map((r, i) => r.status === 200 ? i + 1 : 0).reduce((x, y) => x + y, 0);
ok('재고 3개에 주문 5건(합계 15개) 동시: 재고만큼만 팔린다', coffee.stock >= 0 && soldQty <= 3 && coffee.stock === 3 - soldQty, `판매 ${soldQty}개 · 남은 재고 ${coffee.stock} · 상태 ${[...new Set(rs.map(r => r.status))]}`);

// 4) 확정 요청 동시: 미확정보다 많이 확정되지 않아야 한다
await post(u, 'simulateTransfer', { partnerId: 'green', amount: 20000 });
st = await state(u); b = S.balances(st, 'u1');
rs = await Promise.all([3000, 4000, 5000, 6000, 7000, 8000].map(amount => post(u, 'requestConfirm', { partnerId: 'green', amount })));
st = await state(u); b2 = S.balances(st, 'u1');
const asked = rs.map((r, i) => r.status === 200 ? [3000, 4000, 5000, 6000, 7000, 8000][i] : 0).reduce((x, y) => x + y, 0);
ok('확정 요청 6건 동시: 요청 합계 ≤ 미확정', asked <= b.unconfirmed && b2.unconfirmed === b.unconfirmed - asked, `미확정 ${b.unconfirmed} · 요청 ${asked} · 남은 미확정 ${b2.unconfirmed}`);
// 5) 같은 확정 요청을 웹하드 담당자 승인 + 거절 + 관리자 승인 동시에
st = await state(p);
const confirms = st.confirmations.filter(c => c.status === 'pending');
multi = 0;
for (const c of confirms.slice(0, 5)) {
  const before = S.balances(await state(u), 'u1').available;
  const r3 = await Promise.all([post(p, 'approveConfirm', { id: c.id }), post(p, 'rejectConfirm', { id: c.id, reason: '동시 거절 점검' }), post(a, 'approveConfirm', { id: c.id })]);
  const after = S.balances(await state(u), 'u1').available;
  const approved = r3[0].status === 200 || r3[2].status === 200, rejected = r3[1].status === 200;
  // 승인은 같은 요청을 다시 보내도 같은 결과를 돌려준다(멱등). 승인과 거절이 함께 성공하거나, 적립이 두 번 되면 안 된다.
  if (approved === rejected || after - before !== (approved ? c.points : 0)) multi++;
}
ok('같은 확정 요청에 승인·거절 동시: 한쪽만 반영되고 적립은 한 번', multi === 0, `점검 ${Math.min(5, confirms.length)}건`);
// 6) 선물 동시 (금액 달리): 잔액 넘지 않음
st = await state(u); b = S.balances(st, 'u1');
const gifts = Array.from({ length: 12 }, (_, i) => 5000 + i * 10);
rs = await Promise.all(gifts.map(amount => post(u, 'gift', { email: 'haneul@example.com', amount })));
st = await state(u); b2 = S.balances(st, 'u1');
ok('선물 12건 동시: 잔액·일일 한도 안에서만 처리', b2.available >= 0 && b2.charged >= 0, `성공 ${rs.filter(r => r.status === 200).length}건 · 상태 ${[...new Set(rs.map(r => r.status))]}`);
// 7) 출석 동시 10건: 하루 한 번
rs = await Promise.all(Array.from({ length: 10 }, () => post(u, 'attend', {})));
ok('출석 10건 동시: 한 번만 적립', rs.filter(r => r.status === 200).length <= 1, `성공 ${rs.filter(r => r.status === 200).length}`);
// 8) 지급 처리 대기 → 원장 점검
await new Promise(r => setTimeout(r, 6000));
const check = await post(a, 'ledgerCheck', {});
ok('동시 요청 뒤 원장 점검 이상 없음', check.status === 200 && (check.body.result?.count ?? check.body.result?.problems?.length ?? 0) === 0, JSON.stringify(check.body.result ?? check.body.error).slice(0, 300));
const errs = serverErrors(await server.stop());
ok('서버 로그 오류 없음', errs.length === 0, errs.slice(0, 3).join(' | '));
process.exit(out.every(Boolean) ? 0 : 1);
