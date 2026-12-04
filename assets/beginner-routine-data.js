// 초보자 근성장 루틴 데이터 (beginner-routine.html). 2026-11-22 사용자 제공 루틴을 그대로 옮김.
// 운동 이름 키는 운동 기록(workout_logs.exercise)에 그대로 저장되므로 바꾸지 않는다.
//   region: upper(상체, +1~2.5kg) | lower(하체, +2.5~5kg) | core(복근·버티기)
//   unit: reps(횟수) | sec(초) · body: 맨몸 위주(무게 칸 선택)
export const EXERCISES = {
  back_squat: { en: 'Barbell back squat', ko: '바벨 백스쿼트', region: 'lower', sbd: 'squat' },
  front_squat: { en: 'Front squat', ko: '프론트 스쿼트', region: 'lower' },
  goblet_squat: { en: 'Goblet squat', ko: '고블릿 스쿼트', region: 'lower' },
  bench_press: { en: 'Barbell bench press', ko: '바벨 벤치프레스', region: 'upper', sbd: 'bench' },
  deadlift: { en: 'Conventional deadlift', ko: '컨벤셔널 데드리프트', region: 'lower', sbd: 'deadlift' },
  barbell_rdl: { en: 'Barbell Romanian deadlift', ko: '바벨 루마니안 데드리프트', region: 'lower' },
  db_rdl: { en: 'Dumbbell Romanian deadlift', ko: '덤벨 루마니안 데드리프트', region: 'lower' },
  ohp: { en: 'Barbell overhead press', ko: '바벨 오버헤드프레스', region: 'upper' },
  incline_db_press: { en: 'Incline dumbbell bench press', ko: '인클라인 덤벨 벤치프레스', region: 'upper' },
  db_bench_press: { en: 'Dumbbell bench press', ko: '덤벨 벤치프레스', region: 'upper' },
  cable_row: { en: 'Seated cable row', ko: '케이블 시티드 로우', region: 'upper' },
  barbell_row: { en: 'Barbell row', ko: '바벨 로우', region: 'upper' },
  one_arm_db_row: { en: 'One-arm dumbbell row', ko: '원암 덤벨 로우', region: 'upper' },
  lat_pulldown: { en: 'Lat pulldown', ko: '랫풀다운', region: 'upper' },
  assisted_pullup: { en: 'Assisted pull-up', ko: '어시스트 풀업', region: 'upper', body: true },
  pullup: { en: 'Pull-up', ko: '풀업', region: 'upper', body: true },
  face_pull: { en: 'Cable face pull', ko: '케이블 페이스풀', region: 'upper' },
  cable_lateral_raise: { en: 'Cable lateral raise', ko: '케이블 레터럴 레이즈', region: 'upper' },
  db_curl: { en: 'Dumbbell curl', ko: '덤벨 컬', region: 'upper' },
  cable_pushdown: { en: 'Cable pushdown', ko: '케이블 푸시다운', region: 'upper' },
  bulgarian_split_squat: { en: 'Bulgarian split squat', ko: '불가리안 스플릿 스쿼트', region: 'lower' },
  db_bulgarian_split_squat: { en: 'Dumbbell Bulgarian split squat', ko: '덤벨 불가리안 스플릿 스쿼트', region: 'lower' },
  db_lunge: { en: 'Dumbbell lunge', ko: '덤벨 런지', region: 'lower' },
  db_reverse_lunge: { en: 'Dumbbell reverse lunge', ko: '덤벨 리버스 런지', region: 'lower' },
  hip_thrust: { en: 'Barbell hip thrust', ko: '바벨 힙쓰러스트', region: 'lower' },
  calf_raise: { en: 'Calf raise', ko: '카프 레이즈', region: 'lower' },
  cable_leg_curl: { en: 'Cable leg curl', ko: '케이블 레그 컬', region: 'lower' },
  sliding_leg_curl: { en: 'Sliding leg curl', ko: '슬라이딩 레그 컬', region: 'lower', body: true },
  plank: { en: 'Plank', ko: '플랭크', region: 'core', unit: 'sec', body: true },
  cable_crunch: { en: 'Cable crunch', ko: '케이블 크런치', region: 'core' },
  hanging_knee_raise: { en: 'Hanging knee raise', ko: '행잉 니레이즈', region: 'core', body: true },
  abs: { en: 'Ab exercise of your choice', ko: '복근 운동', region: 'core', body: true },
};

// 요일별 루틴(주 3일·주 5일)은 멤버십 회원 전용이라 여기 두지 않는다 → DB member_routines() (0052).
// 한 줄 = 운동 1개: { ex: [운동 키], sets: [최소, 최대], reps: [최소, 최대] | null, join: 'or' | 'and', side: 각 다리 }

export const PRINCIPLES = [
  { icon: 'ph-timer', title: ['Session length', '운동 시간'], value: ['55–60 min', '55~60분'], body: ['Warm-up included.', '워밍업 포함이에요.'] },
  { icon: 'ph-barbell', title: ['Core lifts', '기본 운동'], value: ['Squat · Bench · Deadlift', '스쿼트 · 벤치 · 데드'], body: ['The three big lifts (SBD) anchor every week.', '삼대운동(SBD)이 매주 중심이에요.'] },
  { icon: 'ph-gauge', title: ['Effort', '강도'], value: ['1–3 reps in reserve', '1~3회 여유'], body: ['End every set able to do 1–3 more good reps.', '매 세트 1~3회는 더 할 수 있게 남겨요.'] },
  { icon: 'ph-trend-up', title: ['Progression', '진행 방식'], value: ['Progressive overload', '점진적 과부하'], body: ['Hit the top of the rep range, then add a little weight.', '반복수를 다 채우면 무게를 조금 올려요.'] },
];

export const TIMELINE = [
  { weeks: ['Weeks 1–2', '1~2주'], title: ['Learn the movements', '자세 익히기'], body: ['Use light weights and focus on form.', '가벼운 중량으로 자세를 익혀요.'] },
  { weeks: ['Weeks 3–6', '3~6주'], title: ['Build reps', '반복수 늘리기'], body: ['Run the standard sets and add reps each session.', '기본 세트 수로 하면서 반복수를 늘려요.'] },
  { weeks: ['Week 7', '7주'], title: ['Recover if needed', '필요하면 회복 주'], body: ['If you feel run down, cut sets by 30–40%.', '피로가 크면 세트를 30~40% 줄여요.'] },
  { weeks: ['Week 8', '8주'], title: ['Next step', '다음 단계'], body: ['Recovering well? Consider moving to the 5-day plan.', '회복이 잘 되면 주 5일 루틴으로 넘어가 보세요.'] },
];

// 화면 표시용: "케이블 시티드 로우 또는 바벨 로우" / "3세트 × 6~8회"
const range = (a, sep = '–') => (a.length > 1 && a[0] !== a[1] ? `${a[0]}${sep}${a[1]}` : `${a[0]}`);
export function exerciseName(r, lang) {
  const names = r.ex.map((k) => EXERCISES[k][lang === 'ko' ? 'ko' : 'en']);
  if (names.length === 1) return names[0];
  return names.join(r.join === 'and' ? ' + ' : lang === 'ko' ? ' 또는 ' : ' or ');
}
export function setsText(r, lang) {
  const ko = lang === 'ko';
  return ko ? `${r.join === 'and' ? '각 ' : ''}${range(r.sets, '~')}세트` : `${range(r.sets)} set${r.sets[r.sets.length - 1] > 1 ? 's' : ''}${r.join === 'and' ? ' each' : ''}`;
}
export function repsText(r, lang) {
  const ko = lang === 'ko';
  if (!r.reps) return ko ? '편한 만큼' : 'your pace';
  const unit = EXERCISES[r.ex[0]].unit === 'sec' ? (ko ? '초' : ' sec') : (ko ? '회' : ' reps');
  return `${range(r.reps, ko ? '~' : '–')}${unit}${r.side ? (ko ? ' (각 다리)' : ' each leg') : ''}`;
}
