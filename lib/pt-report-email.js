// "오늘 PT 리포트" 메일 내용 (api/pt-report-dispatch.js가 쓴다). 서버 전용 — 브라우저에서 불러오지 않는다.
// 메일 앱은 CSS 변수·웹폰트를 못 쓰므로 Gallery(밝은) 테마 토큰 값을 인라인으로 옮겨 쓴다 (토큰 밖 hex 예외 파일).
// 리포트 내용(통증 등)은 절대 넣지 않는다. 회원 이름은 이스케이프해서 텍스트로만 넣는다.
const SITE = 'https://www.fitinconnection.com';

// Gallery 토큰 (_ds/.../styles.css html[data-theme="light"])
const T = {
  bg: '#F3F3F3', surface: '#FFFFFF', text: '#0A0A0A', text2: '#3B3B3B', text3: '#626262',
  line: '#E2E2E2', btnText: '#F5F5F5',
};
const FONT = "-apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Malgun Gothic', 'Segoe UI', Roboto, sans-serif";

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const kstDate = (iso) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(iso));
const kstDateTime = (iso) => new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(iso));

const reportLink = (token) => `${SITE}/pt-report/${token}`;
const SETTINGS_LINK = `${SITE}/pt-report.html#settings`;

function content(kind, ctx, link) {
  const name = ctx.member_name || '회원';
  const date = kstDate(ctx.starts_at);
  const no = ctx.session_no ? `${ctx.session_no}번째` : '';
  const until = kstDateTime(ctx.link_expires_at);
  if (kind === 'reminder') {
    return {
      subject: '[Fitin] 오늘 PT 기록이 아직 비어 있어요',
      preheader: `${date} ${no} PT 기록을 3분만 남겨 주세요.`,
      lines: [`${name}님, 기억이 생생할 때 3분만 남겨 주세요.`, '다음 세션이 더 정확해집니다.'],
      link, until,
    };
  }
  return {
    subject: `[Fitin] 오늘 PT 수고하셨어요, ${name}님 — 3분 기록 남기기`,
    preheader: `${date} ${no} PT에서 배운 것을 기록해 주세요.`,
    heading: `${name}님, 오늘 PT 수고하셨어요!`,
    lines: [
      `${date} ${no} PT가 끝났어요.`,
      '오늘 배운 자세 포인트와 다음 목표를 3분만 기록해 주세요.',
      `담당 ${ctx.trainer_name || 'Fitin'} 트레이너가 다음 세션 준비에 바로 반영합니다.`,
    ],
    link, until,
  };
}

function html(c) {
  const p = (t) => `<p style="margin:0 0 6px;font-size:16px;line-height:1.7;color:${T.text2}">${esc(t)}</p>`;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(c.subject)}</title></head>
<body style="margin:0;padding:0;background:${T.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${T.bg}">${esc(c.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${T.bg}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${T.surface};border-radius:16px;font-family:${FONT}">
<tr><td style="padding:36px 32px 8px">
  <p style="margin:0 0 20px;font-size:13px;letter-spacing:0.04em;color:${T.text3}">FITIN CONNECTION</p>
  ${c.heading ? `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.4;font-weight:600;color:${T.text}">${esc(c.heading)}</h1>` : ''}
  ${c.lines.map(p).join('\n  ')}
</td></tr>
<tr><td style="padding:20px 32px 8px">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td align="center" bgcolor="${T.text}" style="border-radius:999px">
      <a href="${esc(c.link)}" target="_blank" style="display:inline-block;padding:16px 32px;font-family:${FONT};font-size:16px;font-weight:600;line-height:1.2;color:${T.btnText};text-decoration:none;border-radius:999px">오늘 PT 기록하기</a>
    </td>
  </tr></table>
</td></tr>
<tr><td style="padding:16px 32px 28px">
  <p style="margin:0 0 4px;font-size:13px;line-height:1.6;color:${T.text3}">버튼이 열리지 않으면 아래 주소를 복사해 주세요.</p>
  <p style="margin:0 0 8px;font-size:13px;line-height:1.6;word-break:break-all"><a href="${esc(c.link)}" style="color:${T.text}">${esc(c.link)}</a></p>
  <p style="margin:0;font-size:13px;line-height:1.6;color:${T.text3}">링크는 ${esc(c.until)}까지 유효합니다.</p>
</td></tr>
<tr><td style="padding:20px 32px 32px;border-top:1px solid ${T.line}">
  <p style="margin:0;font-size:12px;line-height:1.7;color:${T.text3}">이 메일은 Fitin에서 PT 세션이 끝난 회원에게 보내는 안내입니다. 알림 설정: <a href="${SETTINGS_LINK}" style="color:${T.text3}">${SETTINGS_LINK}</a></p>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

function text(c) {
  return [
    ...(c.heading ? [c.heading, ''] : []),
    ...c.lines,
    '',
    '오늘 PT 기록하기:',
    c.link,
    `링크는 ${c.until}까지 유효합니다.`,
    '',
    '—',
    `이 메일은 Fitin에서 PT 세션이 끝난 회원에게 보내는 안내입니다. 알림 설정: ${SETTINGS_LINK}`,
  ].join('\n');
}

// 받는 주소를 로그에 남길 때: ji***@gmail.com
function maskEmail(email) {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return null;
  return `${local.slice(0, 2)}***@${domain}`;
}

function buildEmail(kind, ctx, token) {
  const c = content(kind, ctx, reportLink(token));
  return { subject: c.subject, html: html(c), text: text(c), link: c.link };
}

module.exports = { buildEmail, maskEmail, reportLink, SETTINGS_LINK };
