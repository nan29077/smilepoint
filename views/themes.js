// 프론트, 서버, 카드 생성기가 함께 쓰는 테마 목록. 식별자는 공개 링크 및 저장 형식과 연결된다.
const rows = [
  // 식별자, 이름, 소개, 기본색, 깊은 색, 배경, 강조, 글자, 효과, 슬로건
  ['original','오리지널 그린','숲빛 그린과 아이보리의 기본 화면','18563e','123b2d','f4f8f2','d6f5a5','142720','leaf','모은 포인트가, 일상의 미소로.'],
  ['blue','스마트 블루','청명한 하늘과 도심의 유리창','2052b1','102b66','eef5ff','a8e4ff','142747','spark','가볍게 모으고, 똑똑하게 쓰세요.'],
  ['pink','블라썸 핑크','봄 햇살이 스며든 벚꽃 카페','a23c63','5d203c','fff1f5','ffd0df','412032','petal','포인트가 모이면, 봄이 피어요.'],
  ['lavender','라벤더','부드러운 보랏빛의 여유로운 일상','6943ac','392260','f6f1ff','e6d7ff','2e2048','spark','일상에 작은 여유를 더해요.'],
  ['orange','오렌지 에너지','빛으로 가득한 오렌지 쇼핑 거리','ae4309','61280e','fff4e7','ffda88','402519','confetti','오늘의 쇼핑에 활력을 더해요.'],
  ['gold','블랙 골드','샴페인 골드가 빛나는 라운지','654a24','221d19','f8f5ed','f4d095','29241d','spark','모은 만큼 더 특별한 하루.'],
  ['mint','오션 민트','청량한 바다와 민트빛 테라스','006960','083f41','e8faf6','9bf3df','0f3336','bubble','가볍게 떠나는 포인트 여행.'],
  ['mocha','모카 브라운','따뜻한 원목과 커피 한 잔의 여유','784833','462b20','fbf4ed','ffdbac','392824','leaf','차곡차곡 모아, 커피 한 잔.'],
  ['holiday','크리스마스','레드와 그린으로 물든 연말 거리','a12539','4c1925','fff3ee','ffe2ac','3a2324','snow','내 포인트로 준비하는 크리스마스.'],
  ['midnight','미드나잇','밤하늘에 번지는 네이비와 퍼플','4641a4','141737','f2f2ff','c4ceff','202040','star','반짝이는 오늘을 모으세요.'],
  ['blossom','벚꽃 골목','꽃잎이 흩날리는 분홍빛 상점','993a5c','5e293d','fff3f6','ffc9db','442432','petal','벚꽃처럼 피어나는 작은 혜택.'],
  ['ocean','여름 바닷가','햇살 가득한 푸른 해변의 상점','06678a','073852','edfaff','9deaf7','122f40','bubble','파도처럼 밀려오는 즐거움.'],
  ['maple','단풍 거리','가을 단풍과 고즈넉한 나무 상가','913b19','4e261a','fff4e8','ffd297','40271e','maple','가을빛으로 물드는 포인트 여행.'],
  ['snow','눈꽃 마을','푸른 눈길과 따뜻한 창가','3d5482','202c52','f1f6ff','c7e4ff','1e2b45','snow','눈처럼 쌓이는 나만의 포인트.'],
  ['christmas','크리스마스','트리와 전구가 빛나는 눈 덮인 마을','18604a','103e34','f1f8f1','ffdc98','182e27','twinkle','소중한 사람에게 미소를 선물하세요.'],
  ['valentine','발렌타인데이','장미와 초콜릿으로 꾸민 상점','ad2852','661630','fff0f2','ffd3dc','44212c','heart','달콤한 마음을 선물하세요.'],
  ['candy','캔디 월드','파스텔빛 사탕과 마카롱 가게','873987','4d2256','fff1fc','bdfaf0','3e2346','candy','포인트로 만나는 달콤한 세상.'],
  ['forest','포레스트','숲속의 작은 정원과 유리 온실','38633a','1c3a2b','f2f7ed','d4ef9c','233825','leaf','작은 포인트가 모여 숲이 돼요.'],
  ['city','시티 갤러리','석재와 유리로 빚은 도심 속 갤러리','445362','242d38','f3f5f6','f1d4ac','202b35','spark','도시의 하루를 바꾸는 포인트.'],
  ['fantasy','별빛 판타지','달과 별이 빛나는 한밤의 상점','5d399e','281c54','f5f1ff','ffdf9b','292042','star','별처럼 모아 꿈처럼 쓰세요.'],
];

export const themes = rows.map(([id,name,description,main,deep,light,pop,ink,effect,slogan], index) => ({
  id, name, description, main:'#'+main, deep:'#'+deep, light:'#'+light, pop:'#'+pop, ink:'#'+ink,
  effect, slogan, kind: index < 10 ? 'classic' : 'building',
  photo: './assets/' + (id === 'original' ? 'hero-exchange-v2.jpg' : 'theme-' + id + (index < 10 ? '-1' : '') + '.webp'),
}));
export const motionLevels = ['off','low','medium','high'];
export const findTheme = id => themes.find(t => t.id === id);
export function appearance(value) {
  return { theme: findTheme(value?.theme)?.id ?? 'original',
    motion: motionLevels.includes(value?.motion) ? value.motion : 'medium' };
}
