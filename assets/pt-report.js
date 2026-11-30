// 오늘 PT 리포트 (pt-report.html, 0050).
//   /pt-report/{토큰}           → 메일 링크: 로그인 없이 그 세션 리포트 하나만 (열기만 해서는 아무것도 바뀌지 않음)
//   pt-report.html?session=번호 → 로그인한 회원: 내 세션 리포트
//   pt-report.html              → 로그인한 회원: 내 기록(작성할 리포트 + 지난 리포트) + 알림 설정
// 저장은 제출 버튼(pt_report_submit)에서만. 작성 중 내용은 이 브라우저에만 임시 저장(localStorage, try/catch).
// 회원이 쓴 글·DB 값은 모두 textContent로만 넣는다.
import { supabase, requireSession } from './supabase-client.js';
import { initViewToggle } from './view-toggle.js';
import { initLangToggle } from './i18n.js';
import { tr, textEl, el } from './membership-ui.js';
import { BODY, PAIN, FOCUS } from './pt-report-options.js';

initViewToggle();
initLangToggle();

const app = document.getElementById('app');
const TOKEN = (location.pathname.match(/^\/pt-report\/([A-Za-z0-9_-]{43,128})\/?$/) || [])[1] || null;
const SESSION = Number(new URLSearchParams(location.search).get('session')) || null;

const labelOf = (list, code) => { const x = list.find((o) => o[0] === code); return x ? tr(x[1], x[2]) : code; };

const ERR = {
  body_parts_required: ['Pick at least one body part.', '부위를 하나 이상 골라 주세요.'],
  cue_required: ['Write at least one line.', '한 줄이라도 적어 주세요.'],
  consent_required: ['To record pain, tick the health-information consent first.', '통증을 기록하려면 먼저 건강 정보 동의에 체크해 주세요.'],
  expired: ['This link has expired. Please ask your trainer to send it again.', '링크가 만료됐어요. 담당 트레이너에게 다시 보내 달라고 요청해 주세요.'],
  locked: ['Editing closed 24 hours after you submitted.', '제출하고 24시간이 지나 더는 고칠 수 없어요.'],
  invalid_token: ['This link isn’t valid. Please ask your trainer to send it again.', '올바른 링크가 아니에요. 담당 트레이너에게 다시 보내 달라고 요청해 주세요.'],
  not_found: ['We couldn’t find this PT report.', '이 PT 리포트를 찾을 수 없어요.'],
  too_long: ['Some text is too long (max 1,000 characters).', '글이 너무 길어요 (최대 1,000자).'],
  invalid_value: ['Some answers aren’t valid. Please check and try again.', '올바르지 않은 값이 있어요. 확인 후 다시 제출해 주세요.'],
};
const errText = (error) => {
  const msg = error?.message || '';
  const code = Object.keys(ERR).find((k) => msg.includes(k));
  return code ? tr(...ERR[code]) : tr('Something went wrong. Please try again.', '문제가 생겼어요. 다시 시도해 주세요.');
};

// ── 표시 형식 (항상 한국 시간) ────────────────────────────────────────────
const fmt = (iso, opts) => [new Date(iso).toLocaleString('en-US', { timeZone: 'Asia/Seoul', ...opts }), new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', ...opts })];
const datePair = (iso) => fmt(iso, { month: 'short', day: 'numeric', weekday: 'short' });
const dateTimePair = (iso) => fmt(iso, { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const nthPair = (n) => (n ? [`Session ${n}`, `${n}번째 PT`] : ['PT session', 'PT']);
const icon = (name) => { const i = document.createElement('i'); i.className = `ph ${name}`; i.setAttribute('aria-hidden', 'true'); return i; };

// ── 임시 저장 ─────────────────────────────────────────────────────────────
const draftKey = (sid) => `fitin-pt-report-draft:${sid}`;
const readDraft = (sid) => { try { return JSON.parse(localStorage.getItem(draftKey(sid)) || 'null'); } catch { return null; } };
const writeDraft = (sid, data) => { try { localStorage.setItem(draftKey(sid), JSON.stringify(data)); } catch { /* 저장 못 해도 작성은 계속 */ } };
const clearDraft = (sid) => { try { localStorage.removeItem(draftKey(sid)); } catch { /* 무시 */ } };

const blankForm = () => ({
  body_parts: [], exercises: [{ name: '', kg: null, sets: null, reps: null }, { name: '', kg: null, sets: null, reps: null }],
  cue: '', learned: '', hard: '', rpe: null, condition: null, pain: [], pain_note: '', solo_planned: 2, focus: [],
  pledge: '', satisfaction: null, to_trainer: '', health_consent: false,
});

// ── 작은 부품 ─────────────────────────────────────────────────────────────
let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

function group(labelPair, required, ...kids) {
  const g = el('div', 'pr-group');
  const lab = el('span', 'pr-label', [textEl('span', '', ...labelPair)]);
  if (required) lab.append(' ', textEl('b', '', '(required)', '(필수)'));
  g.append(lab, ...kids);
  return g;
}

function errLine() {
  const p = el('p', 'pr-err', [icon('ph-warning-circle'), el('span')]);
  p.hidden = true;
  p.setAttribute('role', 'alert');
  return p;
}

// 칩: multi=체크박스 / 단일=라디오. 값이 바뀌면 onChange(선택 목록)
function chips(name, options, selected, multi, onChange, aria) {
  const box = el('div', 'seg');
  box.setAttribute('role', multi ? 'group' : 'radiogroup');
  box.setAttribute('aria-label', tr(...aria));
  for (const [code, en, ko] of options) {
    const input = document.createElement('input');
    input.type = multi ? 'checkbox' : 'radio';
    input.name = name;
    input.value = code;
    input.checked = selected.includes(code);
    const label = el('label', 'seg-opt', [input, textEl('span', '', en, ko)]);
    box.append(label);
  }
  box.addEventListener('change', () => onChange([...box.querySelectorAll('input:checked')].map((x) => x.value), box));
  return box;
}

function scale(name, n, value, ends, onChange) {
  const box = el('div', `seg pr-scale${n > 5 ? ' ten' : ''}`);
  box.style.setProperty('--n', String(n));
  box.setAttribute('role', 'radiogroup');
  box.setAttribute('aria-label', tr(...ends.aria));
  for (let i = 1; i <= n; i++) {
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = String(i);
    input.checked = value === i;
    input.setAttribute('aria-label', String(i));
    box.append(el('label', 'seg-opt', [input, el('span', '', [String(i)])]));
  }
  box.addEventListener('change', () => onChange(Number(box.querySelector('input:checked').value)));
  return [box, el('div', 'pr-ends', [textEl('span', '', ...ends.lo), textEl('span', '', ...ends.hi)])];
}

function textInput(value, onInput, { multiline = false, max = 1000, placeholder = null, labelPair } = {}) {
  const input = document.createElement(multiline ? 'textarea' : 'input');
  input.className = 'input';
  if (!multiline) input.type = 'text';
  input.maxLength = max;
  input.value = value || '';
  input.id = nextId('t');
  if (placeholder) { input.dataset.i18nKoPlaceholder = placeholder[1]; input.placeholder = tr(...placeholder); }
  if (labelPair) input.setAttribute('aria-label', tr(...labelPair));
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

function step(n, titlePair, ...kids) {
  return el('section', 'card pr-step', [el('div', 'pr-step-head', [el('span', 'pr-step-no num', [String(n)]), textEl('h2', '', ...titlePair)]), ...kids]);
}

// ── 화면: 작성 / 수정 ─────────────────────────────────────────────────────
function renderForm(payload, ctx) {
  const s = payload.session;
  const sid = s.id;
  const editing = payload.state === 'edit';
  const f = { ...blankForm(), ...(payload.report || {}), ...(editing ? {} : readDraft(sid) || {}) };
  if (!Array.isArray(f.exercises) || !f.exercises.length) f.exercises = blankForm().exercises;
  const consentDone = payload.health_consent;
  const save = () => { if (!editing) writeDraft(sid, f); };
  const errs = {};

  // 1. 오늘 세션
  const facts = el('dl', 'pr-facts', [
    el('div', '', [textEl('dt', '', 'Member', '회원'), el('dd', '', [s.member_name || '-'])]),
    el('div', '', [textEl('dt', '', 'Date', '날짜'), textEl('dd', '', ...datePair(s.starts_at))]),
    el('div', '', [textEl('dt', '', 'Trainer', '담당 트레이너'), el('dd', '', [s.trainer_name || 'Fitin'])]),
    el('div', '', [textEl('dt', '', 'Session', '회차'), textEl('dd', 'num', ...nthPair(s.session_no))]),
  ]);

  // 2. 오늘 한 운동
  errs.body_parts = errLine();
  const bodyGroup = group(['Body parts trained', '운동 부위'], true,
    chips('body', BODY, f.body_parts, true, (v) => { f.body_parts = v; save(); if (v.length) setErr('body_parts', null); }, ['Body parts', '운동 부위']), errs.body_parts);
  const rows = el('div', 'pr-ex-rows');
  const exRow = (ex) => {
    const name = textInput(ex.name, (v) => { ex.name = v; save(); }, { max: 60, placeholder: ['e.g. Squat', '예: 스쿼트'], labelPair: ['Exercise', '종목명'] });
    name.classList.add('pr-ex-name');
    const num = (key, labelPair, step = 1) => {
      const input = document.createElement('input');
      input.className = 'input';
      input.type = 'number';
      input.inputMode = step === 1 ? 'numeric' : 'decimal';
      input.min = '0';
      input.step = String(step);
      input.value = ex[key] ?? '';
      input.setAttribute('aria-label', tr(...labelPair));
      input.placeholder = tr(...(labelPair[0] === 'kg' ? ['kg', 'kg'] : labelPair));
      input.addEventListener('input', () => { ex[key] = input.value === '' ? null : Number(input.value); save(); });
      return input;
    };
    const del = el('button', 'btn btn-ghost btn-icon', [icon('ph-x')]);
    del.type = 'button';
    del.setAttribute('aria-label', tr('Remove row', '행 삭제'));
    const row = el('div', 'pr-ex-row', [name, num('kg', ['kg', '무게(kg)'], 0.5), num('sets', ['Sets', '세트']), num('reps', ['Reps', '횟수']), del]);
    del.addEventListener('click', () => { f.exercises.splice(f.exercises.indexOf(ex), 1); row.remove(); save(); });
    return row;
  };
  f.exercises.forEach((ex) => rows.append(exRow(ex)));
  const add = el('button', 'btn btn-secondary btn-sm pr-ex-add', [icon('ph-plus'), textEl('span', '', 'Add exercise', '종목 추가')]);
  add.type = 'button';
  add.addEventListener('click', () => {
    if (f.exercises.length >= 20) return;
    const ex = { name: '', kg: null, sets: null, reps: null };
    f.exercises.push(ex);
    const row = exRow(ex);
    rows.append(row);
    row.querySelector('input').focus();
    save();
  });
  const exGroup = group(['Exercises', '종목'], false,
    el('div', 'pr-ex-head', [textEl('span', '', 'Exercise', '종목명'), textEl('span', '', 'kg', '무게(kg)'), textEl('span', '', 'Sets', '세트'), textEl('span', '', 'Reps', '횟수'), el('span')]),
    rows, add);

  // 3. 오늘 배운 것
  errs.cue = errLine();
  const cue = textInput(f.cue, (v) => { f.cue = v; save(); if (v.trim()) setErr('cue', null); }, { multiline: true, placeholder: ['e.g. Squat: knees track over toes, keep ribs down', '예: 스쿼트 내려갈 때 무릎이 발끝 방향으로, 갈비뼈 닫기'], labelPair: ['Most memorable form cue', '가장 기억에 남는 자세 포인트'] });
  const cueGroup = group(['Most memorable form cue', '가장 기억에 남는 자세 포인트'], true, cue, errs.cue);
  const learned = group(['Something new I learned', '새로 알게 된 것'], false, textInput(f.learned, (v) => { f.learned = v; save(); }, { multiline: true, labelPair: ['Something new I learned', '새로 알게 된 것'] }));
  const hard = group(['Moves that still feel hard or confusing', '아직 어렵거나 헷갈리는 동작'], false,
    textInput(f.hard, (v) => { f.hard = v; save(); }, { multiline: true, labelPair: ['Moves that still feel hard', '아직 어렵거나 헷갈리는 동작'] }),
    textEl('p', 'pr-hint', 'We’ll go over it again next session.', '다음 세션에서 다시 봐 드릴게요.'));

  // 4. 오늘 몸 상태
  const rpe = group(['Effort (RPE 1–10)', '운동 강도 (RPE 1~10)'], false,
    ...scale('rpe', 10, f.rpe, { lo: ['1 Very light', '1 아주 가벼움'], hi: ['10 Max', '10 한계'], aria: ['Effort', '운동 강도'] }, (v) => { f.rpe = v; save(); }));
  const cond = group(['How you felt (1–5)', '컨디션 (1~5)'], false,
    ...scale('condition', 5, f.condition, { lo: ['1 Bad', '1 나쁨'], hi: ['5 Great', '5 최고'], aria: ['Condition', '컨디션'] }, (v) => { f.condition = v; save(); }));
  const painNote = textInput(f.pain_note, (v) => { f.pain_note = v; save(); }, { multiline: true, labelPair: ['How did it feel?', '어떻게 불편했나요?'] });
  const painNoteGroup = group(['How did it feel?', '어떻게 불편했나요?'], false, painNote);
  const showNote = () => { painNoteGroup.hidden = !f.pain.some((p) => p !== 'none'); };
  const painChips = chips('pain', PAIN, f.pain, true, (v, box) => {
    // "없음"을 고르면 나머지 해제, 다른 부위를 고르면 "없음" 해제
    const added = v.filter((x) => !f.pain.includes(x));
    let next = v;
    if (added.includes('none')) next = ['none'];
    else if (added.length) next = v.filter((x) => x !== 'none');
    box.querySelectorAll('input').forEach((i) => { i.checked = next.includes(i.value); });
    f.pain = next;
    showNote();
    save();
  }, ['Discomfort or pain', '불편하거나 아픈 곳']);
  const painGroup = group(['Any discomfort or pain?', '불편하거나 아픈 곳'], false, painChips);
  showNote();
  const painWrap = el('div', 'pr-group', [painGroup, painNoteGroup]);
  let consentBox = null;
  if (!consentDone) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(f.health_consent);
    consentBox = el('label', 'pr-consent', [cb, el('span', '', [
      textEl('strong', '', '[Optional] ', '[선택] '),
      textEl('span', '', 'I agree to the collection and use of health information (pain areas and notes) so the trainer can adjust exercises and intensity. Kept until I withdraw consent or leave Fitin. You can refuse — the rest of the report still works.',
        '트레이너가 동작·강도를 조정할 수 있도록 건강 정보(통증 부위·메모)를 수집·이용하는 데 동의합니다. 동의를 철회하거나 탈퇴할 때까지 보관해요. 거부할 수 있고, 거부해도 나머지 리포트는 제출할 수 있어요.'),
    ])]);
    painWrap.hidden = !cb.checked;
    cb.addEventListener('change', () => {
      f.health_consent = cb.checked;
      painWrap.hidden = !cb.checked;
      if (!cb.checked) { f.pain = []; f.pain_note = ''; painChips.querySelectorAll('input').forEach((i) => { i.checked = false; }); showNote(); }
      save();
    });
  }

  // 5. 앞으로의 방향
  const out = el('output', 'num', [String(f.solo_planned)]);
  const stepBtn = (d, iconName, labelPair) => {
    const b = el('button', 'btn btn-secondary btn-icon', [icon(iconName)]);
    b.type = 'button';
    b.setAttribute('aria-label', tr(...labelPair));
    b.addEventListener('click', () => { f.solo_planned = Math.max(0, Math.min(7, f.solo_planned + d)); out.textContent = String(f.solo_planned); save(); });
    return b;
  };
  const solo = group(['Solo workouts before the next PT', '다음 PT까지 혼자 운동할 횟수'], false,
    el('div', 'pr-stepper', [stepBtn(-1, 'ph-minus', ['Fewer', '줄이기']), out, stepBtn(1, 'ph-plus', ['More', '늘리기']), textEl('span', 'pr-hint', 'times', '회')]));
  const focus = group(['What to focus on next session', '다음 세션에서 집중하고 싶은 것'], false, chips('focus', FOCUS, f.focus, true, (v) => { f.focus = v; save(); }, ['Focus', '집중할 것']));
  const pledge = group(['My pledge this week', '이번 주 나의 다짐'], false, textInput(f.pledge, (v) => { f.pledge = v; save(); }, { max: 200, labelPair: ['My pledge this week', '이번 주 나의 다짐'] }));
  const sat = group(['How was today’s PT? (1–5)', '오늘 PT 만족도 (1~5)'], false,
    ...scale('sat', 5, f.satisfaction, { lo: ['1 Not great', '1 아쉬움'], hi: ['5 Excellent', '5 아주 좋음'], aria: ['Satisfaction', '만족도'] }, (v) => { f.satisfaction = v; save(); }));
  const toTrainer = group(['A note for your trainer', '트레이너에게 한마디'], false, textInput(f.to_trainer, (v) => { f.to_trainer = v; save(); }, { multiline: true, labelPair: ['A note for your trainer', '트레이너에게 한마디'] }));

  const setErr = (key, pair) => {
    const line = errs[key];
    const g = line.closest('.pr-group');
    line.hidden = !pair;
    g.classList.toggle('is-error', Boolean(pair));
    if (pair) line.querySelector('span').textContent = tr(...pair);
    if (key === 'cue') cue.setAttribute('aria-invalid', pair ? 'true' : 'false');
  };

  const banner = el('div', 'pr-banner', [icon('ph-warning-circle'), el('span')]);
  banner.hidden = true;
  banner.setAttribute('role', 'alert');
  const submit = el('button', 'btn btn-primary btn-lg', [textEl('span', '', editing ? 'Save changes' : 'Submit my report', editing ? '수정 저장하기' : '기록 제출하기')]);
  submit.type = 'button';
  submit.addEventListener('click', async () => {
    banner.hidden = true;
    const bad = [];
    if (!f.body_parts.length) { setErr('body_parts', ERR.body_parts_required); bad.push(bodyGroup); } else setErr('body_parts', null);
    if (!f.cue.trim()) { setErr('cue', ERR.cue_required); bad.push(cueGroup); } else setErr('cue', null);
    if (bad.length) {
      bad[0].scrollIntoView({ block: 'center' });
      (bad[0].querySelector('input, textarea') || bad[0]).focus({ preventScroll: true });
      return;
    }
    submit.disabled = true;
    const data = {
      body_parts: f.body_parts,
      exercises: f.exercises.filter((e) => (e.name || '').trim() || e.kg != null || e.sets != null || e.reps != null)
        .map((e) => ({ name: (e.name || '').trim(), kg: e.kg, sets: e.sets, reps: e.reps })),
      cue: f.cue, learned: f.learned, hard: f.hard, rpe: f.rpe, condition: f.condition,
      pain: consentDone || f.health_consent ? f.pain : [], pain_note: consentDone || f.health_consent ? f.pain_note : '',
      solo_planned: f.solo_planned, focus: f.focus, pledge: f.pledge, satisfaction: f.satisfaction, to_trainer: f.to_trainer,
      health_consent: Boolean(f.health_consent),
    };
    const { data: res, error } = await supabase.rpc('pt_report_submit', { p_token: ctx.token, p_session: ctx.token ? null : sid, p_data: data });
    submit.disabled = false;
    if (error) {
      const m = error.message || '';
      if (m.includes('body_parts_required')) { setErr('body_parts', ERR.body_parts_required); bodyGroup.scrollIntoView({ block: 'center' }); return; }
      if (m.includes('cue_required')) { setErr('cue', ERR.cue_required); cueGroup.scrollIntoView({ block: 'center' }); return; }
      banner.querySelector('span').textContent = errText(error);
      banner.hidden = false;
      banner.scrollIntoView({ block: 'center' });
      return;
    }
    clearDraft(sid);
    renderDone(res, ctx);
  });

  const steps = el('div', 'pr-steps', [
    step(1, ['Today’s session', '오늘 세션'], facts),
    step(2, ['What I did today', '오늘 한 운동'], bodyGroup, exGroup),
    step(3, ['What I learned', '오늘 배운 것'], cueGroup, learned, hard),
    step(4, ['How my body felt', '오늘 몸 상태'], rpe, cond, ...(consentBox ? [consentBox] : []), painWrap),
    step(5, ['Looking ahead', '앞으로의 방향'], solo, focus, pledge, sat, toTrainer),
  ]);
  const kids = [
    textEl('h1', '', 'Today’s PT report', '오늘 PT 리포트'),
    textEl('p', 'pr-lead', 'Three minutes is enough. Your trainer uses it to plan the next session.', '3분이면 충분해요. 담당 트레이너가 다음 세션 준비에 바로 반영해요.'),
  ];
  if (editing) kids.push(textEl('p', 'pr-note', ...((until) => [`Submitted. You can edit until ${until[0]}.`, `제출했어요. ${until[1]}까지 고칠 수 있어요.`])(dateTimePair(payload.edit_until))));
  kids.push(banner, steps, el('div', 'pr-submit-bar', [submit]));
  app.replaceChildren(...kids);
}

// ── 화면: 제출 완료 / 만료 / 잠김 ─────────────────────────────────────────
function renderDone(res, ctx) {
  const meta = el('p', 'pr-done-meta', [
    textEl('span', 'num', ...nthPair(res.session_no)),
    ...(res.rpe ? [textEl('span', '', `Effort ${res.rpe}`, `강도 ${res.rpe}`)] : []),
    ...(res.satisfaction ? [textEl('span', '', `Satisfaction ${res.satisfaction}`, `만족도 ${res.satisfaction}`)] : []),
    textEl('span', '', `${res.solo_planned ?? 0} solo workouts before next PT`, `다음 PT까지 개인 운동 ${res.solo_planned ?? 0}회`),
  ]);
  const actions = el('div', 'pr-done-meta');
  const edit = el('button', 'btn btn-secondary', [textEl('span', '', 'Edit', '수정하기')]);
  edit.type = 'button';
  edit.addEventListener('click', () => load(ctx));
  actions.append(edit, el('a', 'btn btn-ghost', [textEl('span', '', 'My records', '내 기록 보기')]));
  actions.lastChild.href = 'pt-report.html';
  app.replaceChildren(el('section', 'card pr-done', [
    icon('ph-check-circle'),
    textEl('h1', '', 'Today’s record is saved', '오늘 기록이 저장됐어요'),
    meta,
    textEl('p', 'pr-hint', 'You can edit it for 24 hours.', '24시간 동안 고칠 수 있어요.'),
    actions,
  ]));
  window.scrollTo(0, 0);
}

function renderMessage(titlePair, bodyPair) {
  app.replaceChildren(el('section', 'card pr-done', [icon('ph-clock-countdown'), textEl('h1', '', ...titlePair), textEl('p', 'pr-hint', ...bodyPair)]));
}

function reportDetails(r) {
  const list = (codes, opts) => (codes || []).map((c) => labelOf(opts, c)).join(', ');
  const rows = [
    [['Body parts', '운동 부위'], list(r.body_parts, BODY)],
    [['Exercises', '종목'], (r.exercises || []).map((e) => [e.name, e.kg != null ? `${e.kg}kg` : null, e.sets ? `${e.sets}×${e.reps ?? '-'}` : null].filter(Boolean).join(' ')).join('\n')],
    [['Form cue', '자세 포인트'], r.cue],
    [['Learned', '새로 알게 된 것'], r.learned],
    [['Still hard', '어려운 동작'], r.hard],
    [['Effort', '운동 강도'], r.rpe ? `RPE ${r.rpe}` : ''],
    [['Condition', '컨디션'], r.condition ? `${r.condition} / 5` : ''],
    [['Discomfort', '불편한 곳'], [list(r.pain, PAIN), r.pain_note].filter(Boolean).join(' — ')],
    [['Solo workouts', '개인 운동'], r.solo_planned != null ? tr(`${r.solo_planned} times`, `${r.solo_planned}회`) : ''],
    [['Next focus', '다음 집중'], list(r.focus, FOCUS)],
    [['Pledge', '다짐'], r.pledge],
    [['Satisfaction', '만족도'], r.satisfaction ? `${r.satisfaction} / 5` : ''],
    [['To trainer', '트레이너에게'], r.to_trainer],
  ].filter(([, v]) => v);
  const dl = el('dl', 'pr-kv');
  for (const [k, v] of rows) dl.append(textEl('dt', '', ...k), el('dd', '', [String(v)]));
  return dl;
}

function renderLocked(payload) {
  const s = payload.session;
  app.replaceChildren(
    textEl('h1', '', 'Today’s PT report', '오늘 PT 리포트'),
    textEl('p', 'pr-lead', ...((d) => [`${d[0]} · submitted — editing has closed.`, `${d[1]} · 제출 완료 — 이제 고칠 수 없어요.`])(datePair(s.starts_at))),
    el('section', 'card pr-step', [reportDetails(payload.report)]),
  );
}

// ── 화면: 내 기록 + 알림 설정 ─────────────────────────────────────────────
async function renderList() {
  const session = await requireSession();
  if (!session) return;
  const [{ data: list, error }, settings] = await Promise.all([
    supabase.rpc('pt_report_my_list'),
    supabase.from('pt_report_member_settings').select('email_opt_out, health_consent_at').eq('user_id', session.user.id).maybeSingle(),
  ]);
  const items = error ? [] : list || [];
  const todo = items.filter((x) => x.state === 'open');
  const past = items.filter((x) => x.state !== 'open');
  const kids = [
    textEl('h1', '', 'My PT reports', '내 PT 기록'),
    textEl('p', 'pr-lead', 'Reports you write after each PT, newest first.', 'PT가 끝날 때마다 남긴 기록이에요. 최근 PT가 위에 있어요.'),
  ];
  if (error) kids.push(textEl('p', 'pr-note', 'PT reports are being set up — please check back soon.', 'PT 리포트 기능을 준비 중이에요. 잠시 후 다시 확인해 주세요.'));
  if (todo.length) {
    const ul = el('ul', 'pr-list');
    for (const x of todo) {
      const go = el('a', 'btn btn-primary btn-sm', [textEl('span', '', 'Write', '기록하기')]);
      go.href = `pt-report.html?session=${encodeURIComponent(x.session_id)}`;
      ul.append(el('li', 'card pr-item', [el('div', 'pr-item-head', [
        el('div', 'pr-item-title', [textEl('strong', '', ...datePair(x.starts_at)), textEl('span', '', ...nthPair(x.session?.session_no))]), go])]));
    }
    kids.push(el('section', 'pr-section', [textEl('h2', '', 'To write', '작성할 리포트'), ul]));
  }
  const ul = el('ul', 'pr-list');
  for (const x of past) {
    const tag = x.state === 'expired' ? textEl('span', 'tag tag-outline', 'Not submitted', '미제출') : textEl('span', 'tag', ...nthPair(x.session?.session_no));
    if (x.state === 'expired' || !x.report) {
      ul.append(el('li', 'card pr-item', [el('div', 'pr-item-head', [el('div', 'pr-item-title', [textEl('strong', '', ...datePair(x.starts_at))]), tag])]));
      continue;
    }
    const body = el('div', 'pr-item-body', [reportDetails(x.report)]);
    if (x.state === 'edit') {
      const e = el('a', 'btn btn-secondary btn-sm', [textEl('span', '', 'Edit', '수정하기')]);
      e.href = `pt-report.html?session=${encodeURIComponent(x.session_id)}`;
      body.append(el('div', '', [e]));
    }
    ul.append(el('li', '', [el('details', 'card pr-item', [
      el('summary', '', [el('div', 'pr-item-title', [textEl('strong', '', ...datePair(x.starts_at)), x.report.cue ? el('span', '', [x.report.cue.slice(0, 60)]) : el('span')]), tag]),
      body])]));
  }
  kids.push(el('section', 'pr-section', [textEl('h2', '', 'Past reports', '지난 리포트'),
    past.length ? ul : textEl('p', 'pr-hint', 'No reports yet.', '아직 기록이 없어요.')]));

  // 알림 설정
  const s = settings.data || { email_opt_out: false, health_consent_at: null };
  const mailBox = document.createElement('input');
  mailBox.type = 'checkbox';
  mailBox.id = 'pr-mail';
  mailBox.checked = !s.email_opt_out;
  const note = el('p', 'pr-hint', []);
  note.setAttribute('aria-live', 'polite');
  mailBox.addEventListener('change', async () => {
    const { error: e } = await supabase.rpc('pt_report_set_prefs', { p_email_opt_out: !mailBox.checked, p_withdraw_health: false });
    if (e) { mailBox.checked = !mailBox.checked; note.textContent = errText(e); return; }
    note.textContent = mailBox.checked ? tr('You’ll get an email after each PT.', 'PT가 끝나면 메일을 받아요.') : tr('PT report emails are off. You can still write reports here.', 'PT 리포트 메일을 껐어요. 이 화면에서는 계속 기록할 수 있어요.');
  });
  const mailLabel = textEl('label', '', 'Email me a report link after each PT', 'PT가 끝나면 리포트 링크 메일 받기');
  mailLabel.htmlFor = 'pr-mail';
  const settingsKids = [el('div', 'pr-row', [mailLabel, mailBox])];
  if (s.health_consent_at) {
    const w = el('button', 'btn btn-secondary btn-sm', [textEl('span', '', 'Withdraw', '동의 철회')]);
    w.type = 'button';
    w.addEventListener('click', async () => {
      if (!window.confirm(tr('Withdraw consent and delete the pain notes you’ve recorded?', '동의를 철회하고 그동안 기록한 통증 정보를 지울까요?'))) return;
      const { error: e } = await supabase.rpc('pt_report_set_prefs', { p_email_opt_out: null, p_withdraw_health: true });
      if (e) { note.textContent = errText(e); return; }
      renderList();
    });
    settingsKids.push(el('div', 'pr-row', [textEl('span', '', 'Health information (pain) consent: given', '건강 정보(통증) 수집 동의: 동의함'), w]));
  } else {
    settingsKids.push(textEl('p', 'pr-hint', 'Health information (pain) consent: not given. You can agree inside a report.', '건강 정보(통증) 수집 동의: 동의 안 함. 리포트를 쓸 때 동의할 수 있어요.'));
  }
  settingsKids.push(note);
  const settingsSec = el('section', 'pr-section', [textEl('h2', '', 'Notification settings', '알림 설정'), el('div', 'card pr-step', settingsKids)]);
  settingsSec.id = 'settings';
  kids.push(settingsSec);
  app.replaceChildren(...kids);
  if (location.hash === '#settings') settingsSec.scrollIntoView();
}

// ── 시작 ──────────────────────────────────────────────────────────────────
async function load(ctx) {
  let res;
  if (ctx.token) res = await supabase.rpc('pt_report_get', { p_token: ctx.token });
  else {
    const session = await requireSession();
    if (!session) return;
    res = await supabase.rpc('pt_report_my', { p_session: ctx.session });
  }
  if (res.error) {
    renderMessage(['We couldn’t open this report', '리포트를 열 수 없어요'], (ERR[Object.keys(ERR).find((k) => (res.error.message || '').includes(k))] || ERR.invalid_token));
    return;
  }
  const p = res.data;
  if (p.state === 'expired') { renderMessage(['This link has expired', '링크가 만료됐어요'], ERR.expired); return; }
  if (p.state === 'locked') { renderLocked(p); return; }
  renderForm(p, ctx);
  // 화면이 그려진 뒤에만 열람 기록 (메일 보안 스캐너의 미리 열기는 이 요청을 보내지 않는다)
  if (ctx.token && p.state === 'open') requestAnimationFrame(() => { supabase.rpc('pt_report_mark_opened', { p_token: ctx.token }); });
}

const ctx = { token: TOKEN, session: SESSION };
if (TOKEN || SESSION) load(ctx); else renderList();
// 언어를 바꾸면 고정 문구는 i18n이 바꾼다. 목록 화면만 다시 그린다(작성 중인 폼은 그대로 둔다)
window.addEventListener('fitin:lang-change', () => { if (!TOKEN && !SESSION) renderList(); });
