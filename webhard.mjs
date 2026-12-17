// 웹하드 연동 어댑터 — 웹하드 업체마다 다른 연동 규격을 한 곳에서 맞춘다. (pg.mjs · payout.mjs와 같은 역할)
//
// 기본값은 '스마일 포인트 표준 규격'(standard)이다:
//   - 우리 → 웹하드 : 웹훅(JSON, HMAC 서명)으로 사용 요청·연결 인증번호·정산 통지 등을 보낸다.
//   - 웹하드 → 우리 : /api/v1/* 를 X-Api-Key로 호출해 전환·승인·거절·취소·대사를 처리한다.
//   - (선택) 제휴사 정책에서 '웹훅 응답으로 바로 승인·거절 받기'를 켠 웹하드는, 사용 요청 웹훅에
//     { "result": "approved" } 또는 { "result": "rejected", "reason": "…" } 로 답하면 승인 API를 따로 호출하지 않아도 그 자리에서 반영한다.
//
// 웹하드가 자기 규격서를 주고 그쪽에 맞춰 달라고 하면, 서버 코드를 고치지 않고 어댑터만 추가한다:
//   1) adapters/ 폴더(또는 .env의 WEBHARD_ADAPTER_DIR)에 업체별 파일을 만든다. 예: adapters/abcdisk.mjs
//        export default {
//          id: 'abcdisk', label: 'ABC디스크 규격',
//          outbound({ partner, hook, body, standardHeaders }) → { url, headers, body } | null   // 우리 → 웹하드 요청 만들기 (null이면 보내지 않음)
//          reply({ partner, hook, status, text }) → { delivered, decision? }                      // 웹하드 응답 해석
//          inbound({ partner, secret, headers, raw, body, query }) → { commands: [...], response?, status? }   // 웹하드 → 우리 통지 해석 (주소: POST /api/v1/inbound/{제휴사 ID})
//          inboundError({ status, error, message }) → { status?, response }                       // (선택) 처리 실패를 업체 규격의 오류 응답으로
//          verifiesInbound: true                                                                  // (선택) X-Api-Key 대신 inbound에서 서명을 직접 확인할 때
//        };
//      견본: tools/sim/adapters/acme.mjs (모의 점검 `npm run sim`에서 실제로 돌려 보는 파일)
//   2) 최고 관리자 > 제휴사 관리 > 정책 수정에서 그 업체의 '연동 규격'을 새 어댑터로 바꾼다.
//
// decision: { type: 'approve' | 'reject', reason? } — 사용 요청(points.confirm_requested)·교환 신청(exchange.requested)에 대한 즉시 결과
// commands: 서버가 처리할 수 있는 표준 동작으로 바꾼 것
//   { type: 'transfer', transferId, member, source, points, memo? }        전환 전송 (미확정 적립)
//   { type: 'cancel',   transferId, reason? }                              전환 취소
//   { type: 'approve',  confirmationId } · { type: 'reject', confirmationId, reason? }   사용 승인·거절
// inbound에서 서명·인증이 맞지 않으면 status가 있는 오류를 던진다: throw Object.assign(new Error('서명 불일치'), { status: 401 })
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DECISIONS = { approved: 'approve', approve: 'approve', rejected: 'reject', reject: 'reject' };
// 즉시 결과를 받을 수 있는 이벤트 → 결과가 가리키는 대상
export const DECIDABLE = { 'points.confirm_requested': 'confirmationId', 'exchange.requested': 'exchangeId' };

export const standard = {
  id: 'standard',
  label: '스마일 포인트 표준 규격',
  outbound({ partner, body, standardHeaders }) {
    return partner.webhook ? { url: partner.webhook, headers: standardHeaders, body } : null;
  },
  reply({ partner, hook, status, text }) {
    const delivered = status >= 200 && status < 300;
    // 즉시 응답은 켜 둔 웹하드만 받는다 (시험용 수신 주소가 우연히 같은 모양으로 답해도 적립되지 않게).
    if (!delivered || !partner.instantReply || !DECIDABLE[hook.event] || !text) return { delivered };
    let data;
    try { data = JSON.parse(text); } catch { return { delivered }; }
    const type = DECISIONS[String(data?.result ?? '').toLowerCase()];
    return type ? { delivered, decision: { type, reason: String(data.reason ?? '').slice(0, 100) } } : { delivered };
  },
};

export const adapters = Object.assign(Object.create(null), { standard });
export const adapterFor = partner => adapters[partner?.adapter] ?? standard;
export const adapterList = () => Object.values(adapters).map(item => ({ id: item.id, label: item.label ?? item.id, inbound: typeof item.inbound === 'function' }));

// 업체별 어댑터 파일을 읽어 등록한다. 형식이 틀리면 시작 단계에서 알린다 (잘못된 어댑터로 요청을 보내지 않게).
export async function loadAdapters(dir) {
  if (!dir || !existsSync(dir)) return [];
  const loaded = [];
  for (const name of readdirSync(dir).filter(file => /^[a-z0-9][\w-]*\.mjs$/i.test(file)).sort()) {
    const adapter = (await import(pathToFileURL(join(dir, name)).href)).default;
    if (!adapter || typeof adapter !== 'object' || !/^[a-z0-9][a-z0-9_-]{1,29}$/.test(String(adapter.id ?? ''))) throw new Error(`웹하드 어댑터 ${name}: id(영문 소문자·숫자·_- 2~30자)가 필요합니다.`);
    if (adapter.id === 'standard' || adapters[adapter.id]) throw new Error(`웹하드 어댑터 ${name}: id '${adapter.id}'가 이미 있습니다.`);
    for (const hook of ['outbound', 'reply', 'inbound', 'inboundError']) if (adapter[hook] !== undefined && typeof adapter[hook] !== 'function') throw new Error(`웹하드 어댑터 ${name}: ${hook}은 함수여야 합니다.`);
    // 정의하지 않은 부분은 표준 규격을 그대로 쓴다.
    adapters[adapter.id] = { ...adapter, outbound: adapter.outbound ?? standard.outbound, reply: adapter.reply ?? standard.reply };
    loaded.push(adapter.id);
  }
  return loaded;
}

// inbound가 돌려준 표준 동작의 형식을 확인한다 (어댑터 실수로 엉뚱한 값이 원장에 들어가지 않게).
export function checkCommands(commands) {
  if (!Array.isArray(commands) || commands.length > 50) throw Object.assign(new Error('어댑터가 돌려준 동작 목록이 올바르지 않습니다.'), { status: 500 });
  for (const command of commands) {
    if (!command || typeof command !== 'object' || !['transfer', 'cancel', 'approve', 'reject'].includes(command.type)) throw Object.assign(new Error('어댑터가 알 수 없는 동작을 돌려줬습니다.'), { status: 500 });
  }
  return commands;
}
