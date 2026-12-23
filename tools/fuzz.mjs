// 무작위 업무 시뮬레이션 (원장 불변식 점검)
// 회원·웹하드 담당자·웹하드 서버(API)·최고 관리자·외부 연동(지급대행·PG·쿠폰 공급사)이 하는 일을 무작위 순서로 수천 번 실행하고,
// 매 단계마다 원장이 깨지지 않았는지(잔액·재고·전환 합계·확정 요청·정산서·출금 상태 등) 확인한다. 시간도 앞으로 흘려 기한·주기를 넘긴다.
// 서버와 같게: 기능이 실패하면 그 요청의 변경을 모두 되돌린다(실패해도 남기는 변경 keep 제외).
//   실행: node tools/fuzz.mjs [시드=1] [단계=3000]       (npm run fuzz)
import { dispatch } from '../actions.js';
import { finishJob, pendingJobs } from '../provider-jobs.mjs';
import * as S from '../state.js';

// ───────── 시간 흘리기: Date.now()와 new Date()에만 더한다 ─────────
const RealDate = globalThis.Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...args) { super(...(args.length ? args : [RealDate.now() + offset])); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = FakeDate;

export function runFuzz(seed = 1, steps = 3000, { log = () => {} } = {}) {
  offset = 0;
  let r = seed >>> 0 || 1;
  const rand = () => { r ^= r << 13; r >>>= 0; r ^= r >>> 17; r ^= r << 5; r >>>= 0; return r / 4294967296; };
  const pick = list => list[Math.floor(rand() * list.length)];
  const chance = p => rand() < p;
  const amountOf = (min, max, unit = 1) => Math.max(min, Math.round((min + rand() * (max - min)) / unit) * unit);

  let state = S.normalize(S.freshState(), false);
  Object.assign(state.settings, { requireStaffTotp: false, payoutMode: 'api', payoutAutoLimit: 20000, withdrawHoldHours: 0 });
  for (const partner of state.partners) { partner.reviewOver = 150000; partner.dailyLimit = 600000; partner.creditLimit = 0; }
  // 호출 방식(포인트리 호환 규격) 웹하드 하나: 우리가 웹하드를 부르는 대신, 아래 wh(가짜 웹하드 장부)에 차감·복원을 기록해 양쪽이 맞는지 본다.
  const CALL = S.createPartner(state, 'a1', { name: '호출디스크', divisor: 2, min: 1000 }).id;
  S.updatePartner(state, 'a1', CALL, { divisor: 2, min: 1000, active: true, flow: 'call', adapter: 'pointree', callUrl: 'https://wh.example.com/point.php', feeRate: 30, autoApprove: true, dailyLimit: 600000, reviewOver: 150000 });
  const wh = new Map(); // 교환 고유키 → { source, deducted, restored }
  // 회원마다 확정할 전환을 넉넉히 주기 위해 계좌·연결은 시드 데이터 그대로 쓴다.
  const skus = Object.fromEntries(state.products.map((p, i) => [p.id, i % 4 === 3 ? null : 'SKU-' + p.id]).filter(([, v]) => v));
  const options = { demo: false, coupon: true, couponSkus: skus, emailVerify: false, pg: row => ({ orderId: row.id, amount: row.points }), pgCancel: false };

  const stats = { ok: 0, failed: 0, byOp: {} };
  const failures = [];
  let transferSeq = 0;
  const transferTotals = new Map(); // partner:transferId → { points, source }
  let stockBase = null; // 상품별 (재고 + 진행/완료 쿠폰 수) — 관리자가 재고를 바꾸면 다시 잡는다

  const users = () => state.accounts.filter(a => a.role === 'user' && a.status === 'active');
  const anyUser = () => pick(state.accounts.filter(a => a.role === 'user'));
  const linkedUser = partnerId => pick(users().filter(a => a.links?.[partnerId]?.verified)) ?? null;
  const rows = (filter) => state.transactions.filter(filter);
  const exchangePartners = () => state.partners.map(p => p.id);
  const manager = partnerId => state.accounts.find(a => a.role === 'partner' && a.partnerId === partnerId && a.status === 'active');
  const reviewerOf = partnerId => pick([S.apiActor(partnerId), manager(partnerId)?.id ?? S.apiActor(partnerId), 'a1']);

  const recount = () => {
    const counts = {};
    for (const p of state.products) counts[p.id] = p.stock;
    for (const row of state.transactions) if (row.type === 'coupon' && ['pending', 'complete'].includes(row.status) && row.product in counts) counts[row.product]++;
    return counts;
  };

  // 한 동작 = 서버의 한 요청. 실패하면 되돌린다.
  function act(name, fn) {
    const backup = JSON.stringify(state);
    try {
      fn();
      stats.ok++;
      (stats.byOp[name] ??= { ok: 0, fail: 0 }).ok++;
      return true;
    } catch (error) {
      if (!(error instanceof S.AppError)) throw Object.assign(error, { op: name });
      if (!error.keep) state = JSON.parse(backup);
      stats.failed++;
      (stats.byOp[name] ??= { ok: 0, fail: 0 }).fail++;
      return false;
    }
  }
  const call = (actor, op, payload) => dispatch(state, actor, op, payload, options);

  const actions = [
    // ── 웹하드 서버 → 전환 전송
    [14, 'transferIn', () => {
      const partnerId = pick(exchangePartners());
      const member = linkedUser(partnerId);
      if (!member) return;
      const dup = chance(0.15) && transferTotals.size;
      const key = dup ? pick([...transferTotals.keys()].filter(k => k.startsWith(partnerId + ':'))) : null;
      if (key) {
        const { points, source, member: loginId } = transferTotals.get(key);
        S.transferIn(state, partnerId, { transferId: key.split(':')[1], member: loginId, source, points: chance(0.2) ? points + 1 : points });
        return;
      }
      const source = amountOf(1000, 120000, 100);
      const points = Math.max(1, Math.floor(source / pick([1, 2, 4])));
      const transferId = `T${++transferSeq}`;
      const loginId = member.links[partnerId].loginId;
      S.transferIn(state, partnerId, { transferId, member: loginId, source, points });
      transferTotals.set(`${partnerId}:${transferId}`, { points, source, member: loginId });
    }],
    [10, 'requestConfirm', () => {
      const member = pick(users());
      const partnerId = pick(exchangePartners());
      const held = S.unconfirmedFor(state, member.id, partnerId);
      call(member.id, 'requestConfirm', { partnerId, amount: chance(0.5) ? held : amountOf(1, Math.max(1, held)) });
    }],
    [3, 'requestConfirmAll', () => call(pick(users()).id, 'requestConfirmAll', {})],
    [12, 'approveConfirm', () => {
      const item = pick(state.confirmations.filter(c => c.status === 'pending'));
      if (!item) return;
      const actor = item.partnerApproved ? 'a1' : reviewerOf(item.partner);
      if (actor.startsWith('api:')) S.approveConfirm(state, actor, item.id); else call(actor, 'approveConfirm', { id: item.id });
    }],
    [4, 'rejectConfirm', () => {
      const item = pick(state.confirmations.filter(c => c.status === 'pending'));
      if (!item) return;
      const actor = reviewerOf(item.partner);
      if (actor.startsWith('api:')) S.rejectConfirm(state, actor, item.id, '잔액 부족'); else call(actor, 'rejectConfirm', { id: item.id, reason: '잔액 부족' });
    }],
    [3, 'cancelTransfer', () => {
      const row = pick(rows(t => t.type === 'exchange' && t.transferId && t.status === 'held'));
      if (!row) return;
      const actor = reviewerOf(row.partner);
      if (actor.startsWith('api:')) S.cancelTransfer(state, actor, row.transferId, '주문 취소', row.partner);
      else call(actor, 'cancelTransfer', { transferId: row.transferId, reason: '주문 취소', partnerId: row.partner });
    }],
    [3, 'reverseExchange', () => {
      const row = pick(rows(t => t.type === 'exchange' && t.status === 'complete' && !t.reversed));
      if (!row) return;
      const actor = reviewerOf(row.partner);
      if (actor.startsWith('api:')) S.reverseExchange(state, actor, row.id, '판매 취소'); else call(actor, 'reverseExchange', { id: row.id, reason: '판매 취소' });
    }],
    // ── 호출 방식 웹하드 (회원이 스마일 포인트에서 신청 → 웹하드 차감 → 미확정 적립)
    [4, 'callLink', () => {
      const member = pick(users().filter(a => !a.links?.[CALL]?.verified));
      if (!member) return;
      const started = S.callLinkStart(state, member.id, CALL, 'wh_' + member.id);
      S.callLinkFinish(state, member.id, CALL, started.loginId, 5000000);
      state.webhardBalances[S.ledgerKey(CALL, started.loginId)] = 100000000; // 이 시뮬레이션은 모의 잔액 모드라, 신청이 잔액 부족으로만 끝나지 않게 넉넉히 둔다
    }],
    [10, 'callExchange', () => {
      const member = linkedUser(CALL);
      if (!member) return;
      const attempt = S.callExchangeStart(state, member.id, CALL, amountOf(1000, 150000));
      const fate = rand();
      if (fate < 0.7) { wh.set(attempt.id, { source: attempt.source, deducted: true }); S.callExchangeFinish(state, attempt.id, { result: 'ok', balance: 1000000 }); }
      else if (fate < 0.8) S.callExchangeFinish(state, attempt.id, { result: 'refused', code: '04', message: '포인트 부족' });
      else { wh.set(attempt.id, { source: attempt.source, deducted: chance(0.5) }); S.callExchangeFinish(state, attempt.id, { result: 'unknown', error: 'TIMEOUT' }); } // 응답 없음: 차감됐을 수도, 아닐 수도
    }],
    // 서버의 상태 통지 전송을 흉내 낸다: 웹하드 장부에 반영하고 결과를 기록한다 (모르는 교환 고유키면 웹하드가 09로 거절)
    [12, 'callDeliver', () => {
      const hook = pick((state.webhooks ?? []).filter(h => h.partner === CALL && h.event.startsWith('transfer.') && ['queued', 'retry'].includes(h.status)));
      if (!hook) return;
      hook.attempts = (hook.attempts ?? 0) + 1;
      if (chance(0.15)) { hook.status = 'retry'; return; } // 일시 장애 → 다음에 다시
      const entry = wh.get(hook.data.transferId);
      const ok = !!entry?.deducted;
      if (ok && hook.event === 'transfer.canceled') entry.restored = true;
      hook.status = ok ? 'delivered' : 'failed';
      S.callNoticeDone(state, hook, { ok, final: !ok, code: ok ? '00' : '09' });
    }],
    [3, 'resolveCallAttempt', () => {
      const attempt = pick((state.callAttempts ?? []).filter(item => item.status === 'unknown'));
      if (!attempt) return;
      const entry = wh.get(attempt.id);
      call('a1', 'resolveCallAttempt', { id: attempt.id, outcome: entry?.deducted && !entry.restored ? 'credit' : 'void', note: '웹하드 담당자 확인' }); // 운영팀은 웹하드에 확인한 사실대로 정한다
    }],
    [4, 'cancelMyTransfer', () => { const row = pick(rows(t => t.type === 'exchange' && t.call && t.status === 'held')); if (row) call(row.userId, 'cancelMyTransfer', { partnerId: row.partner, transferId: row.transferId }); }],
    [2, 'setMemberFees', () => call('a1', 'setMemberFees', { userId: anyUser().id, withdraw: pick(['', 0, 2.5, 10]), gift: pick(['', 0, 5]) })],
    // ── 회원
    [8, 'withdraw', () => { const m = pick(users()); const bal = S.balances(state, m.id); call(m.id, 'withdraw', { amount: chance(0.7) ? Math.max(10000, Math.floor(bal.withdrawable * rand())) : amountOf(5000, 600000) }); }],
    [8, 'order', () => call(pick(users()).id, 'order', { productId: pick(state.products).id, quantity: pick([1, 1, 2, 5, 6]) })],
    [5, 'charge', () => call(pick(users()).id, 'charge', { amount: amountOf(500, 600000, 100), method: pick(['card', 'easy', 'transfer']) })],
    [4, 'gift', () => { const from = pick(users()); const to = pick(users()); call(from.id, 'gift', { email: to.email, amount: amountOf(500, 30000), message: '선물' }); }],
    [4, 'attend', () => call(pick(users()).id, 'attend', {})],
    [3, 'cancel', () => { const row = pick(rows(t => t.status === 'pending' && ['withdrawal', 'exchange'].includes(t.type))); if (row) call(row.userId, 'cancel', { id: row.id }); }],
    [4, 'revealCoupon', () => { const row = pick(rows(t => t.type === 'coupon' && t.status === 'complete')); if (row) call(row.userId, 'revealCoupon', { id: row.id }); }],
    [3, 'setCouponUsed', () => { const row = pick(rows(t => t.type === 'coupon' && t.status === 'complete')); if (row) call(row.userId, 'setCouponUsed', { id: row.id, used: chance(0.8) }); }],
    [4, 'cancelCoupon', () => {
      const row = pick(rows(t => t.type === 'coupon' && ['pending', 'complete'].includes(t.status)));
      if (row) call(chance(0.5) ? 'a1' : row.userId, 'cancelCoupon', { id: row.id, reason: '요청' });
    }],
    [2, 'setBank', () => { const m = pick(users()); call(m.id, 'setBank', { bank: '국민은행', number: String(1000000000 + Math.floor(rand() * 8999999999)), holder: m.name }); }],
    [2, 'confirmBank', () => { const m = pick(users().filter(a => a.bankRequest)); if (m) call(m.id, 'confirmBank', { code: chance(0.8) ? m.bankRequest.code : '0000' }); }],
    [1, 'deleteAccount', () => { const m = pick(users()); if (m && m.id !== 'u1') call(m.id, 'deleteAccount', { confirm: '탈퇴', password: m.id.startsWith('u') && /^u\d$/.test(m.id) ? 'smile1234' : 'abcd1234' }); }],
    [2, 'signup', () => {
      const n = state.accounts.length;
      const referrer = chance(0.7) ? pick(users()) : null; // 추천인 코드로 가입 → 첫 교환 완료 시 추천 보너스
      const r = call(null, 'signup', { name: '새회원' + n, email: `fz${n}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true, ...(referrer ? { referral: referrer.referral } : {}) });
      const id = r?.id ?? state.session?.accountId;
      state.session = null;
      if (id && chance(0.8)) {
        const partnerId = pick(exchangePartners());
        const sent = S.linkPartner(state, id, partnerId, 'fz' + n + partnerId);
        S.confirmLink(state, id, partnerId, sent.code);
      }
    }],
    // ── 외부 연동 결과
    [8, 'payoutWorker', () => {
      for (const row of S.payoutQueue(state).slice(0, 3)) {
        S.payoutSending(state, row.id, '모의');
        const roll = rand();
        if (roll < 0.6) S.payoutResult(state, row.id, { ok: true, ref: 'TK-' + row.id });
        else if (roll < 0.8) S.payoutResult(state, row.id, { ok: false, error: '수취 계좌 오류' });
        else if (roll < 0.9) S.payoutChecking(state, row.id, '응답 없음');
        else S.payoutSent(state, row.id, { ref: 'TK-' + row.id, provider: '모의' });
      }
    }],
    [3, 'payoutNotice', () => {
      const row = pick(rows(t => t.type === 'withdrawal' && t.status === 'processing' && ['sent', 'checking'].includes(t.payout?.status)));
      if (row) S.payoutResult(state, row.id, { ok: chance(0.7), error: '예금주 상이' });
    }],
    [4, 'retryPayout', () => {
      const row = pick(rows(t => t.type === 'withdrawal' && t.status === 'processing' && ['failed', 'checking'].includes(t.payout?.status)));
      if (row) call('a1', 'retryPayout', { id: row.id }), options.payoutCheck = undefined;
    }],
    [3, 'retryPayoutChecked', () => {
      const row = pick(rows(t => t.type === 'withdrawal' && t.status === 'processing' && ['failed', 'checking'].includes(t.payout?.status)));
      if (!row) return;
      dispatch(state, 'a1', 'retryPayout', { id: row.id }, { ...options, payoutCheck: { state: pick(['paid', 'failed', 'accepted', 'none', 'unknown']), ref: 'X' } });
    }],
    [3, 'refundPayout', () => { const row = pick(rows(t => t.type === 'withdrawal' && t.payout?.status === 'failed' && t.status === 'processing')); if (row) call('a1', pick(['refundPayout', 'completePayout']), { id: row.id, reason: '계좌 오류' }); }],
    [2, 'resolvePayout', () => { const row = pick(rows(t => t.type === 'withdrawal' && t.payout?.status === 'checking' && t.status === 'processing')); if (row) call('a1', 'resolvePayout', { id: row.id, outcome: pick(['paid', 'unpaid']), note: '관리 화면 확인' }); }],
    [6, 'reviewWithdrawal', () => { const row = pick(rows(t => t.type === 'withdrawal' && t.status === 'pending')); if (row) call('a1', 'review', { id: row.id, status: chance(0.8) ? 'complete' : 'rejected', reason: '확인' }); }],
    [6, 'pgResult', () => {
      const row = pick(rows(t => t.type === 'charge' && t.status === 'pending'));
      if (!row) return;
      const roll = rand();
      if (roll < 0.6) S.completeCharge(state, row.id, { amount: chance(0.95) ? row.points : row.points + 1, provider: '토스', ref: 'pk' });
      else if (roll < 0.8) S.failCharge(state, row.id, '카드 거절');
      else call(row.userId, 'closeCharge', { id: row.id });
    }],
    [2, 'cancelCharge', () => { const row = pick(rows(t => t.type === 'charge' && t.status === 'complete')); if (row) call('a1', 'cancelCharge', { id: row.id, reason: '요청' }); }],
    [7, 'voucherWorker', () => {
      for (const job of pendingJobs(state, 'voucher').slice(0, 4)) {
        const issue = job.operation === 'issue';
        const ok = chance(0.8);
        act('voucherResult', () => finishJob(state, 'voucher', { id: job.id, operation: job.operation, result: issue ? (ok ? 'issued' : 'not_issued') : (ok ? 'canceled' : 'not_canceled'),
          code: 'CODE-' + job.id, expires: new Date(Date.now() + (chance(0.95) ? 30 : -1) * 86400000).toISOString() }));
      }
    }],
    // ── 9차 추가: 이전 방식 교환·일괄 처리·연결·이벤트·정산서 확인·계좌 승인·운영진 정지
    [5, 'exchange', () => { const m = pick(users()); const partnerId = pick(Object.keys(m.links ?? {}).filter(id => m.links[id].verified)); if (partnerId) call(m.id, 'exchange', { partnerId, amount: pick([1000, 2000, 5000, 10000, 33000]) }); }],
    [3, 'bulkReview', () => { const list = rows(t => t.status === 'pending' && ['exchange', 'withdrawal'].includes(t.type)).slice(0, 4); if (list.length) call(pick(['a1', manager(list[0].partner ?? 'green')?.id ?? 'a1']), 'bulkReview', { ids: list.map(t => t.id), status: pick(['complete', 'rejected']), reason: '일괄 처리' }); }],
    [2, 'approveConfirms', () => { const list = state.confirmations.filter(c => c.status === 'pending').slice(0, 3); if (list.length) call(chance(0.5) ? 'a1' : manager(list[0].partner)?.id ?? 'a1', 'approveConfirms', { ids: list.map(c => c.id) }); }],
    [1, 'resendConfirm', () => { const item = pick(state.confirmations.filter(c => c.status === 'pending')); if (item) call('a1', 'resendConfirm', { id: item.id }); }],
    [2, 'partnerTransfer', () => { const partnerId = pick(exchangePartners()); const m = linkedUser(partnerId); const mgr = manager(partnerId); if (!m || !mgr) return; const points = amountOf(1000, 30000); const transferId = `M${++transferSeq}`; call(mgr.id, 'partnerTransfer', { transferId, member: m.links[partnerId].loginId, source: points, points }); transferTotals.set(`${partnerId}:${transferId}`, { points, source: points, member: m.links[partnerId].loginId }); }],
    [2, 'linkPartner', () => { const m = pick(users()); const partnerId = pick(exchangePartners()); if (m.links?.[partnerId]?.verified) return; const sent = call(m.id, 'linkPartner', { partnerId, loginId: 'lk' + m.id + partnerId }); if (chance(0.8)) call(m.id, 'confirmLink', { partnerId, code: chance(0.9) ? sent.code : '000000' }); }],
    [1, 'unlinkPartner', () => { const m = pick(users()); const partnerId = pick(Object.keys(m.links ?? {})); if (partnerId) call(m.id, 'unlinkPartner', { partnerId }); }],
    [1, 'createEvent', () => call('a1', 'createEvent', { partner: pick(exchangePartners()), rate: pick([5, 10, 30]), until: S.dayAdd(S.kstDay(), pick([1, 7, 30])), firstOnly: chance(0.3) })],
    [1, 'setEventActive', () => { const e = pick(state.events ?? []); if (e) call('a1', 'setEventActive', { id: e.id, active: chance(0.5) }); }],
    [1, 'ackStatement', () => { const item = pick(state.statements.filter(x => x.status !== 'canceled')); const mgr = item && manager(item.partner); if (mgr) call(mgr.id, chance(0.7) ? 'ackStatement' : 'disputeStatement', { id: item.id, message: '금액 확인 요청' }); }],
    [1, 'approveBank', () => { const m = pick(users().filter(a => a.bankRequest)); if (m) call('a1', chance(0.6) ? 'approveBank' : 'adjust', { userId: m.id, amount: 1000, reason: '확인' }); }],
    [1, 'cancelBankRequest', () => { const m = pick(users().filter(a => a.bankRequest)); if (m) call(m.id, 'cancelBankRequest', {}); }],
    [1, 'setStaffStatus', () => { const mgr = pick(state.accounts.filter(a => a.role === 'partner')); if (mgr) call('a1', 'setStaffStatus', { id: mgr.id, status: pick(['active', 'active', 'suspended']) }); }],
    [1, 'openTicket', () => { const m = pick(users()); const row = pick(rows(t => t.userId === m.id)); call(m.id, 'openTicket', { category: pick(['교환', '출금', '기타']), transaction: row?.id ?? '', message: '확인 부탁드립니다' }); }],
    [1, 'replyTicket', () => { const t = pick(state.tickets.filter(x => !x.reply)); if (t) call('a1', 'replyTicket', { id: t.id, reply: '확인했습니다' }); }],
    [2, 'resolveCoupon', () => {
      const row = pick(rows(t => t.type === 'coupon' && t.status === 'pending' && t.fulfillment));
      if (row) call('a1', 'resolveCoupon', { id: row.id, outcome: pick(['issued', 'refund']), code: 'MANUAL-' + row.id, expires: new Date(Date.now() + (chance(0.9) ? 20 : -2) * 86400000).toISOString().slice(0, 10), note: chance(0.9) ? '공급사 화면 확인' : '' });
    }],
    // ── 최고 관리자
    [3, 'issueStatement', () => {
      const partnerId = pick(exchangePartners());
      const period = pick(S.statementPeriods(state, partnerId).filter(p => !p.current && !p.record));
      if (period) call('a1', 'issueStatement', { partnerId, from: period.from });
    }],
    [2, 'markStatementPaid', () => { const item = pick(state.statements.filter(s => s.status === 'issued')); if (item) call('a1', 'markStatementPaid', { id: item.id, amount: chance(0.8) ? item.points : item.points - 100, memo: chance(0.5) ? '일부 입금' : '' }); }],
    [1, 'cancelStatement', () => { const item = pick(state.statements.filter(s => s.status === 'issued')); if (item) call('a1', 'cancelStatement', { id: item.id, reason: '재발행' }); }],
    [2, 'adjust', () => call('a1', 'adjust', { userId: anyUser().id, amount: pick([5000, -3000, 20000, -50000]), reason: '조정' })],
    [1, 'setMemberStatus', () => call('a1', 'setMemberStatus', { userId: anyUser().id, status: pick(['active', 'suspended', 'active']) })],
    [1, 'updateProduct', () => { const p = pick(state.products); call('a1', 'updateProduct', { productId: p.id, cost: p.cost, stock: amountOf(0, 30), active: chance(0.9), supplyPrice: p.supplyPrice }); stockBase = null; }],
    [1, 'updatePartner', () => { const p = pick(state.partners); call('a1', 'updatePartner', { partnerId: p.id, divisor: p.divisor, min: p.min, active: chance(0.85), dailyLimit: p.dailyLimit, reviewOver: p.reviewOver, creditLimit: pick([0, 0, 300000]), flow: p.flow, settleCycle: pick(['weekly', 'semimonthly', 'monthly']), settleDue: 10, ...(p.flow === 'call' ? { callUrl: p.callUrl, feeRate: pick([0, 30, 50, 12.5]), autoApprove: chance(0.7) } : {}) }); }],
    [2, 'updateSettings', () => call('a1', 'updateSettings', { ...state.settings, withdrawHoldHours: pick([0, 0, 24]), rewardCashout: chance(0.3), payoutAutoLimit: pick([0, 20000]), giftFeeRate: pick([0, 0, 3, 10]) })],
    // ── 시간
    [3, 'time', () => { offset += pick([3600000, 6 * 3600000, 86400000, 3 * 86400000, 9 * 86400000]); }],
  ];
  const total = actions.reduce((s, [w]) => s + w, 0);
  const choose = () => { let x = rand() * total; for (const item of actions) { x -= item[0]; if (x < 0) return item; } return actions.at(-1); };

  // ───────── 불변식 ─────────
  function check(step, op) {
    const problems = [];
    const bad = (what, detail) => problems.push(`${what}: ${JSON.stringify(detail).slice(0, 300)}`);
    const ids = new Set();
    for (const row of state.transactions) {
      if (ids.has(row.id)) bad('거래번호 중복', row.id);
      ids.add(row.id);
      if (!Number.isSafeInteger(row.points) || (row.type !== 'adjust' && row.points <= 0)) bad('잘못된 포인트', row);
      if (row.type === 'withdrawal') {
        if (row.status === 'processing' && !row.payout) bad('이체 중인데 지급 정보 없음', row);
        if (row.status === 'complete' && row.payout && row.payout.status !== 'paid') bad('출금 완료인데 지급 상태가 다름', row);
        if (row.status === 'processing' && row.payout?.status === 'paid') bad('입금 완료인데 출금이 이체 중', row);
        if (!(row.fee >= 0 && row.fee < row.points)) bad('수수료 이상', row);
      }
      if (row.type === 'coupon') {
        if (row.status === 'complete' && row.fulfillment && !row.coupon?.code) bad('발행 완료 쿠폰에 번호 없음', row);
        const paid = row.paid ? row.paid.charge + row.paid.bonus + row.paid.point : row.points;
        if (paid !== row.points || (row.paid && Object.values(row.paid).some(v => v < 0))) bad('쿠폰 결제 내역 합계 불일치', row);
      }
      if (row.type === 'exchange' && row.status === 'confirming' && !state.confirmations.some(c => c.id === row.confirmId && c.status === 'pending')) bad('승인 대기 전환인데 대기 중인 확정 요청 없음', row);
    }
    for (const account of state.accounts.filter(a => a.role === 'user')) {
      const b = S.balances(state, account.id);
      for (const [key, value] of Object.entries(b)) if (!Number.isFinite(value)) bad('잔액 계산 오류', { id: account.id, key, value });
      const negativeAllowed = state.transactions.some(t => t.userId === account.id && t.type === 'reversal');
      if (b.available < 0 && !negativeAllowed) bad('회수 없이 잔액 마이너스', { id: account.id, b });
      if (b.withdrawable < 0 || b.withdrawable > Math.max(0, b.available)) bad('출금 가능 포인트 범위 이상', { id: account.id, b });
      if (b.charged > Math.max(0, b.available) + b.reserved && !negativeAllowed) bad('충전 포인트가 잔액보다 큼', { id: account.id, b });
    }
    for (const account of state.accounts.filter(a => a.status === 'deleted')) {
      // 탈퇴 뒤 운영팀이 공급사 주문을 취소하는 쿠폰(발행 대기 → 취소 요청)은 남을 수 있다.
      const open = state.transactions.filter(t => t.userId === account.id && (['pending', 'processing', 'held', 'confirming'].includes(t.status)) && !(t.type === 'reward' && t.hold) && !(t.type === 'coupon' && t.fulfillment?.operation === 'cancel'));
      if (state.notifications.some(n => n.to === account.id)) bad('탈퇴 회원에게 알림이 쌓임', account.id);
      if (open.length) bad('탈퇴 회원에게 진행 중인 거래가 남음', { id: account.id, rows: open.map(t => `${t.id}:${t.type}:${t.status}`) });
      if (account.email.includes('@example.com') || account.bank) bad('탈퇴 회원 개인정보가 남음', account.id);
    }
    // 추천 보너스: 피추천인이 조건(완료 교환 + 누적 기준)을 잃으면 보너스가 남아 있으면 안 되고, 조건을 갖췄는데 회수돼 있으면 안 된다
    const need = Math.max(0, state.settings.bonusMinExchange ?? 0);
    for (const reward of state.transactions.filter(t => t.type === 'reward' && t.bonus === 'referral' && t.referee)) {
      const owner = state.accounts.find(a => a.id === reward.referee);
      const qualified = state.transactions.some(t => t.userId === owner.id && t.type === 'exchange' && t.status === 'complete' && !t.reversed) && S.exchangedTotal(state, owner.id) >= need;
      if (!reward.clawed && !qualified) bad('조건을 잃은 피추천인의 추천 보너스가 남음', { reward: reward.id, referee: owner.id });
      const live = state.transactions.filter(t => t.type === 'reward' && t.bonus === 'referral' && t.referee === owner.id && !t.clawed).length;
      if (live > 1) bad('한 피추천인에게 추천 보너스가 두 번 지급됨', { referee: owner.id, live });
    }
    // 이벤트 추가 적립: 되돌린 합계가 적립액을 넘지 않고, 근거 교환이 모두 회수되면 전액 되돌린다
    for (const reward of state.transactions.filter(t => t.type === 'reward' && t.event && t.refs)) {
      const clawed = state.transactions.filter(t => t.type === 'reversal' && t.ref === reward.id).reduce((sum, t) => sum + t.points, 0);
      if (clawed > reward.points) bad('추가 적립보다 많이 회수', { reward: reward.id, clawed });
      if (reward.refs.every(id => state.transactions.find(t => t.id === id)?.reversed) && clawed !== reward.points) bad('근거 교환이 모두 회수됐는데 추가 적립이 남음', { reward: reward.id, points: reward.points, clawed });
      const expected = Math.floor(reward.refs.reduce((sum, id) => sum + (state.transactions.find(t => t.id === id)?.points ?? 0), 0) * reward.rate / 100);
      if (expected !== reward.points) bad('추가 적립액이 근거 교환 × 적립률과 다름', { reward: reward.id, points: reward.points, expected });
    }
    for (const item of state.confirmations) {
      const linked = item.rows.map(id => state.transactions.find(t => t.id === id));
      const sum = linked.reduce((s, t) => s + (t?.points ?? 0), 0);
      // 거절된 요청의 행은 미확정으로 돌아가 다시 나눠 확정될 수 있으므로 대기·승인 건만 비교한다.
      if (item.status !== 'rejected' && sum !== item.points) bad('확정 요청 금액과 전환 행 합계 불일치', { item, sum });
      const expect = { pending: 'confirming', approved: 'complete' }[item.status];
      if (expect && linked.some(t => t?.status !== expect)) bad('확정 요청 상태와 전환 행 상태 불일치', { item: item.id, status: item.status, rows: linked.map(t => t?.status) });
      if (item.status === 'rejected' && linked.some(t => t?.status === 'confirming' && t.confirmId === item.id)) bad('거절된 확정 요청의 행이 승인 대기', item.id);
    }
    for (const [key, total] of transferTotals) {
      const [partnerId, transferId] = key.split(':');
      const view = S.transferView(state, partnerId, transferId);
      if (!view) continue; // 되돌려진 전송
      if (view.points !== total.points || view.source !== total.source) bad('전환 합계가 처음 전송과 다름 (나눠 확정 후)', { key, view, total });
    }
    const counts = recount();
    for (const product of state.products) {
      if (product.stock < 0) bad('재고 마이너스', product);
      if (stockBase && stockBase[product.id] !== counts[product.id]) bad('재고 + 판매 수 보존 깨짐', { product: product.id, before: stockBase[product.id], now: counts[product.id] });
    }
    stockBase = counts;
    for (const item of state.statements) {
      if (item.points !== item.gross - (item.deduct ?? 0) || item.points < 0) bad('정산서 금액 계산 불일치', item);
      const billed = state.transactions.filter(t => t.settled === item.id);
      if (item.status === 'canceled' && billed.length) bad('취소된 정산서에 교환이 남아 있음', { id: item.id, rows: billed.length });
      if (item.status === 'issued') {
        const own = billed.filter(t => t.status === 'complete' && !t.reversed);
        const points = own.reduce((s, t) => s + t.points, 0);
        if (points !== item.gross || own.length !== item.count) bad('발행 정산서와 들어간 교환 합계 불일치', { id: item.id, gross: item.gross, count: item.count, points, rows: own.length });
      }
    }
    // 같은 교환이 두 정산서에 청구되지 않는다: 기간이 겹치는 두 정산서가 있으면 날짜로 겹치는 교환이 어느 한쪽에만 있어야 한다.
    const active = state.statements.filter(s => s.status !== 'canceled');
    for (const row of state.transactions.filter(t => t.type === 'exchange' && t.status === 'complete' && !t.reversed)) {
      const day = S.kstDay(row.updated ?? row.date);
      const covering = active.filter(s => s.partner === row.partner && s.from <= day && day <= s.to);
      if (covering.length && !row.settled) bad('발행된 기간 안의 교환이 어느 정산서에도 없음', { id: row.id, day, covering: covering.map(s => s.id) });
      if (row.settled && !active.some(s => s.id === row.settled)) bad('없는 정산서를 가리키는 교환', { id: row.id, settled: row.settled });
    }
    for (const adj of state.settleAdjust ?? []) if (!(adj.points > 0)) bad('정산 조정 금액 이상', adj);
    // 선물: 보낸 금액 = 받은 금액 + 수수료
    const giftOut = state.transactions.filter(t => t.type === 'gift_out').reduce((sum, t) => sum + t.points - (t.fee ?? 0), 0);
    const giftIn = state.transactions.filter(t => t.type === 'gift_in').reduce((sum, t) => sum + t.points, 0);
    if (giftOut !== giftIn) bad('선물 보낸 금액(수수료 제외)과 받은 금액이 다름', { giftOut, giftIn });
    // 호출 방식 웹하드: 결과가 정해진 전환은 웹하드가 차감한 포인트와 우리가 적립한(취소하지 않은) 포인트가 같아야 한다
    const attemptBy = new Map((state.callAttempts ?? []).map(item => [item.id, item]));
    const cancelPending = new Set((state.webhooks ?? []).filter(h => h.partner === CALL && h.event === 'transfer.canceled' && ['queued', 'retry'].includes(h.status)).map(h => h.data?.transferId));
    const oursBy = new Map();
    for (const t of state.transactions) if (t.type === 'exchange' && t.partner === CALL && t.status !== 'canceled') oursBy.set(t.transferId, (oursBy.get(t.transferId) ?? 0) + t.source);
    for (const [id, entry] of wh) {
      const attempt = attemptBy.get(id);
      if (!attempt || ['calling', 'unknown'].includes(attempt.status) || cancelPending.has(id)) continue; // 확인 중이거나 취소 통지가 가는 중
      const ours = oursBy.get(id) ?? 0;
      const theirs = entry.deducted && !entry.restored ? entry.source : 0;
      if (ours !== theirs) bad('웹하드 차감과 우리 적립이 맞지 않음', { id, ours, theirs, status: attempt.status });
    }
    for (const row of state.transactions) if (row.type === 'exchange' && row.call && row.status !== 'canceled' && !wh.get(row.transferId)?.deducted) bad('웹하드가 차감하지 않은 전환이 적립됨', row.id);
    // 운영 서버의 원장 점검(state.js ledgerCheck)도 같은 상태에서 문제를 잡지 않아야 한다 (잘못 잡으면 운영팀에 거짓 알림이 감)
    // (call_stuck은 '하루 넘게 확인되지 않음' 같은 시간 기준 알림이라, 시간을 며칠씩 건너뛰는 이 시뮬레이션에서는 뺀다)
    for (const item of S.ledgerCheck(state)) if (item.code !== 'call_stuck') bad('원장 점검: ' + item.title, item);
    if (problems.length) failures.push({ step, op, problems });
    return problems.length === 0;
  }

  check(0, 'start');
  for (let step = 1; step <= steps; step++) {
    const [, name, fn] = choose();
    act(name, fn);
    if (!check(step, name)) { log(`단계 ${step} (${name})에서 문제`, failures.at(-1).problems); if (failures.length >= 5) break; }
  }
  offset = 0;
  return { seed, steps, stats, failures, state };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('fuzz.mjs')) {
  const seed = Number(process.argv[2]) || 1;
  const steps = Number(process.argv[3]) || 3000;
  const { stats, failures, state } = runFuzz(seed, steps, { log: (title, problems) => console.log(`\n✗ ${title}\n  - ${problems.join('\n  - ')}`) });
  const top = Object.entries(stats.byOp).sort((a, b) => b[1].ok - a[1].ok).map(([k, v]) => `${k} ${v.ok}/${v.ok + v.fail}`).join(' · ');
  console.log(`\n시드 ${seed} · ${steps}단계 · 성공 ${stats.ok} · 거절 ${stats.failed} · 거래 ${state.transactions.length}건 · 정산서 ${state.statements.length}건`);
  console.log(top);
  console.log(failures.length ? `불변식 위반 ${failures.length}건` : '불변식 위반 없음');
  globalThis.Date = RealDate;
  process.exit(failures.length ? 1 : 0);
}
