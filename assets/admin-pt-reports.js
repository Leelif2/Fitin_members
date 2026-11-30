// 관리자 PT 리포트 (admin-pt-reports.html, 0050). 모든 데이터는 관리자 전용 DB 함수로만 읽는다(서버에서 관리자 확인).
// 회원이 쓴 글은 textContent로만 넣는다.
import { supabase, requireSession } from './supabase-client.js';
import { initViewToggle } from './view-toggle.js';
import { initLangToggle } from './i18n.js';
import { tr, textEl, el, kstToday } from './membership-ui.js';
import { PAIN, FOCUS } from './pt-report-options.js';

initViewToggle();
initLangToggle();

const $ = (id) => document.getElementById(id);
const icon = (name) => { const i = document.createElement('i'); i.className = `ph ${name}`; i.setAttribute('aria-hidden', 'true'); return i; };
const kst = (iso, opts) => [new Date(iso).toLocaleString('en-US', { timeZone: 'Asia/Seoul', ...opts }), new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', ...opts })];
const hm = (iso) => kst(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const md = (iso) => kst(iso, { month: 'short', day: 'numeric', weekday: 'short' });
const labels = (codes, list) => (codes || []).map((c) => { const x = list.find((o) => o[0] === c); return x ? tr(x[1], x[2]) : c; }).join(', ');

const REASONS = {
  low_satisfaction: ['Satisfaction 2 or lower', '만족도 2 이하'],
  pain: ['Reported pain', '통증 보고'],
  no_solo_plan: ['No solo workouts planned', '개인 운동 계획 0회'],
  missed_twice: ['Missed 2 reports in a row', '리포트 2회 연속 미제출'],
};
const ACTION_ERR = {
  already_sent: ['Already sent — the one-email limit is used.', '이미 보냈어요 (세션당 1통 제한).'],
  already_submitted: ['The member already submitted.', '회원이 이미 제출했어요.'],
  not_sent_yet: ['Send the first email before a reminder.', '첫 메일을 보낸 뒤에 다시 보낼 수 있어요.'],
  not_attended: ['Mark the session attended first.', '먼저 참석완료를 눌러 주세요.'],
};
const actionError = (e) => { const k = Object.keys(ACTION_ERR).find((x) => (e?.message || '').includes(x)); return k ? tr(...ACTION_ERR[k]) : tr('Something went wrong.', '문제가 생겼어요.'); };

// 리포트 상태 배지 (위험 신호는 --danger 외곽선 + 아이콘 + 문구)
function badge(row) {
  const st = row.report_status;
  const job = row.report_job || {};
  const danger = (iconName, en, ko) => el('span', 'tag ar-badge-danger', [icon(iconName), textEl('span', '', en, ko)]);
  if (!st || st === 'canceled') return textEl('span', 'tag', '—', '—');
  if (st === 'failed' && row.bounced) return danger('ph-envelope-simple-open', 'Bounced', '메일 반송');
  if (st === 'failed') return danger('ph-warning-circle', 'Send failed', '발송 실패');
  if (st === 'no_email') return danger('ph-envelope-simple', 'No / unverified email', '이메일 없음/미인증');
  if (st === 'opted_out') return textEl('span', 'tag tag-outline', 'Emails off', '메일 꺼둠');
  if (st === 'submitted') return el('span', 'tag tag-accent', [icon('ph-check'), textEl('span', '', 'Submitted', '제출됨')]);
  if (st === 'expired') return danger('ph-clock-countdown', 'Not submitted', '미제출');
  if (st === 'reminded') return textEl('span', 'tag', 'Reminder sent', '리마인드 보냄');
  if (st === 'sent') return textEl('span', 'tag', 'Sent', '발송됨');
  if (st === 'scheduled' && job.status === 'scheduled') { const t = hm(job.send_at); return textEl('span', 'tag tag-outline', `Sends ${t[0]}`, `발송 예정 ${t[1]}`); }
  return textEl('span', 'tag', 'Scheduled', '발송 예정');
}

// ── 오늘 PT ──────────────────────────────────────────────────────────────
async function loadDay() {
  const day = $('day').value || kstToday();
  const body = $('day-body');
  const { data, error } = await supabase.rpc('admin_pt_report_day', { p_date: day });
  if (error) { body.replaceChildren(); $('day-note').textContent = tr('Could not load sessions.', 'PT 목록을 불러오지 못했어요.'); return; }
  $('day-note').textContent = data.length ? '' : tr('No PT sessions on this day.', '이날 PT가 없어요.');
  body.replaceChildren(...data.map((row) => {
    const attended = row.attendance === 'attended';
    const job = row.report_job || {};
    const rem = row.reminder_job || {};
    const submitted = Boolean(row.submitted_at);
    const btn = (iconName, en, ko, fn, primary = false) => {
      const b = el('button', `btn ${primary ? 'btn-primary' : 'btn-secondary'}`, [icon(iconName), textEl('span', '', en, ko)]);
      b.type = 'button';
      b.addEventListener('click', async () => { b.disabled = true; await fn(); b.disabled = false; });
      return b;
    };
    const acts = el('div', 'ar-actions');
    acts.append(attended
      ? btn('ph-arrow-counter-clockwise', 'Undo attended', '참석 취소', () => setAttendance(row, 'scheduled'))
      : btn('ph-check', 'Mark attended', '참석완료', () => setAttendance(row, 'attended'), true));
    if (attended && !submitted && !['sent', 'sending'].includes(job.status) && !row.bounced) {
      acts.append(btn('ph-paper-plane-tilt', 'Send now', '지금 보내기', () => act('admin_pt_report_send_now', row, ['Queued — sending within a minute.', '보내는 중이에요. 1분 안에 나가요.'])));
    }
    if (attended && !submitted && job.status === 'sent' && !['sent', 'sending'].includes(rem.status) && !row.bounced) {
      acts.append(btn('ph-arrow-clockwise', 'Send again', '다시 보내기', () => act('admin_pt_report_resend', row, ['Reminder queued.', '리마인드를 보내는 중이에요.'])));
    }
    if (attended && !submitted) acts.append(btn('ph-link', 'Copy link', '링크 복사', () => copyLink(row)));
    return el('tr', '', [
      el('td', 'num', [hm(row.starts_at)[1]]),
      el('td', '', [row.member_name]),
      el('td', '', [attended ? textEl('span', 'tag tag-accent', 'Attended', '참석') : textEl('span', 'tag', row.attendance === 'no_show' ? 'No-show' : 'Scheduled', row.attendance === 'no_show' ? '노쇼' : '예약됨')]),
      el('td', '', [el('div', 'ar-badges', [badge(row)])]),
      el('td', '', [acts]),
    ]);
  }));
}

async function setAttendance(row, status) {
  const update = { attendance_status: status, attended_at: status === 'attended' ? new Date().toISOString() : null };
  const { error } = await supabase.from('bookings').update(update).eq('id', row.session_id);
  $('day-note').textContent = error ? tr('Could not change attendance.', '참석 상태를 바꾸지 못했어요.') : '';
  await refresh();
}

async function act(fn, row, okPair) {
  const { error } = await supabase.rpc(fn, { p_session: row.session_id });
  $('day-note').textContent = error ? actionError(error) : tr(...okPair);
  await loadDay();
}

async function copyLink(row) {
  const { data, error } = await supabase.rpc('admin_pt_report_link', { p_session: row.session_id });
  if (error || !data) { $('day-note').textContent = actionError(error); return; }
  const url = `${location.origin}/pt-report/${data}`;
  try {
    await navigator.clipboard.writeText(url);
    $('day-note').textContent = tr(`Link copied for ${row.member_name} (valid 72 hours).`, `${row.member_name}님 링크를 복사했어요 (72시간 유효).`);
  } catch {
    window.prompt(tr('Copy this link', '이 링크를 복사하세요'), url);
  }
}

// ── 요약 · 확인 필요 · 회원 선택 ─────────────────────────────────────────
let members = [];
async function loadOverview() {
  const { data, error } = await supabase.rpc('admin_pt_report_overview');
  if (error) return;
  const rate = data.sent_7d ? Math.round((data.submitted_7d / data.sent_7d) * 100) : null;
  const stat = (labelPair, value, subPair) => el('div', 'card ar-stat', [textEl('span', '', ...labelPair), el('strong', 'num', [value]), textEl('small', '', ...subPair)]);
  $('stats').replaceChildren(
    stat(['Submission rate (7 days)', '최근 7일 제출률'], rate == null ? '–' : `${rate}%`, [`${data.submitted_7d} of ${data.sent_7d} sent`, `발송 ${data.sent_7d}건 중 ${data.submitted_7d}건`]),
    stat(['Avg. satisfaction', '평균 만족도'], data.avg_satisfaction == null ? '–' : String(data.avg_satisfaction), ['out of 5 · 7 days', '5점 만점 · 최근 7일']),
    stat(['Avg. effort', '평균 강도'], data.avg_rpe == null ? '–' : String(data.avg_rpe), ['RPE 1–10 · 7 days', 'RPE 1~10 · 최근 7일']),
    stat(['Members to check', '확인 필요 회원'], String(data.attention.length), ['latest report', '가장 최근 리포트 기준']),
  );
  const ul = $('attn');
  ul.replaceChildren(...(data.attention.length ? data.attention.map((a) => {
    const view = el('button', 'btn btn-secondary btn-sm', [textEl('span', '', 'View reports', '기록 보기')]);
    view.type = 'button';
    view.addEventListener('click', () => { $('member').value = a.member_id; loadMember(); $('member-title').scrollIntoView({ block: 'start' }); });
    return el('li', '', [el('strong', '', [a.member_name]),
      el('div', 'ar-badges', a.reasons.map((r) => el('span', 'tag ar-badge-danger', [icon('ph-warning-circle'), textEl('span', '', ...(REASONS[r] || [r, r]))]))), view]);
  }) : [textEl('li', 'ar-empty', 'No one needs a check right now.', '지금 확인이 필요한 회원은 없어요.')]));
  members = data.members;
  const sel = $('member');
  const keep = sel.value;
  sel.replaceChildren(el('option', '', [tr('Choose a member', '회원을 고르세요')]), ...members.map((m) => { const o = el('option', '', [m.member_name]); o.value = m.member_id; return o; }));
  sel.firstChild.value = '';
  if (keep) sel.value = keep;
}

// ── 회원별 기록 ─────────────────────────────────────────────────────────
function chart(reports) {
  const pts = reports.filter((r) => r.submitted_at);
  if (pts.length < 2) return textEl('p', 'ar-empty', 'The trend appears after two submitted reports.', '리포트가 2개 이상 쌓이면 추이가 보여요.');
  const W = 1000; const H = 200; const L = 28; const R = 28; const T = 10; const B = 24;
  const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
  const y10 = (v) => T + (1 - (v - 1) / 9) * (H - T - B);
  const y5 = (v) => T + (1 - (v - 1) / 4) * (H - T - B);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', tr('Effort and satisfaction over time', '강도·만족도 추이'));
  const add = (tag, attrs, text) => { const n = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); if (text != null) n.textContent = text; svg.append(n); return n; };
  add('line', { class: 'axis', x1: L, x2: W - R, y1: H - B, y2: H - B });
  add('text', { x: 0, y: y10(10) + 4 }, '10'); add('text', { x: 0, y: y10(1) + 4 }, '1');
  add('text', { x: W - R + 6, y: y5(5) + 4 }, '5'); add('text', { x: W - R + 6, y: y5(1) + 4 }, '1');
  const line = (key, y, cls) => {
    const p = pts.map((r, i) => (r[key] == null ? null : `${x(i)},${y(r[key])}`)).filter(Boolean);
    if (p.length > 1) add('polyline', { class: cls, points: p.join(' ') });
    pts.forEach((r, i) => { if (r[key] != null) add('circle', { class: cls === 'l1' ? 'p1' : 'p2', cx: x(i), cy: y(r[key]), r: 3 }); });
  };
  line('rpe', y10, 'l1');
  line('satisfaction', y5, 'l2');
  add('text', { x: x(0), y: H - 6 }, md(pts[0].starts_at)[1]);
  add('text', { x: x(pts.length - 1), y: H - 6, 'text-anchor': 'end' }, md(pts[pts.length - 1].starts_at)[1]);
  return el('div', 'card ar-chart', [el('div', 'ar-legend', [el('span', '', [el('i'), textEl('span', '', 'Effort (RPE, left)', '강도 (RPE, 왼쪽)')]), el('span', '', [el('i', 'dash'), textEl('span', '', 'Satisfaction (right)', '만족도 (오른쪽)')])]), svg]);
}

const STATUS = { scheduled: ['Scheduled', '발송 예정'], sent: ['Sent', '발송됨'], reminded: ['Reminder sent', '리마인드 보냄'], submitted: ['Submitted', '제출됨'],
  expired: ['Not submitted', '미제출'], failed: ['Send failed', '발송 실패'], no_email: ['No email', '이메일 없음'], opted_out: ['Emails off', '메일 꺼둠'] };

async function loadMember() {
  const view = $('member-view');
  const id = $('member').value;
  if (!id) { view.replaceChildren(); return; }
  const { data, error } = await supabase.rpc('admin_pt_report_member', { p_member: id });
  if (error) { view.replaceChildren(textEl('p', 'ar-empty', 'Could not load reports.', '기록을 불러오지 못했어요.')); return; }
  const done = data.filter((r) => r.submitted_at);
  const last = done[done.length - 1];
  // 다음 세션 준비: 맨 위
  const prep = el('div', 'ar-prep', [
    el('div', 'card', [textEl('span', 'pr-label', 'Hard moves (last report)', '지난 리포트 · 어려웠던 동작'), el('p', '', [last?.hard || '–'])]),
    el('div', 'card', [textEl('span', 'pr-label', 'Next focus', '다음 집중 목표'), el('p', '', [last ? labels(last.focus, FOCUS) || '–' : '–'])]),
    el('div', 'card', [textEl('span', 'pr-label', 'Note to trainer', '트레이너에게 한마디'), el('p', '', [last?.to_trainer || '–'])]),
  ]);
  const rows = data.map((r) => el('tr', '', [
    el('td', '', [md(r.starts_at)[1]]),
    el('td', 'num', [String(r.session_no || '')]),
    el('td', '', [textEl('span', 'tag', ...(STATUS[r.status] || [r.status, r.status]))]),
    el('td', 'num', [r.rpe == null ? '–' : String(r.rpe)]),
    el('td', 'num', [r.satisfaction == null ? '–' : String(r.satisfaction)]),
    el('td', '', [labels((r.pain || []).filter((p) => p !== 'none'), PAIN) || '–']),
    el('td', '', [r.cue || '–']),
  ]));
  const table = el('div', 'ar-table-wrap', [el('table', 'table', [
    el('thead', '', [el('tr', '', [['Date', '날짜'], ['#', '회차'], ['Status', '상태'], ['Effort', '강도'], ['Satisfaction', '만족도'], ['Pain', '통증'], ['Form cue', '자세 포인트']].map((p) => textEl('th', '', ...p)))]),
    el('tbody', '', rows)])]);
  view.replaceChildren(prep, chart(data), table);
}

async function refresh() { await Promise.all([loadDay(), loadOverview()]); }

async function start() {
  const session = await requireSession();
  if (!session) return;
  const { error } = await supabase.rpc('pt_admin_guard');
  $('loading').hidden = true;
  if (error) { $('denied').hidden = false; return; }
  $('content').hidden = false;
  $('day').value = kstToday();
  $('day').addEventListener('change', loadDay);
  $('member').addEventListener('change', loadMember);
  await refresh();
}

window.addEventListener('fitin:lang-change', () => { if (!$('content').hidden) { refresh(); loadMember(); } });
start();
