import { AppError, account, notify, queueTransactionAlert } from './state.js';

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
    const map = JSON.parse(env.VOUCHER_PRODUCT_MAP || '{}');
    if (!map || Array.isArray(map) || typeof map !== 'object' || !Object.keys(map).length) throw new Error('계약 상품 코드를 지정해 주세요.');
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
    if (member?.status === 'active' && member.notify?.alimtalk === true)
      return { id: row.id, operation: row.alert.event, recipientId: member.id };
  }
}

export function pendingJobs(state, channel, after = '') {
  return state.transactions.filter(row => row.id > after).map(row => jobFor(state, channel, row))
    .filter(Boolean).sort((a, b) => a.id < b.id ? -1 : 1).slice(0, 50);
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
  const refund = result === 'not_issued' || result === 'canceled';
  if (refund) {
    const product = state.products.find(item => item.id === row.product);
    if (product) product.stock++;
    row.coupon.code = '';
  }
  row.status = refund ? 'canceled' : 'complete';
  row.updated = new Date().toISOString();
  delete f.review;
  f.results[operation] = result;
  notify(state, row.userId, { issued: '쿠폰·상품권이 발행되었습니다.', not_issued: '발행이 거절되어 포인트를 돌려드렸습니다.', canceled: '공급사 취소가 완료되어 포인트를 돌려드렸습니다.', not_canceled: '공급사에서 취소를 거절했습니다. 고객센터에서 확인해 주세요.' }[result], 'app/user/coupons');
}
