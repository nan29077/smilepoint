// 9차 후속: 추천 보너스 회수 · 외부 백업(암호화·서명·설정 검사)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRemoteBackup, decrypt, encrypt, encryptionKey, pack, signPut, unpack } from './backup-remote.mjs';
import * as S from './state.js';

const fresh = () => S.normalize(S.freshState(), false);
let seq = 0;
// 추천인 u1의 코드로 가입하고 cloud 웹하드에 연결한 회원
function referee(state, name = '피추천') {
  const created = S.signup(state, { name, email: `${name}${state.accounts.length}@example.com`, password: 'abcd1234', confirm: 'abcd1234', terms: true, privacy: true, age: true, referral: S.account(state, 'u1').referral });
  state.session = null;
  const sent = S.linkPartner(state, created.id, 'cloud', 'rf' + state.accounts.length);
  S.confirmLink(state, created.id, 'cloud', sent.code);
  return created.id;
}
function exchange(state, id, points) {
  S.transferIn(state, 'cloud', { transferId: 'RF' + ++seq, member: S.account(state, id).links.cloud.loginId, source: points, points });
  const confirm = S.requestConfirm(state, id, 'cloud', points);
  S.approveConfirm(state, 'a1', confirm.id);
  return state.transactions.find(row => row.confirmId === confirm.id);
}
const bonusRows = (state, id) => state.transactions.filter(row => row.type === 'reward' && row.bonus === 'referral' && row.referee === id);

// ───────── 추천 보너스 회수 ─────────
test('추천 보너스: 피추천인의 교환이 모두 회수되면 추천인 보너스를 회수하고, 다시 교환하면 다시 지급한다', () => {
  const state = fresh();
  state.settings.bonusMinExchange = 0;
  const id = referee(state);
  const row = exchange(state, id, 5000);
  const [reward] = bonusRows(state, id);
  assert.ok(reward && reward.userId === 'u1', '첫 교환 완료로 추천인에게 지급 (피추천인 기록)');
  const before = S.balances(state, 'u1').available;
  S.reverseExchange(state, 'a1', row.id, '판매 취소');
  const claw = state.transactions.find(item => item.type === 'reversal' && item.ref === reward.id);
  assert.equal(claw?.points, reward.points, '보너스 전액 회수');
  assert.equal(S.balances(state, 'u1').available, before - reward.points);
  assert.equal(reward.clawed, true);
  assert.equal(S.account(state, id).referralPaid, false, '다시 받을 수 있는 상태로');
  assert.ok(state.notifications.some(item => item.to === 'u1' && /추천 보너스 .* 회수/.test(item.text)));
  exchange(state, id, 3000);
  const live = bonusRows(state, id).filter(item => !item.clawed);
  assert.equal(live.length, 1, '다시 정상 교환을 완료하면 한 번 더 지급');
  assert.deepEqual(S.ledgerCheck(state), []);
});

test('추천 보너스: 다른 완료 교환이 남아 있으면 회수하지 않고, 누적이 기준 금액 아래로 내려가면 회수한다', () => {
  const state = fresh();
  state.settings.bonusMinExchange = 8000;
  const id = referee(state);
  const small = exchange(state, id, 3000);
  assert.equal(bonusRows(state, id).length, 0, '누적 3,000 P: 아직 기준(8,000 P) 미달');
  const big = exchange(state, id, 6000);
  const [reward] = bonusRows(state, id);
  assert.ok(reward, '누적 9,000 P: 지급');
  S.reverseExchange(state, 'a1', small.id, '판매 취소');
  assert.ok(reward.clawed, '남은 누적 6,000 P는 기준 미달이라 회수');
  const state2 = fresh();
  state2.settings.bonusMinExchange = 0;
  const id2 = referee(state2, '두번');
  const a = exchange(state2, id2, 3000);
  exchange(state2, id2, 3000);
  S.reverseExchange(state2, 'a1', a.id, '판매 취소');
  assert.ok(!bonusRows(state2, id2)[0].clawed, '다른 완료 교환이 남아 있으면 유지');
  assert.ok(big);
});

test('추천 보너스: 추천인이 탈퇴했으면 기록만 정리하고, 회수된 보너스는 월 한도에 세지 않는다', () => {
  const state = fresh();
  state.settings.bonusMinExchange = 0;
  state.settings.referralMonthlyCap = 1;
  const id = referee(state);
  const row = exchange(state, id, 5000);
  assert.equal(S.referralsThisMonth(state, 'u1'), 1);
  S.reverseExchange(state, 'a1', row.id, '판매 취소');
  assert.equal(S.referralsThisMonth(state, 'u1'), 0, '회수된 보너스는 한도에서 뺀다');
  const other = referee(state, '다른');
  exchange(state, other, 5000);
  assert.equal(bonusRows(state, other).length, 1, '한도 안이므로 다른 피추천인 보너스 지급');
  // 탈퇴한 추천인
  const state2 = fresh();
  state2.settings.bonusMinExchange = 0;
  const id2 = referee(state2);
  const row2 = exchange(state2, id2, 5000);
  const u1 = S.account(state2, 'u1');
  Object.assign(u1, { status: 'deleted' });
  S.reverseExchange(state2, 'a1', row2.id, '판매 취소');
  const [reward] = bonusRows(state2, id2);
  assert.equal(reward.clawed, true);
  assert.equal(state2.transactions.filter(item => item.type === 'reversal' && item.ref === reward.id).length, 0, '탈퇴 계정에서는 차감하지 않음');
});

// ───────── 외부 백업 ─────────
test('외부 백업: 암호화·압축 왕복, 키가 틀리면 거절, 암호화 안 된 백업·일반 JSON도 풀 수 있다', () => {
  const key = encryptionKey('ab'.repeat(32));
  const text = JSON.stringify({ accounts: [{ email: 'secret@example.com' }], transactions: [] });
  const packed = pack(text, key);
  assert.ok(!packed.includes('secret@example.com'), '암호화되면 평문이 보이지 않는다');
  assert.equal(unpack(packed, key), text);
  assert.throws(() => unpack(packed, encryptionKey('cd'.repeat(32))), /키가 맞지 않거나/);
  assert.throws(() => unpack(packed, null), /BACKUP_ENCRYPTION_KEY/);
  assert.equal(unpack(pack(text, null), null), text, '압축만 한 백업');
  assert.equal(unpack(Buffer.from(text), null), text, '서버 안 백업(일반 JSON)');
  const tampered = Buffer.from(packed); tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decrypt(tampered, key), /손상/, '변조되면 거절 (GCM 인증)');
  assert.notDeepEqual(encrypt(Buffer.from('x'), key), encrypt(Buffer.from('x'), key), '같은 내용도 매번 다른 암호문');
  assert.throws(() => encryptionKey('short'), /64자리/);
});

test('외부 백업 설정: 없으면 끔, 일부만 있거나 http면 이유를 알려 주며 거절', () => {
  assert.equal(createRemoteBackup({}), null);
  const full = { BACKUP_S3_ENDPOINT: 'https://kr.object.ncloudstorage.com', BACKUP_S3_BUCKET: 'b', BACKUP_S3_ACCESS_KEY: 'k', BACKUP_S3_SECRET_KEY: 's' };
  assert.throws(() => createRemoteBackup({ ...full, BACKUP_S3_SECRET_KEY: '' }), /BACKUP_S3_SECRET_KEY/);
  assert.throws(() => createRemoteBackup({ ...full, BACKUP_S3_ENDPOINT: 'http://s3.example.com' }), /https/);
  assert.throws(() => createRemoteBackup({ ...full, BACKUP_S3_ENDPOINT: 'not a url' }), /올바른 주소/);
  const remote = createRemoteBackup({ ...full, BACKUP_ENCRYPTION_KEY: 'ef'.repeat(32) });
  assert.deepEqual([remote.encrypted, remote.keyFor('2026-12-17'), remote.name], [true, 'smilepoint/db-2026-12-17.json.gz.enc', 'kr.object.ncloudstorage.com/b']);
  assert.equal(createRemoteBackup({ ...full, BACKUP_S3_PREFIX: 'prod/sp/' }).keyFor('2026-12-17'), 'prod/sp/db-2026-12-17.json.gz', '암호화 키가 없으면 .enc 없이');
});

test('외부 백업 서명(AWS 서명 v4): 경로 방식 주소·필수 헤더·결정적 서명', () => {
  const config = { endpoint: 'https://s3.ap-northeast-2.amazonaws.com', bucket: 'my-bucket', region: 'ap-northeast-2', accessKey: 'AKIAEXAMPLE', secretKey: 'secret' };
  const at = new Date('2026-12-17T13:45:12.000Z');
  const a = signPut(config, 'sp/db 1.gz', Buffer.from('x'), at);
  assert.equal(a.url, 'https://s3.ap-northeast-2.amazonaws.com/my-bucket/sp/db%201.gz');
  assert.equal(a.headers['x-amz-date'], '20261217T134512Z');
  assert.match(a.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261217\/ap-northeast-2\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.equal(signPut(config, 'sp/db 1.gz', Buffer.from('x'), at).headers.Authorization, a.headers.Authorization);
  assert.notEqual(signPut(config, 'sp/db 1.gz', Buffer.from('y'), at).headers.Authorization, a.headers.Authorization, '내용이 바뀌면 서명도 바뀐다');
});
