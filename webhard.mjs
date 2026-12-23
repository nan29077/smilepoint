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
// '우리가 웹하드의 호출 주소를 부르는' 규격(포인트리 호환 등)은 아래 '호출 방식' 설명과 pointree 어댑터를 본다.
//
// decision: { type: 'approve' | 'reject', reason? } — 사용 요청(points.confirm_requested)·교환 신청(exchange.requested)에 대한 즉시 결과
// commands: 서버가 처리할 수 있는 표준 동작으로 바꾼 것
//   { type: 'transfer', transferId, member, source, points, memo? }        전환 전송 (미확정 적립)
//   { type: 'cancel',   transferId, reason? }                              전환 취소
//   { type: 'approve',  confirmationId } · { type: 'reject', confirmationId, reason? }   사용 승인·거절
// inbound에서 서명·인증이 맞지 않으면 status가 있는 오류를 던진다: throw Object.assign(new Error('서명 불일치'), { status: 401 })
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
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

// ───────── 호출 방식: 포인트리 호환 규격 ─────────
// 포인트리(pointree.co.kr)와 이미 연동된 웹하드가 가진 호출 주소(예: https://웹하드/point.php)를 같은 규격으로 부른다.
// 같은 규격을 쓰는 웹하드는 코드 없이 추가한다: 최고 관리자 > 제휴사 정책 수정 > 연동 방식 '웹하드 호출' · 연동 규격 '포인트리 호환' · 호출 주소 입력.
//   · 우리 → 웹하드 : GET {호출 주소}?user_id=…&user_pass=…&user_point=…&ex_code=…&ex_status=…&user_op=…&user_mode=…
//       포인트 조회  user_op=C user_mode=U               (user_id, user_pass)
//       교환신청     user_op=M user_mode=U ex_status=N   (user_id, user_pass, user_point, ex_code) — 웹하드가 포인트를 차감
//       매체승인     user_op=D user_mode=A ex_status=S   (ex_code)
//       신청취소     user_op=P user_mode=A ex_status=C   (ex_code) — 웹하드가 차감한 포인트를 되돌림
//       교환완료     user_op=D user_mode=A ex_status=Y   (ex_code)
//   · 웹하드 응답   : <information><result>00</result><point>잔여 포인트</point></information> (EUC-KR XML)
//   · user_id · user_pass · ex_code는 암호화한 값으로 보내고, 웹하드는 우리 디코딩 주소(GET /api/v1/dec?data=…&dlm=…)로 풀어 쓴다.
//     포인트리의 디코딩 주소(/bender/dec_data.php)와 쓰는 법이 같아, 웹하드는 주소만 바꾸면 된다 (같은 경로 /bender/dec_data.php 도 받는다).
// 다른 업체가 '우리가 호출하는' 다른 규격을 쓰면, 이 어댑터처럼 call: true · request · parse · outbound · reply 를 가진 어댑터 파일을 adapters/ 에 추가한다.
const SEAL_TTL = 10 * 60; // 암호화한 값의 유효 시간(초). 재시도할 때마다 새로 만든다.
const sealKey = partner => createHash('sha256').update(`smilepoint-call-seal:${partner.webhookSecret || partner.apiKey || ''}`).digest();
// 값 하나를 암호화한다 (AES-256-GCM, 제휴사별 키). 결과는 URL에 그대로 넣을 수 있는 글자(A-Z a-z 0-9 - _)만 쓴다.
export function sealValue(partner, value, now = Date.now()) {
  const id = Buffer.from(String(partner.id), 'utf8');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(partner), iv);
  const stamp = Buffer.alloc(4); stamp.writeUInt32BE(Math.floor(now / 1000));
  const body = Buffer.concat([cipher.update(Buffer.concat([stamp, Buffer.from(String(value), 'utf8')])), cipher.final()]);
  return Buffer.concat([Buffer.from([id.length]), id, iv, cipher.getAuthTag(), body]).toString('base64url');
}
// 암호화한 값을 푼다. findPartner(id)로 제휴사를 찾아 그 제휴사의 키로만 풀린다. 형식·키·유효 시간이 맞지 않으면 null.
export function openValue(token, findPartner, now = Date.now()) {
  try {
    const raw = Buffer.from(String(token ?? ''), 'base64url');
    const size = raw[0];
    if (!size || raw.length < 1 + size + 12 + 16 + 4) return null;
    const partner = findPartner(raw.subarray(1, 1 + size).toString('utf8'));
    if (!partner) return null;
    const iv = raw.subarray(1 + size, 13 + size), tag = raw.subarray(13 + size, 29 + size);
    const decipher = createDecipheriv('aes-256-gcm', sealKey(partner), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(raw.subarray(29 + size)), decipher.final()]);
    const age = Math.floor(now / 1000) - plain.readUInt32BE(0);
    if (age > SEAL_TTL || age < -60) return null;
    return { partner, value: plain.subarray(4).toString('utf8') };
  } catch { return null; }
}

// 결과 코드별 회원 안내 문구 (포인트리 연동 매뉴얼의 문구를 기준으로, 전환 신청·계정 연결 화면에 맞게 다듬음)
const pointreeMessages = {
  '01': '입력하신 아이디가 존재하지 않습니다. 다시 확인해 주세요.',
  '02': '입력하신 비밀번호가 일치하지 않습니다. 다시 확인해 주세요.',
  '04': '웹하드 보유 포인트가 부족합니다.',
  '05': '판매자 등급에 따른 최저 교환 가능 포인트에 미달합니다.',
  '09': '웹하드에서 포인트 교환 신청을 받지 않았습니다. 웹하드 고객센터에 문의한 뒤 다시 신청해 주세요.',
  '10': '계정당 하루 1회만 교환 신청할 수 있습니다.',
  '11': '이 웹하드의 포인트 교환 신청은 주말·공휴일을 제외한 평일에만 할 수 있습니다.',
  '12': '최대 교환 가능 포인트를 넘었습니다.',
  '13': '적립 주기 안에 이미 신청한 내역이 있습니다. 적립일 이후에 다시 신청해 주세요.',
  '91': '포인트 교환 신청은 웹하드 판매자 회원만 이용할 수 있습니다. 웹하드에서 판매자 신청 후 이용해 주세요.',
  '92': '웹하드에서 현재 제재 상태라 포인트 교환 신청을 이용할 수 없습니다.',
};
const pointreeKinds = {
  balance: { user_op: 'C', user_mode: 'U' },
  exchange: { ex_status: 'N', user_op: 'M', user_mode: 'U' },
  approved: { ex_status: 'S', user_op: 'D', user_mode: 'A' },
  canceled: { ex_status: 'C', user_op: 'P', user_mode: 'A' },
  completed: { ex_status: 'Y', user_op: 'D', user_mode: 'A' },
};
const pointreeEvents = { 'transfer.approved': 'approved', 'transfer.canceled': 'canceled', 'transfer.completed': 'completed' };
export const pointree = {
  id: 'pointree',
  label: '포인트리 호환 규격 (우리가 웹하드 호출 주소를 부름)',
  call: true, // 조회·교환신청을 우리 서버가 직접 호출하는 규격 (제휴사 연동 방식 '웹하드 호출'에서만 쓴다)
  kinds: { balance: '포인트 조회', exchange: '교환신청', approved: '매체승인', canceled: '신청취소', completed: '교환완료' },
  // 호출할 주소를 만든다. seal(값)은 서버가 주는 암호화 함수. 변수 순서는 매뉴얼의 호출 예시와 같게 한다.
  request(kind, { partner, seal, loginId, password, amount, exCode }) {
    const spec = pointreeKinds[kind];
    if (!spec || !partner?.callUrl) throw Object.assign(new Error('호출 주소가 없습니다.'), { code: 'NO_CALL_URL' });
    const url = new URL(partner.callUrl);
    const add = (name, value) => url.searchParams.append(name, String(value));
    if (kind === 'balance' || kind === 'exchange') { add('user_id', seal(loginId)); add('user_pass', seal(password)); }
    if (kind === 'exchange') add('user_point', amount);
    if (kind !== 'balance') { add('ex_code', seal(exCode)); add('ex_status', spec.ex_status); }
    add('user_op', spec.user_op);
    add('user_mode', spec.user_mode);
    return { url: url.href, method: 'GET' };
  },
  // 응답 XML에서 결과 코드와 잔여 포인트를 읽는다. 태그 안의 값은 숫자뿐이라 문자 인코딩(EUC-KR)과 상관없이 읽힌다.
  parse({ status, text }) {
    if (!(status >= 200 && status < 300)) return {};
    const code = /<result>\s*([0-9A-Za-z]{1,4})\s*<\/result>/i.exec(String(text ?? ''))?.[1];
    const point = /<point>\s*(-?[\d,]+)\s*<\/point>/i.exec(String(text ?? ''))?.[1];
    return code ? { code, ...(point !== undefined ? { point: Number(point.replace(/,/g, '')) } : {}) } : {};
  },
  message(code) { return pointreeMessages[code] ?? `웹하드에서 요청을 처리하지 못했습니다 (결과 코드 ${code}). 웹하드 고객센터에 문의해 주세요.`; },
  // 상태 통지(매체승인·신청취소·교환완료)만 보낸다. 그 밖의 이벤트(정산 통지 등)는 이 규격에 없으므로 보내지 않는다.
  outbound({ partner, hook, seal }) {
    const kind = pointreeEvents[hook.event];
    if (!kind || !partner.callUrl || !hook.data?.transferId) return null;
    return pointree.request(kind, { partner, seal, exCode: hook.data.transferId });
  },
  // 결과 코드 00만 전달 완료. 다른 코드는 다시 보내도 같으므로 바로 실패로 끝낸다(final). 응답을 읽지 못하면 재시도한다.
  reply({ status, text }) {
    const { code } = pointree.parse({ status, text });
    if (code === '00') return { delivered: true, code };
    return code ? { delivered: false, final: true, code } : { delivered: false };
  },
};

export const adapters = Object.assign(Object.create(null), { standard, pointree });
export const adapterFor = partner => adapters[partner?.adapter] ?? standard;
// 호출 방식(우리가 웹하드를 부름)으로 쓸 수 있는 어댑터인지
export const callable = adapter => !!adapter?.call && typeof adapter.request === 'function' && typeof adapter.parse === 'function';
export const adapterList = () => Object.values(adapters).map(item => ({ id: item.id, label: item.label ?? item.id, inbound: typeof item.inbound === 'function', call: callable(item) }));

// 업체별 어댑터 파일을 읽어 등록한다. 형식이 틀리면 시작 단계에서 알린다 (잘못된 어댑터로 요청을 보내지 않게).
export async function loadAdapters(dir) {
  if (!dir || !existsSync(dir)) return [];
  const loaded = [];
  for (const name of readdirSync(dir).filter(file => /^[a-z0-9][\w-]*\.mjs$/i.test(file)).sort()) {
    const adapter = (await import(pathToFileURL(join(dir, name)).href)).default;
    if (!adapter || typeof adapter !== 'object' || !/^[a-z0-9][a-z0-9_-]{1,29}$/.test(String(adapter.id ?? ''))) throw new Error(`웹하드 어댑터 ${name}: id(영문 소문자·숫자·_- 2~30자)가 필요합니다.`);
    if (adapter.id === 'standard' || adapters[adapter.id]) throw new Error(`웹하드 어댑터 ${name}: id '${adapter.id}'가 이미 있습니다.`);
    if (adapter.call && !callable(adapter)) throw new Error(`웹하드 어댑터 ${name}: 호출 방식(call)은 request와 parse 함수가 필요합니다.`);
    for (const hook of ['outbound', 'reply', 'inbound', 'inboundError', 'request', 'parse', 'message']) if (adapter[hook] !== undefined && typeof adapter[hook] !== 'function') throw new Error(`웹하드 어댑터 ${name}: ${hook}은 함수여야 합니다.`);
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
