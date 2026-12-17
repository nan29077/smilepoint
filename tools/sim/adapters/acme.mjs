// 업체 규격 어댑터 예시 — 모의 점검(`npm run sim`)에서 실제로 돌려 보는 파일이자, 새 웹하드 규격을 붙일 때 복사해서 쓰는 견본이다.
// 가상의 웹하드 'ACME디스크'는 다음처럼 자기 규격으로만 연동한다고 가정한다:
//   · 우리 → ACME : POST {웹훅 주소} · 헤더 X-Acme-Auth: HMAC-SHA256(서명 키, 본문) · 본문 { type, payload, ts }
//                   사용 요청에는 { "code": "0000" }(승인) / { "code": "4001", "msg": "…" }(거절)로 바로 답한다.
//   · ACME → 우리 : POST /api/v1/inbound/{제휴사 ID} · 헤더 X-Acme-Auth(같은 방식) · 본문 { cmd: "POINT_SEND" | "POINT_CANCEL", tid, userId, point, cash }
import { createHmac, timingSafeEqual } from 'node:crypto';

const sign = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
const types = { 'points.confirm_requested': 'USE_REQUEST', 'member.link_requested': 'LINK_CODE', 'settlement.issued': 'BILL', 'settlement.paid': 'BILL_PAID', ping: 'PING' };

export default {
  id: 'acme',
  label: 'ACME디스크 규격 (견본)',
  verifiesInbound: true, // X-Api-Key 대신 아래 inbound에서 서명을 직접 확인한다
  // 우리 → 웹하드: 표준 이벤트를 업체 규격으로 바꾼다. 업체가 받지 않는 이벤트는 null(보내지 않음).
  outbound({ partner, hook, secret }) {
    const type = types[hook.event];
    if (!type || !partner.webhook) return null;
    const body = JSON.stringify({ type, payload: hook.data, ts: Date.now() });
    return { url: partner.webhook, headers: { 'X-Acme-Auth': sign(secret, body) }, body };
  },
  // 웹하드 응답 해석: 사용 요청에 대한 승인·거절을 그 자리에서 받는다.
  reply({ hook, status, text }) {
    const delivered = status === 200;
    if (!delivered || hook.event !== 'points.confirm_requested') return { delivered };
    let data = {};
    try { data = JSON.parse(text); } catch {}
    if (data.code === '0000') return { delivered, decision: { type: 'approve' } };
    if (data.code) return { delivered, decision: { type: 'reject', reason: String(data.msg ?? '웹하드 거절') } };
    return { delivered };
  },
  // 웹하드 → 우리: 서명을 확인하고 표준 동작으로 바꾼다.
  inbound({ secret, headers, raw, body }) {
    const expected = Buffer.from(sign(secret, raw));
    const actual = Buffer.from(String(headers['x-acme-auth'] ?? ''));
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw Object.assign(new Error('서명이 올바르지 않습니다.'), { status: 401 });
    if (body?.cmd === 'POINT_SEND') return { commands: [{ type: 'transfer', transferId: body.tid, member: body.userId, source: body.cash, points: body.point }], response: { code: '0000' } };
    if (body?.cmd === 'POINT_CANCEL') return { commands: [{ type: 'cancel', transferId: body.tid, reason: body.reason }], response: { code: '0000' } };
    throw Object.assign(new Error('알 수 없는 cmd'), { status: 400 });
  },
};
