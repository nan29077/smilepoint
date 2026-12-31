import { AppError, account, kstDay, mobileNumber, notify, queueTransactionAlert } from './state.js';
// 알림톡 템플릿 변수 (공급사에 등록한 템플릿의 #{변수}와 맞춘다)
function alertParams(state, row, member) {
  const params = { name: member.name, transactionId: row.id, points: row.points, date: kstDay(row.updated ?? row.date) }; // 회원에게 그대로 보이는 값이라 한국 날짜(YYYY-MM-DD)로 보낸다
  if (row.type === 'withdrawal') Object.assign(params, { amount: row.points - (row.fee ?? 0), bank: row.bank ?? '', ...(row.reason ? { reason: row.reason } : {}) });
  if (row.type === 'coupon') Object.assign(params, { product: state.products.find(item => item.id === row.product)?.name ?? '', ...(row.coupon?.expires ? { expires: kstDay(row.coupon.expires) } : {}) });
  return params;
}
// 공급사 작업이 이 시간 넘게 끝나지 않으면 운영팀에 한 번 알린다.
export const STALE_JOB_MS = 30 * 60000;
export function staleVoucherJobs(state, now = Date.now()) {
  const stale = state.transactions.filter(row => row.type === 'coupon' && row.status === 'pending' && row.fulfillment && !row.fulfillment.staleNotice
    && now - Date.parse(row.fulfillment.requestedAt ?? row.date) > STALE_JOB_MS);
  for (const row of stale) {
    row.fulfillment.staleNotice = true;
    notify(state, 'admin', `쿠폰 ${row.fulfillment.operation === 'cancel' ? '취소' : '발행'} 결과가 30분 넘게 오지 않았습니다: ${row.id} · 공급사 커넥터 상태를 확인해 주세요.`, 'app/admin/orders');
  }
  return stale.length;
}

// 계약 후 설치하는 공급사 커넥터가 이 규격을 공급사의 API로 변환한다.
export function providerConfig(env, demo) {
  const options = { voucher: '', alimtalk: '', skus: Object.create(null) };
  if (demo) return options;
  for (const [channel, prefix] of [['voucher', 'VOUCHER'], ['alimtalk', 'ALIMTALK']]) {
    if (env[prefix + '_ENABLED'] !== 'on') continue;
    const token = env[prefix + '_CONNECTOR_TOKEN'];
    if (!token || token.length < 32) throw new Error(prefix + ' 연결 키는 32자 이상이어야 합니다.');
    options[channel] = token;
  }
  if (options.voucher && options.voucher === options.alimtalk) throw new Error('채널마다 다른 연결 키가 필요합니다.');
  if (options.voucher) {
    // 상품별 공급사 코드는 최고 관리자 > 상품 관리에서 넣는다. VOUCHER_PRODUCT_MAP은 화면에서 코드를 넣지 않은 상품에 쓰는 보조 값이라 비워 둘 수 있다.
    let map;
    try { map = JSON.parse(env.VOUCHER_PRODUCT_MAP || '{}'); }
    catch { throw new Error('VOUCHER_PRODUCT_MAP은 {"상품ID":"공급사 상품 코드"} 형식의 JSON이어야 합니다.'); }
    if (!map || Array.isArray(map) || typeof map !== 'object') throw new Error('VOUCHER_PRODUCT_MAP은 {"상품ID":"공급사 상품 코드"} 형식의 JSON이어야 합니다.');
    for (const [product, sku] of Object.entries(map)) {
      if (typeof sku !== 'string' || !sku.trim() || sku.length > 128) throw new Error('공급사 상품 코드를 확인해 주세요.');
      options.skus[product] = sku.trim();
    }
  }
  return options;
}

function jobFor(state, channel, row) {
  if (channel === 'voucher' && row.status === 'pending' && row.fulfillment) {
    const { operation, sku } = row.fulfillment;
    return { id: row.id, operation, sku, ...(row.fulfillment.review ? { review: row.fulfillment.review } : {}) };
  }
  if (channel === 'alimtalk' && row.alert?.status === 'queued' && Date.now() - Date.parse(row.alert.date) < 86400000) {
    const member = account(state, row.userId);
    const phone = mobileNumber(member?.phone);
    // 커넥터는 이 번호와 템플릿 변수(params)로 공급사 알림톡 API를 호출한다.
    if (member?.status === 'active' && member.notify?.alimtalk === true && phone)
      return { id: row.id, operation: row.alert.event, recipientId: member.id, phone, params: alertParams(state, row, member) };
  }
}

export function pendingJobs(state, channel, after = '') {
  // 거래번호(SP-9999 → SP-10000)는 글자 순서가 아니라 숫자 순서로 비교한다. 글자 순서로는 자릿수가 늘 때 새 작업이 누락된다.
  const order = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
  return state.transactions.filter(row => !after || order(row.id, after) > 0).map(row => jobFor(state, channel, row))
    .filter(Boolean).sort((a, b) => order(a.id, b.id)).slice(0, 50);
}

export function finishJob(state, channel, body) {
  const { id, operation, result } = body;
  const row = state.transactions.find(item => item.id === id);
  if (!row) throw new AppError('거래가 없습니다.', 404);
  if (channel === 'alimtalk') {
    if (!row.alert || row.alert.event !== operation || !['sent', 'failed'].includes(result)) throw new AppError('알림 결과를 확인해 주세요.', 400);
    if (row.alert.status !== 'queued' && row.alert.status !== result) throw new AppError('이미 처리된 알림입니다.', 409);
    row.alert.status = result;
    return;
  }
  const f = row.fulfillment;
  if (!f || !['issue', 'cancel'].includes(operation)) throw new AppError('공급사 주문이 없습니다.', 404);
  const previous = f.results[operation];
  if (previous === result && previous) return;
  if (previous || row.status !== 'pending' || f.operation !== operation) throw new AppError('현재 주문 상태와 맞지 않습니다.', 409);
  if (!['issued', 'not_issued'].includes(result) && operation === 'issue' || !['canceled', 'not_canceled'].includes(result) && operation === 'cancel')
    throw new AppError('확정된 공급사 결과를 입력해 주세요.', 400);
  if (result === 'issued') {
    if (typeof body.code !== 'string' || !/^[A-Za-z0-9-]{4,128}$/.test(body.code) || !Number.isFinite(Date.parse(body.expires)))
      throw new AppError('발행 번호와 유효기간을 확인해 주세요.', 400);
    if (Date.parse(body.expires) <= Date.now()) {
      f.review = 'expired';
      return { review: true };
    }
    Object.assign(row.coupon, { code: body.code, expires: new Date(body.expires).toISOString() });
    queueTransactionAlert(state, row, 'voucher_issued');
  }
  // 발행 대기 중에 취소를 요청했는데 공급사가 이미 발행해 취소를 거절한 경우: 발행된 번호를 받아 회원에게 전달한다.
  if (operation === 'cancel' && result === 'not_canceled' && !row.coupon?.code) {
    if (typeof body.code !== 'string' || !/^[A-Za-z0-9-]{4,128}$/.test(body.code) || !(Date.parse(body.expires) > Date.now()))
      throw new AppError('발행된 쿠폰이라 취소가 거절된 경우 발행 번호(code)와 유효기간(expires)을 함께 보내 주세요.', 400);
    Object.assign(row.coupon, { code: body.code, expires: new Date(body.expires).toISOString() });
    f.results.issue ??= 'issued';
  }
  const refund = result === 'not_issued' || result === 'canceled';
  if (refund) {
    const product = state.products.find(item => item.id === row.product);
    if (product) product.stock++;
    row.coupon.code = '';
  }
  if (refund) queueTransactionAlert(state, row, 'voucher_refunded');
  row.status = refund ? 'canceled' : 'complete';
  row.updated = new Date().toISOString();
  delete f.review;
  f.results[operation] = result;
  notify(state, row.userId, { issued: '쿠폰·상품권이 발행되었습니다.', not_issued: '발행이 거절되어 포인트를 돌려드렸습니다.', canceled: '공급사 취소가 완료되어 포인트를 돌려드렸습니다.', not_canceled: f.abandonedIssue ? '쿠폰이 이미 발행되어 취소되지 않았어요. 쿠폰함에서 번호를 확인하세요.' : '공급사에서 취소를 거절했습니다. 고객센터에서 확인해 주세요.' }[result], 'app/user/coupons');
}
