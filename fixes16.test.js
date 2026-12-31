// 16차 점검에서 고친 내용: 꺼 둔 혜택을 안내하던 문구, 알림톡 날짜, 실제로 없는 날짜, PG 일부 취소 알림
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { faqFor } from './catalog.js';
import { pendingJobs } from './provider-jobs.mjs';
import * as S from './state.js';
import { legalBody } from './views/legal.js';
import { landing, login, signup } from './views/site.js';
import { userPage } from './views/user.js';

const text = html => html.replace(/<[^>]+>/g, '|');
const off = { signupBonus: 0, referralBonus: 0, attendancePoints: 0, attendanceBonus: 0 };
const fresh = settings => { const state = S.freshState(); state.server = { demo: true }; Object.assign(state.settings, settings); return state; };

test('0 P로 끈 보너스는 홈·가입·로그인·내 메뉴 어디에서도 준다고 안내하지 않는다', () => {
  const state = fresh(off);
  state.session = null;
  const member = S.account(state, 'u1');
  const guest = [landing(state, 0), signup(state), login(state)].map(text).join('|');
  state.session = { accountId: 'u1' };
  const mine = ['overview', 'attendance', 'gift', 'benefits'].map(page => text(userPage(state, member, page, {}))).join('|');
  assert.doesNotMatch(guest, /(?<![\d,])0 P/);
  assert.doesNotMatch(mine, /(보너스|출석체크|친구 초대|둘 다|함께) (?<![\d,])0 P/);
  assert.equal(faqFor(off).some(([q]) => q.includes('초대 보너스')), false);
  const on = fresh({});
  on.session = null;
  assert.match(text(landing(on, 0)), /가입 축하 1,000 P를 더 드려요/);
});

test('등급별 수수료 할인을 꺼 두면 홈에서 VIP 무료라고 안내하지 않는다', () => {
  assert.doesNotMatch(landing(fresh({ gradeFeeDiscount: false }), 0), /VIP는 무료/);
  assert.match(landing(fresh({ gradeFeeDiscount: true }), 0), /VIP는 무료/);
});

test('로그인한 회원에게는 회원가입 띠 대신 내 대시보드로 가는 버튼을 보여 준다', () => {
  const state = fresh({});
  state.session = { accountId: 'u1' };
  const html = landing(state, 0);
  assert.doesNotMatch(html, /cta-band|#signup/);
  assert.match(html, /#app\/user\/overview/);
});

test('개인정보처리방침의 고객센터 번호는 책임자를 넣기 전에도 운영 설정 값을 쓴다', () => {
  const body = legalBody('privacy', { business: { phone: '02-111-2222' } });
  assert.match(body, /02-111-2222/);
  assert.doesNotMatch(body, /1588-0000/);
});

test('알림톡 날짜는 한국 날짜(YYYY-MM-DD)로 보낸다', () => {
  const state = fresh({});
  const row = state.transactions.find(item => item.type === 'withdrawal');
  const member = S.account(state, row.userId);
  Object.assign(member, { phone: '01012345678', notify: { ...member.notify, alimtalk: true } });
  Object.assign(row, { updated: '2026-12-31T15:30:00.000Z', alert: { status: 'queued', event: 'payout_paid', date: new Date().toISOString() } });
  assert.equal(pendingJobs(state, 'alimtalk').find(job => job.id === row.id).params.date, '2027-01-01');
});

test('달력에 없는 날짜는 대사·이벤트·약관 시행일로 받지 않는다', () => {
  const state = fresh({});
  for (const bad of ['2026-02-31', '2026-13-01', '2025-02-29', 'abc', '', null]) assert.equal(S.realDay(bad), false, String(bad));
  assert.equal(S.realDay('2028-02-29'), true);
  assert.throws(() => S.confirmSettlement(state, 'green', '2026-02-31', { count: 1, amount: 1 }), /일자/);
  assert.throws(() => S.updateSettings(state, 'a1', { legal: { effective: '2027-02-31' } }), /시행일/);
});

test('PG에서 일부만 취소하면 전액 회수를 안내하지 않고, 뒤이은 전액 취소는 다시 알린다', async () => {
  let status = 'DONE', order = '';
  const toss = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ status, paymentKey: 'pk_1', orderId: order, totalAmount: 10000, method: '카드' }));
  });
  await new Promise(done => toss.listen(0, '127.0.0.1', done));
  const dir = mkdtempSync(join(tmpdir(), 'smilepoint-16-'));
  const port = 5200 + Math.floor(Math.random() * 500);
  const proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, DEMO_MODE: 'on', WEBHOOK_DELIVERY: 'off', PUBLIC_URL: '', PG_PROVIDER: 'toss', TOSS_CLIENT_KEY: 'test_ck_x', TOSS_SECRET_KEY: 'test_sk_x', TOSS_API_URL: `http://127.0.0.1:${toss.address().port}` } });
  try {
    await new Promise((resolve, reject) => { proc.stdout.on('data', chunk => String(chunk).includes('서버 http') && resolve()); proc.on('exit', reject); });
    const base = `http://127.0.0.1:${port}`;
    const session = async id => {
      let cookie = '';
      const act = async (op, payload = {}) => {
        const response = await fetch(base + '/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SmilePoint': '1', cookie }, body: JSON.stringify({ op, payload }) });
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        return response.json();
      };
      await act('loginAs', { id });
      return { act, get: path => fetch(base + path, { headers: { cookie }, redirect: 'manual' }) };
    };
    const member = await session('u1'), admin = await session('a1');
    const charge = await member.act('charge', { amount: 10000, method: 'card' });
    order = charge.result.pgCheckout.orderId;
    const back = await member.get(`/pay/toss/success?paymentKey=pk_1&orderId=${order}&amount=10000`);
    assert.match(back.headers.get('location'), /pg-ok/);
    const hook = () => fetch(base + '/pay/toss/webhook', { method: 'POST', body: JSON.stringify({ data: { paymentKey: 'pk_1', orderId: order } }) });
    const notices = async () => (await (await admin.get('/api/state')).json()).state.notifications.filter(item => /PG에서/.test(item.text)).map(item => item.text);
    status = 'PARTIAL_CANCELED'; await hook(); await hook();
    let list = await notices();
    assert.equal(list.length, 1);
    assert.match(list[0], /일부만 취소/);
    status = 'CANCELED'; await hook(); await hook();
    list = await notices();
    assert.equal(list.length, 2);
    assert.ok(list.some(item => /충전 취소로 원장을/.test(item)));
  } finally {
    proc.removeAllListeners('exit');
    await new Promise(done => { proc.once('exit', done); proc.kill(); });
    toss.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
