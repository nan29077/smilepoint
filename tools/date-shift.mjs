// 날짜 점검 전용 — `npm run check:dates`(tools/date-check.mjs)가 테스트를 돌릴 때만 --import로 불러온다. 운영 서버에서는 쓰지 않는다.
// 현재 시각을 SHIFT_MS(밀리초)만큼 옮긴다. 시간은 그 시점부터 정상 속도로 흐른다.
// 테스트가 띄우는 서버 등 자식 프로세스도 NODE_OPTIONS로 같은 값을 물려받아 모두 같은 시각을 본다.
const Real = globalThis.Date;
const offset = Number(process.env.SHIFT_MS);
if (!Number.isFinite(offset)) throw new Error('SHIFT_MS가 없습니다. 이 파일은 tools/date-check.mjs가 테스트를 돌릴 때만 씁니다.');
class Shifted extends Real {
  constructor(...args) { super(...(args.length ? args : [Real.now() + offset])); }
  static now() { return Real.now() + offset; }
}
globalThis.Date = Shifted;
