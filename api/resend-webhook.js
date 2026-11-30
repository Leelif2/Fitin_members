// Vercel serverless function — Resend 웹훅: 메일 반송(email.bounced)·스팸 신고(email.complained) (0050).
// Resend(Svix) 서명을 확인한 요청만 처리한다. 해당 발송을 failed + "메일 반송"으로 바꾸고,
// 그 주소(해시만 저장)로는 PT 리포트 자동 발송을 멈춘다. 다른 이벤트는 그냥 200.
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_WEBHOOK_SECRET (Resend → Webhooks → Signing secret, whsec_...)
const crypto = require('crypto');

const TOLERANCE_S = 5 * 60;

async function readRaw(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks).toString('utf8');
}

// Svix 서명: base64(HMAC-SHA256(secret, `${id}.${timestamp}.${body}`)), 헤더에는 "v1,<sig> v1,<sig2>"
function verify(secret, headers, raw, nowS = Math.floor(Date.now() / 1000)) {
  const id = headers['svix-id'];
  const ts = headers['svix-timestamp'];
  const sigs = String(headers['svix-signature'] || '');
  if (!secret || !id || !ts || !sigs || !/^\d+$/.test(String(ts))) return false;
  if (Math.abs(nowS - Number(ts)) > TOLERANCE_S) return false;
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  return sigs.split(' ').some((part) => {
    const [ver, sig] = part.split(',');
    if (ver !== 'v1' || !sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  });
}

const emailHash = (email) => crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method_not_allowed' });
    return;
  }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, RESEND_WEBHOOK_SECRET } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !RESEND_WEBHOOK_SECRET) {
    res.status(503).json({ error: 'not_configured' });
    return;
  }
  let raw;
  try { raw = await readRaw(req); } catch { raw = ''; }
  if (!raw && req.body && typeof req.body === 'object') raw = JSON.stringify(req.body);
  if (!verify(RESEND_WEBHOOK_SECRET, req.headers, raw)) {
    res.status(401).json({ error: 'bad_signature' });
    return;
  }
  let event;
  try { event = JSON.parse(raw); } catch {
    res.status(400).json({ error: 'bad_request' });
    return;
  }
  const type = event && event.type;
  if (type !== 'email.bounced' && type !== 'email.complained') {
    res.status(200).json({ ok: true, ignored: type || null });
    return;
  }
  const data = event.data || {};
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/pt_report_mark_bounced`, {
      method: 'POST',
      headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_provider_id: typeof data.email_id === 'string' ? data.email_id : null,
        p_email_hash: to ? emailHash(to) : null,
        p_reason: type === 'email.bounced' ? 'bounced' : 'complained',
      }),
    });
    if (!r.ok) throw new Error(String(r.status));
    res.status(200).json({ ok: true });
  } catch {
    res.status(500).json({ error: 'failed' });   // Resend가 나중에 다시 보낸다
  }
};

module.exports.verify = verify;
module.exports.emailHash = emailHash;
