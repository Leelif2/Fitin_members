// Vercel serverless function — "오늘 PT 리포트" 메일 보내기 (0050).
// DB(pg_cron 1분마다, 또는 참석완료 직후)가 x-cron-secret 헤더와 함께 부른다. 받은 내용은 쓰지 않고,
// 보낼 때가 된 작업만 DB에서 원자적으로 잡아(scheduled → sending) 보낸다 → 동시에 여러 번 불려도 한 통.
//   * 받는 주소는 보낼 때마다 회원 계정에서 다시 읽는다 (작업 표에 복사하지 않음)
//   * Resend 중복 방지 키 = {session_id}:{kind} → 서버가 중간에 멈춰 다시 보내도 메일은 한 통
//   * 실패: 1분 뒤 1번 다시(밤 22시~아침이면 다음 날 아침), 그래도 실패면 failed. 결과는 notification_logs에 (주소는 가려서)
//   * 채널별 함수(sendReportLink(session, channel)) — 지금은 email만. 나중에 kakao를 여기에 붙인다.
//
// Env (Vercel → Settings → Environment Variables):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY, PT_REPORT_CRON_SECRET
//   MEMBER_FROM (선택, 기본 "Fitin <noreply@fitinconnection.com>" — 식단 메일과 같은 발신 주소)
//   MEMBER_REPLY_TO (선택 — 넣으면 Reply-To로 붙음. 식단 메일처럼 비워 두면 발신 주소로 답장)
const crypto = require('crypto');
const { buildEmail, maskEmail } = require('../lib/pt-report-email.js');

function rpc(url, key) {
  return async (fn, args = {}) => {
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!r.ok) throw new Error(`rpc ${fn} ${r.status}`);
    return r.json();
  };
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ── 채널 ─────────────────────────────────────────────────────────────────
const CHANNELS = {
  async email(session, env) {
    if (!env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY 환경변수가 없어요' };
    const mail = session.mail;
    const body = {
      from: env.MEMBER_FROM || 'Fitin <noreply@fitinconnection.com>',
      to: [session.email],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      tags: [{ name: 'type', value: `pt_${session.kind}` }],
    };
    if (env.MEMBER_REPLY_TO) body.reply_to = env.MEMBER_REPLY_TO;
    let r;
    try {
      r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `${session.session_id}:${session.kind}`,
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      return { ok: false, error: `Resend 연결 실패: ${String(e.message || e).slice(0, 200)}` };
    }
    const raw = await r.text();
    if (!r.ok) return { ok: false, error: `Resend ${r.status}: ${raw.slice(0, 300)}` };
    let id = null;
    try { id = JSON.parse(raw).id || null; } catch { /* 응답 형식이 달라도 보낸 것으로 본다 */ }
    return { ok: true, providerId: id };
  },
  // kakao: 알림톡을 붙일 때 같은 모양 { ok, providerId, error }으로 돌려주면 된다
};

async function sendReportLink(session, channel, env) {
  const send = CHANNELS[channel];
  if (!send) return { ok: false, error: `unsupported channel ${channel}` };
  return send(session, env);
}

async function processJob(call, job, env) {
  const ctx = await call('pt_report_job_context', { p_job: job.id });
  if (ctx.skip) {
    return call('pt_report_finish_job', { p_job: job.id, p_ok: false, p_skip: ctx.skip });
  }
  const token = await call('pt_report_issue_token', { p_session: ctx.session_id, p_expires: ctx.link_expires_at });
  const mail = buildEmail(ctx.kind, ctx, token);
  const result = await sendReportLink({ ...ctx, mail }, ctx.channel || 'email', env);
  return call('pt_report_finish_job', {
    p_job: job.id,
    p_ok: Boolean(result.ok),
    p_provider_id: result.providerId || null,
    p_error: result.ok ? null : result.error,
    p_recipient: maskEmail(ctx.email),
    p_subject: mail.subject,
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method_not_allowed' });
    return;
  }
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.PT_REPORT_CRON_SECRET) {
    res.status(503).json({ error: 'not_configured' });
    return;
  }
  if (!sameSecret(req.headers['x-cron-secret'], env.PT_REPORT_CRON_SECRET)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const call = rpc(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const done = [];
  try {
    const jobs = await call('pt_report_claim_jobs', { p_limit: 20 });
    for (const job of jobs) {
      try {
        done.push(await processJob(call, job, env));
      } catch (e) {
        // DB 기록 자체가 실패: 작업은 sending으로 남고, 5분 뒤 cron이 다시 예약한다(중복 방지 키로 한 통 유지)
        done.push('error');
      }
    }
    res.status(200).json({ ok: true, processed: done.length, results: done });
  } catch (e) {
    res.status(500).json({ error: 'failed' });
  }
};

module.exports.sendReportLink = sendReportLink;
module.exports.CHANNELS = CHANNELS;
