// PG(카드 결제) 어댑터 — 포인트 충전 결제를 승인·조회·취소한다.
//
// 기본 규격: 토스페이먼츠 결제창(v1) + 결제 승인 API.
//   .env: PG_PROVIDER=toss, TOSS_CLIENT_KEY(test_ck_… / live_ck_…), TOSS_SECRET_KEY(test_sk_… / live_sk_…)
//   흐름: 충전 신청(대기 원장) → 브라우저가 결제창을 띄움 → 성공 시 /pay/toss/success?paymentKey&orderId&amount 로 돌아옴
//         → 서버가 금액을 원장과 대조한 뒤 승인 API 호출 → 승인(DONE)되면 충전 완료
//   결제 상태 변경 웹훅(/pay/toss/webhook)은 본문을 믿지 않고 결제 조회 API로 다시 확인한다.
// 다른 PG와 계약하면 이 파일의 confirm / get / cancel 세 함수와 server.mjs의 결제창 정보만 규격에 맞게 고치면 된다.

const MODES = { test: '테스트', live: '실결제' };

export function createPg(env) {
  const provider = String(env.PG_PROVIDER ?? '').trim().toLowerCase();
  if (!provider || provider === 'off') return null;
  if (provider !== 'toss') throw new Error(`PG_PROVIDER=${provider}: 지원하는 PG는 toss(토스페이먼츠)입니다.`);
  const clientKey = String(env.TOSS_CLIENT_KEY ?? '').trim();
  const secretKey = String(env.TOSS_SECRET_KEY ?? '').trim();
  if (!clientKey || !secretKey) throw new Error('PG_PROVIDER=toss 에는 TOSS_CLIENT_KEY와 TOSS_SECRET_KEY가 모두 필요합니다.');
  const kind = key => (/^(test|live)_/.exec(key)?.[1] ?? '');
  if (kind(clientKey) && kind(secretKey) && kind(clientKey) !== kind(secretKey)) throw new Error('TOSS_CLIENT_KEY와 TOSS_SECRET_KEY의 테스트/라이브 구분이 서로 다릅니다.');
  const mode = kind(secretKey) || 'live';
  const base = String(env.TOSS_API_URL || 'https://api.tosspayments.com').replace(/\/$/, '');
  const timeout = Number(env.PG_TIMEOUT_MS || 10000);
  const auth = 'Basic ' + Buffer.from(secretKey + ':').toString('base64');
  const call = async (path, { method = 'GET', body, idempotency } = {}) => {
    const response = await fetch(base + path, {
      method, signal: AbortSignal.timeout(timeout),
      headers: { Authorization: auth, 'Content-Type': 'application/json', ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  };
  // 토스 결제 상태 → paid(승인 완료) | failed(실패·만료·중단) | canceled(취소) | pending(진행 중)
  const state = status => ({ DONE: 'paid', CANCELED: 'canceled', PARTIAL_CANCELED: 'canceled', ABORTED: 'failed', EXPIRED: 'failed' })[String(status ?? '').toUpperCase()] ?? 'pending';
  const view = data => ({ state: state(data.status), paymentKey: String(data.paymentKey ?? ''), orderId: String(data.orderId ?? ''), amount: Number(data.totalAmount ?? data.balanceAmount ?? 0), method: String(data.method ?? ''), raw: data.status });
  return {
    name: '토스페이먼츠', provider: 'toss', mode, modeLabel: MODES[mode], clientKey,
    script: 'https://js.tosspayments.com/v1/payment',
    csp: { script: 'https://js.tosspayments.com', frame: 'https://*.tosspayments.com', connect: 'https://*.tosspayments.com', img: 'https://*.tosspayments.com', form: 'https://*.tosspayments.com' },
    // 결제 승인. HTTP 4xx는 확정 실패(거절), 응답이 없거나 5xx면 결과를 알 수 없으므로 조회로 다시 확인한다.
    async confirm({ paymentKey, orderId, amount }) {
      const r = await call('/v1/payments/confirm', { method: 'POST', body: { paymentKey, orderId, amount }, idempotency: 'confirm-' + orderId });
      if (r.ok) return view(r.data);
      if (r.status >= 400 && r.status < 500) {
        // 이미 승인된 결제를 다시 승인하려 한 경우: 조회해서 실제 상태를 쓴다.
        if (r.data?.code === 'ALREADY_PROCESSED_PAYMENT') return this.get(paymentKey);
        return { state: 'failed', error: String(r.data?.message ?? '결제가 승인되지 않았습니다.').slice(0, 100), code: String(r.data?.code ?? '') };
      }
      throw new Error(`PG 승인 응답 확인 필요 (HTTP ${r.status})`);
    },
    async get(paymentKey) {
      const r = await call('/v1/payments/' + encodeURIComponent(paymentKey));
      if (r.status === 404) return { state: 'none' }; // PG에 없는 결제 키 (꾸며 낸 웹훅 등)
      if (!r.ok) throw new Error(`PG 결제 조회 실패 (HTTP ${r.status})`);
      return view(r.data);
    },
    async getByOrder(orderId) {
      const r = await call('/v1/payments/orders/' + encodeURIComponent(orderId));
      if (r.status === 404) return { state: 'none' };
      if (!r.ok) throw new Error(`PG 결제 조회 실패 (HTTP ${r.status})`);
      return view(r.data);
    },
    // 전액 취소. 같은 취소를 두 번 보내도 한 번만 처리되도록 Idempotency-Key를 붙인다.
    async cancel(paymentKey, reason, key) {
      const r = await call(`/v1/payments/${encodeURIComponent(paymentKey)}/cancel`, { method: 'POST', body: { cancelReason: String(reason).slice(0, 200) }, idempotency: 'cancel-' + key });
      if (r.ok) return { state: 'canceled' };
      if (r.data?.code === 'ALREADY_CANCELED_PAYMENT') return { state: 'canceled' };
      if (r.status >= 400 && r.status < 500) return { state: 'refused', error: String(r.data?.message ?? '결제를 취소하지 못했습니다.').slice(0, 100) };
      throw new Error(`PG 취소 응답 확인 필요 (HTTP ${r.status})`);
    },
  };
}
