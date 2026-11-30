-- 0050 — PT 끝나면 "오늘 PT 리포트" 메일 + 회원 리포트 + 관리자 추적 (2026-11-30)
--   흐름: 관리자가 PT 예약의 참석을 "참석"으로 바꾸면(어느 화면에서든) 이 DB가
--         ① 리포트 칸(pt_session_reports)을 만들고 ② 발송 작업(notification_jobs)을 PT 끝나는 시각으로 예약한다.
--         pg_cron이 1분마다 확인해서, 보낼 때가 된 작업이 있을 때만 우리 서버(api/pt-report-dispatch)를 부른다.
--         서버는 작업을 원자적으로 잡고(scheduled → sending) 회원 계정 이메일을 그때 다시 읽어 Resend로 보낸다.
--   * 세션당 최대: 리포트 메일 1통 + 리마인드 1통 — notification_jobs (session_id, kind) 유니크
--   * 링크 토큰은 해시만 저장. 링크를 열기만 하면(GET) 아무것도 바뀌지 않는다. 저장은 제출에서만.
--   * 통증 정보(건강 정보)는 리포트 화면의 별도 동의가 있을 때만 받는다. 메일에는 리포트 내용을 넣지 않는다.
-- Supabase → SQL Editor → New query → 전체 붙여넣기 → Run. "Potential issue detected" 창이 뜨면 "Run and enable RLS".
-- 여러 번 실행해도 안전. 실행 후 맨 아래 안내대로 비밀값을 Vercel 환경변수 PT_REPORT_CRON_SECRET 에 넣는다.
begin;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_net with schema extensions;

-- =====================================================================
-- 1. 설정값 (관리자만 읽기 — 바꾸려면 이 값만 수정)
-- =====================================================================
insert into public.site_settings (key, value) values
  ('pt_report_dispatch_url', '"https://www.fitinconnection.com/api/pt-report-dispatch"'::jsonb),
  ('pt_report_default_minutes', '50'::jsonb),     -- 슬롯 종료 시각이 없을 때만 쓰는 세션 길이
  ('pt_report_reminder_hours', '3'::jsonb),       -- 첫 메일 후 미제출이면 리마인드까지
  ('pt_report_link_hours', '72'::jsonb),          -- 링크 유효기간
  ('pt_report_edit_hours', '24'::jsonb),          -- 제출 후 수정 가능 시간
  ('pt_report_max_late_hours', '24'::jsonb),      -- PT 끝나고 이 시간이 지난 뒤 참석 처리하면 자동 발송 안 함(옛 기록 정리)
  ('pt_report_morning_hour', '8'::jsonb)          -- 밤(22시~이 시각) 발송이 실패하면 다음 오전 이 시각에 다시
on conflict (key) do nothing;

create or replace function public.pt_setting_int(p_key text, p_default int)
returns int language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::int from public.site_settings where key = p_key), p_default)
$$;
revoke all on function public.pt_setting_int(text, int) from public, anon, authenticated;

-- 서버만 아는 비밀값 (아무 정책 없음 = 화면에서 못 읽음)
create table if not exists public.app_secrets (key text primary key, value text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;
insert into public.app_secrets (key, value)
values ('pt_report_cron_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

-- =====================================================================
-- 2. 테이블
-- =====================================================================
create table if not exists public.pt_session_reports (
  id bigint generated always as identity primary key,
  session_id bigint not null unique references public.bookings (id) on delete cascade,
  member_id uuid not null references auth.users (id) on delete cascade,
  trainer_id uuid references auth.users (id) on delete set null,   -- 참석 처리한 관리자(=트레이너). 트레이너 계정이 생기면 그대로 쓴다
  status text not null default 'scheduled'
    check (status in ('scheduled', 'sent', 'reminded', 'submitted', 'expired', 'failed', 'no_email', 'opted_out', 'canceled')),
  bounced boolean not null default false,
  last_error text,
  sent_at timestamptz,
  reminded_at timestamptz,
  submitted_at timestamptz,
  opened_at timestamptz,
  link_expires_at timestamptz,
  body_parts text[] not null default '{}'
    check (body_parts <@ array['chest', 'back', 'legs', 'shoulders', 'arms', 'core', 'full', 'cardio']),
  exercises jsonb not null default '[]' check (jsonb_typeof(exercises) = 'array' and jsonb_array_length(exercises) <= 20),
  cue text check (char_length(cue) <= 1000),
  learned text check (char_length(learned) <= 1000),
  hard text check (char_length(hard) <= 1000),
  rpe smallint check (rpe between 1 and 10),
  condition smallint check (condition between 1 and 5),
  pain text[] not null default '{}'
    check (pain <@ array['none', 'neck', 'shoulder', 'lower_back', 'knee', 'wrist', 'elbow', 'hip', 'other']),
  pain_note text check (char_length(pain_note) <= 1000),
  solo_planned smallint check (solo_planned between 0 and 7),
  focus text[] not null default '{}'
    check (focus <@ array['form', 'strength', 'hypertrophy', 'fat_loss', 'endurance', 'mobility', 'injury_prevention']),
  pledge text check (char_length(pledge) <= 200),
  satisfaction smallint check (satisfaction between 1 and 5),
  to_trainer text check (char_length(to_trainer) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists pt_session_reports_member_idx on public.pt_session_reports (member_id, created_at desc);

create table if not exists public.pt_report_tokens (
  token_hash text primary key,                      -- sha256(토큰) hex. 토큰 원문은 저장하지 않는다
  session_id bigint not null references public.pt_session_reports (session_id) on delete cascade,
  expires_at timestamptz not null,
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pt_report_tokens_session_idx on public.pt_report_tokens (session_id);

create table if not exists public.notification_jobs (
  id bigint generated always as identity primary key,
  session_id bigint not null references public.pt_session_reports (session_id) on delete cascade,   -- 회원 탈퇴 시 함께 삭제
  kind text not null check (kind in ('report', 'reminder')),
  channel text not null default 'email' check (channel in ('email')),   -- 나중에 'kakao' 추가
  send_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'failed', 'canceled')),
  attempts smallint not null default 0,
  retried boolean not null default false,
  locked_at timestamptz,
  provider_id text,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (session_id, kind)
);
create index if not exists notification_jobs_due_idx on public.notification_jobs (send_at) where status = 'scheduled';
create index if not exists notification_jobs_provider_idx on public.notification_jobs (provider_id);

-- 반송·스팸 신고된 주소 (해시만) → 이후 자동 발송 중단
create table if not exists public.email_suppressions (
  email_hash text primary key,
  reason text not null,
  created_at timestamptz not null default now()
);

-- 회원별 리포트 설정: 메일 끄기, 건강 정보(통증) 동의 시각
create table if not exists public.pt_report_member_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email_opt_out boolean not null default false,
  health_consent_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.pt_session_reports enable row level security;
alter table public.pt_report_tokens enable row level security;
alter table public.notification_jobs enable row level security;
alter table public.email_suppressions enable row level security;
alter table public.pt_report_member_settings enable row level security;
revoke all on public.pt_report_tokens, public.email_suppressions from anon, authenticated;
revoke insert, update, delete on public.pt_session_reports, public.notification_jobs, public.pt_report_member_settings from anon, authenticated;

-- 읽기: 본인 / 담당 트레이너 / 관리자. 쓰기는 아래 함수로만.
drop policy if exists "pt_reports_read" on public.pt_session_reports;
create policy "pt_reports_read" on public.pt_session_reports
  for select using (member_id = auth.uid() or trainer_id = auth.uid() or public.is_admin());
drop policy if exists "notification_jobs_admin_read" on public.notification_jobs;
create policy "notification_jobs_admin_read" on public.notification_jobs
  for select using (public.is_admin());
drop policy if exists "pt_report_settings_read_own" on public.pt_report_member_settings;
create policy "pt_report_settings_read_own" on public.pt_report_member_settings
  for select using (user_id = auth.uid() or public.is_admin());

-- =====================================================================
-- 3. 공통 도우미
-- =====================================================================
-- 세션 종료 시각 = 슬롯 종료 (없으면 시작 + 기본 길이)
create or replace function public.pt_session_end(p_session bigint)
returns timestamptz language sql stable security definer set search_path = public as $$
  select coalesce(s.ends_at, s.starts_at + make_interval(mins => public.pt_setting_int('pt_report_default_minutes', 50)))
  from public.bookings b join public.pt_slots s on s.id = b.slot_id where b.id = p_session
$$;
revoke all on function public.pt_session_end(bigint) from public, anon, authenticated;

create or replace function public.pt_email_hash(p_email text)
returns text language sql immutable set search_path = public, extensions as $$
  select encode(extensions.digest(lower(trim(p_email)), 'sha256'), 'hex')
$$;

-- 밤(22시~아침 설정 시각, 한국 시간)이면 다음 아침 그 시각, 아니면 1분 뒤
create or replace function public.pt_retry_at(p_now timestamptz)
returns timestamptz language plpgsql stable set search_path = public as $$
declare
  v_local timestamp := p_now at time zone 'Asia/Seoul';
  v_hour int := extract(hour from v_local);
  v_morning int := public.pt_setting_int('pt_report_morning_hour', 8);
begin
  if v_hour >= 22 then
    return (date_trunc('day', v_local) + interval '1 day' + make_interval(hours => v_morning)) at time zone 'Asia/Seoul';
  elsif v_hour < v_morning then
    return (date_trunc('day', v_local) + make_interval(hours => v_morning)) at time zone 'Asia/Seoul';
  end if;
  return p_now + interval '1 minute';
end;
$$;
revoke all on function public.pt_retry_at(timestamptz) from public, anon, authenticated;

-- 우리 서버에 "보낼 게 있어요" 알리기 (실패해도 무시 — 1분 뒤 cron이 다시 확인)
create or replace function public.ping_pt_report_dispatch()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  v_url text := (select value #>> '{}' from public.site_settings where key = 'pt_report_dispatch_url');
  v_secret text := (select value from public.app_secrets where key = 'pt_report_cron_secret');
begin
  if v_url is null or v_secret is null then return; end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret)
  );
exception when others then
  null;
end;
$$;
revoke all on function public.ping_pt_report_dispatch() from public, anon, authenticated;

-- 몇 번째 PT인지 (참석한 PT를 시작 시각 순으로 센다)
create or replace function public.pt_session_number(p_session bigint)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int
  from public.bookings b2 join public.pt_slots s2 on s2.id = b2.slot_id
  where b2.user_id = (select user_id from public.bookings where id = p_session)
    and b2.cancelled_at is null and b2.attendance_status = 'attended'
    and s2.starts_at <= (select s.starts_at from public.bookings b join public.pt_slots s on s.id = b.slot_id where b.id = p_session)
$$;
revoke all on function public.pt_session_number(bigint) from public, anon, authenticated;

-- 발송 작업 예약 (이미 있으면: 취소된 것만 되살림 → 보낸 뒤에는 절대 다시 만들지 않는다)
create or replace function public.pt_schedule_report(p_session bigint, p_send_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.notification_jobs (session_id, kind, send_at)
  values (p_session, 'report', p_send_at)
  on conflict (session_id, kind) do update
    set status = 'scheduled', send_at = excluded.send_at, attempts = 0, retried = false, last_error = null, updated_at = now()
    where public.notification_jobs.status = 'canceled';
  if p_send_at <= now() then perform public.ping_pt_report_dispatch(); end if;
end;
$$;
revoke all on function public.pt_schedule_report(bigint, timestamptz) from public, anon, authenticated;

-- =====================================================================
-- 4. 참석완료 → 발송 예약 / 참석 취소·예약 취소 → 예약된 발송 취소
-- =====================================================================
create or replace function public.pt_report_on_attendance()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_was boolean := old.attendance_status = 'attended' and old.cancelled_at is null;
  v_now boolean := new.attendance_status = 'attended' and new.cancelled_at is null;
  v_end timestamptz;
begin
  if v_now and not v_was then
    v_end := public.pt_session_end(new.id);
    if v_end is null or v_end < now() - make_interval(hours => public.pt_setting_int('pt_report_max_late_hours', 24)) then
      return null;   -- 오래전 PT를 뒤늦게 참석 처리한 경우: 자동 발송 안 함 (관리자 화면에서 "지금 보내기"는 가능)
    end if;
    insert into public.pt_session_reports (session_id, member_id, trainer_id)
    values (new.id, new.user_id, auth.uid())
    on conflict (session_id) do update set status = 'scheduled', updated_at = now()
      where public.pt_session_reports.status = 'canceled';
    perform public.pt_schedule_report(new.id, greatest(v_end, now()));
  elsif v_was and not v_now then
    update public.notification_jobs set status = 'canceled', updated_at = now()
    where session_id = new.id and status = 'scheduled';
    update public.pt_session_reports set status = 'canceled', updated_at = now()
    where session_id = new.id and status in ('scheduled', 'no_email', 'opted_out') and submitted_at is null;
  end if;
  return null;
end;
$$;
drop trigger if exists pt_report_on_attendance on public.bookings;
create trigger pt_report_on_attendance
  after update of attendance_status, cancelled_at on public.bookings
  for each row execute function public.pt_report_on_attendance();

-- =====================================================================
-- 5. 발송 서버(service_role)용 함수
-- =====================================================================
-- 1분마다: 만료 처리, 멈춘 작업 되살리기, 보낼 게 있으면 서버 호출
create or replace function public.pt_report_cron_tick()
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.pt_session_reports set status = 'expired', updated_at = now()
  where status in ('sent', 'reminded') and link_expires_at < now();
  -- 서버가 보내다 멈춘 작업(5분 넘게 sending)은 다시 예약. Resend 중복 방지 키가 같아서 두 번 나가지 않는다
  update public.notification_jobs set status = 'scheduled', updated_at = now()
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  if exists (select 1 from public.notification_jobs where status = 'scheduled' and send_at <= now()) then
    perform public.ping_pt_report_dispatch();
  end if;
end;
$$;
revoke all on function public.pt_report_cron_tick() from public, anon, authenticated;

-- 보낼 작업 잡기: scheduled → sending 으로 바꾼 것만 돌려준다 (동시에 두 번 불려도 한 번만 잡힘)
create or replace function public.pt_report_claim_jobs(p_limit int default 20)
returns setof public.notification_jobs language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.notification_jobs j
     set status = 'sending', locked_at = now(), attempts = j.attempts + 1, updated_at = now()
   where j.id in (
     select id from public.notification_jobs
      where status = 'scheduled' and send_at <= now()
      order by send_at
      for update skip locked
      limit least(greatest(coalesce(p_limit, 20), 1), 50))
     and j.status = 'scheduled'
  returning j.*;
end;
$$;
revoke all on function public.pt_report_claim_jobs(int) from public, anon, authenticated;
grant execute on function public.pt_report_claim_jobs(int) to service_role;

-- 메일에 필요한 내용 + 보내면 안 되는 이유(skip). 이메일은 매번 계정에서 다시 읽는다
create or replace function public.pt_report_job_context(p_job bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j public.notification_jobs;
  b public.bookings;
  r public.pt_session_reports;
  v_slot public.pt_slots;
  v_email text;
  v_confirmed timestamptz;
  v_name text;
  v_trainer text;
  v_skip text;
  v_expires timestamptz;
begin
  select * into j from public.notification_jobs where id = p_job;
  if not found then return jsonb_build_object('skip', 'canceled'); end if;
  select * into b from public.bookings where id = j.session_id;
  select * into r from public.pt_session_reports where session_id = j.session_id;
  select * into v_slot from public.pt_slots where id = b.slot_id;
  select u.email, u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = b.user_id;
  select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '') into v_name from public.profiles p where p.id = b.user_id;
  select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '') into v_trainer from public.profiles p where p.id = r.trainer_id;

  if b.id is null or r.id is null or b.cancelled_at is not null or b.attendance_status <> 'attended' then
    v_skip := 'canceled';
  elsif r.submitted_at is not null then
    v_skip := 'submitted';
  elsif j.kind = 'reminder' and r.link_expires_at is not null and r.link_expires_at <= now() then
    v_skip := 'expired';
  elsif v_email is null or v_confirmed is null then
    v_skip := 'no_email';
  elsif exists (select 1 from public.pt_report_member_settings s where s.user_id = b.user_id and s.email_opt_out) then
    v_skip := 'opted_out';
  elsif exists (select 1 from public.email_suppressions e where e.email_hash = public.pt_email_hash(v_email)) then
    v_skip := 'bounced';
  end if;

  v_expires := coalesce(r.link_expires_at, now() + make_interval(hours => public.pt_setting_int('pt_report_link_hours', 72)));
  return jsonb_build_object(
    'job_id', j.id, 'kind', j.kind, 'channel', j.channel, 'attempts', j.attempts, 'session_id', j.session_id,
    'skip', v_skip,
    'email', case when v_skip is null then v_email end,
    'member_name', coalesce(v_name, '회원'),
    'trainer_name', coalesce(v_trainer, 'Fitin'),
    'starts_at', v_slot.starts_at,
    'ends_at', public.pt_session_end(j.session_id),
    'session_no', public.pt_session_number(j.session_id),
    'link_expires_at', v_expires
  );
end;
$$;
revoke all on function public.pt_report_job_context(bigint) from public, anon, authenticated;
grant execute on function public.pt_report_job_context(bigint) to service_role;

-- 링크 토큰 발급: 원문은 돌려주기만 하고 해시만 저장
create or replace function public.pt_report_issue_token(p_session bigint, p_expires timestamptz)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare
  v_raw text := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
begin
  insert into public.pt_report_tokens (token_hash, session_id, expires_at)
  values (encode(extensions.digest(v_raw, 'sha256'), 'hex'), p_session, p_expires);
  update public.pt_session_reports
     set link_expires_at = greatest(coalesce(link_expires_at, p_expires), p_expires), updated_at = now()
   where session_id = p_session;
  return v_raw;
end;
$$;
revoke all on function public.pt_report_issue_token(bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.pt_report_issue_token(bigint, timestamptz) to service_role;

-- 발송 결과 기록. p_skip: canceled | submitted | expired | no_email | opted_out | bounced
create or replace function public.pt_report_finish_job(
  p_job bigint, p_ok boolean, p_provider_id text default null, p_error text default null,
  p_skip text default null, p_recipient text default null, p_subject text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  j public.notification_jobs;
  v_result text;
  v_event text;
begin
  select * into j from public.notification_jobs where id = p_job for update;
  if not found then return 'missing'; end if;
  v_event := case j.kind when 'report' then 'pt_report' else 'pt_report_reminder' end;

  if p_skip is not null then
    update public.notification_jobs set status = 'canceled', last_error = p_skip, locked_at = null, updated_at = now() where id = p_job;
    if j.kind = 'report' and p_skip in ('no_email', 'opted_out') then
      update public.pt_session_reports set status = p_skip, updated_at = now() where session_id = j.session_id and submitted_at is null;
    elsif p_skip = 'bounced' then
      update public.pt_session_reports set status = case when j.kind = 'report' then 'failed' else status end,
             bounced = true, last_error = '반송된 주소', updated_at = now()
       where session_id = j.session_id and submitted_at is null;
    end if;
    v_result := 'skipped';
  elsif p_ok then
    update public.notification_jobs set status = 'sent', provider_id = p_provider_id, sent_at = now(), locked_at = null,
           last_error = null, updated_at = now() where id = p_job;
    if j.kind = 'report' then
      update public.pt_session_reports set status = 'sent', sent_at = now(), last_error = null, updated_at = now()
       where session_id = j.session_id and submitted_at is null;
      insert into public.notification_jobs (session_id, kind, send_at)
      values (j.session_id, 'reminder', now() + make_interval(hours => public.pt_setting_int('pt_report_reminder_hours', 3)))
      on conflict (session_id, kind) do nothing;
    else
      update public.pt_session_reports set status = 'reminded', reminded_at = now(), updated_at = now()
       where session_id = j.session_id and submitted_at is null;
    end if;
    v_result := 'sent';
  elsif j.attempts < 2 then
    update public.notification_jobs set status = 'scheduled', send_at = public.pt_retry_at(now()), retried = true,
           locked_at = null, last_error = left(p_error, 500), updated_at = now() where id = p_job;
    v_result := 'retry';
  else
    update public.notification_jobs set status = 'failed', locked_at = null, last_error = left(p_error, 500), updated_at = now() where id = p_job;
    update public.pt_session_reports set status = case when j.kind = 'report' then 'failed' else status end,
           last_error = left(p_error, 500), updated_at = now()
     where session_id = j.session_id and submitted_at is null;
    v_result := 'failed';
  end if;

  -- 관리자 화면 알림 기록(기존 notification_logs). 주소는 서버가 가린 값(ji***@gmail.com)만
  insert into public.notification_logs (event_kind, ref_id, channel, recipient, status, error, subject, sent_at)
  values (v_event, j.session_id::text, 'email_member', p_recipient,
          case v_result when 'sent' then 'sent' when 'skipped' then 'skipped' when 'failed' then 'failed' else 'pending' end,
          coalesce(left(p_error, 500), p_skip), p_subject, case when v_result = 'sent' then now() end)
  on conflict (event_kind, ref_id, channel) do update
    set status = excluded.status, error = excluded.error, recipient = coalesce(excluded.recipient, public.notification_logs.recipient),
        subject = coalesce(excluded.subject, public.notification_logs.subject), sent_at = excluded.sent_at;
  return v_result;
end;
$$;
revoke all on function public.pt_report_finish_job(bigint, boolean, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.pt_report_finish_job(bigint, boolean, text, text, text, text, text) to service_role;

-- 반송·스팸 신고 (Resend 웹훅)
create or replace function public.pt_report_mark_bounced(p_provider_id text, p_email_hash text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  j public.notification_jobs;
begin
  if p_email_hash is not null and p_email_hash ~ '^[0-9a-f]{64}$' then
    insert into public.email_suppressions (email_hash, reason) values (p_email_hash, left(coalesce(p_reason, 'bounce'), 40))
    on conflict (email_hash) do nothing;
  end if;
  select * into j from public.notification_jobs where provider_id = p_provider_id;
  if not found then return; end if;
  update public.notification_jobs set status = 'failed', last_error = left(coalesce(p_reason, 'bounce'), 40), updated_at = now() where id = j.id;
  update public.pt_session_reports
     set status = case when j.kind = 'report' and submitted_at is null then 'failed' else status end,
         bounced = true, last_error = '메일 반송', updated_at = now()
   where session_id = j.session_id;
  update public.notification_jobs set status = 'canceled', last_error = 'bounced', updated_at = now()
   where session_id = j.session_id and status = 'scheduled';
  update public.notification_logs set status = 'failed', error = '메일 반송 (' || left(coalesce(p_reason, 'bounce'), 40) || ')'
   where ref_id = j.session_id::text and event_kind = case j.kind when 'report' then 'pt_report' else 'pt_report_reminder' end;
end;
$$;
revoke all on function public.pt_report_mark_bounced(text, text, text) from public, anon, authenticated;
grant execute on function public.pt_report_mark_bounced(text, text, text) to service_role;

-- =====================================================================
-- 6. 회원 리포트 (링크 토큰 또는 로그인)
-- =====================================================================
-- 토큰 → 세션 (없거나 이상하면 null)
create or replace function public.pt_report_token_session(p_token text, out session_id bigint, out expires_at timestamptz)
language sql stable security definer set search_path = public, extensions as $$
  select t.session_id, t.expires_at from public.pt_report_tokens t
  where p_token ~ '^[A-Za-z0-9_-]{43,128}$' and t.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
$$;
revoke all on function public.pt_report_token_session(text) from public, anon, authenticated;

-- 화면에 보여줄 상태: open(작성) / edit(제출 후 수정) / locked(잠김) / expired(만료)
create or replace function public.pt_report_state(r public.pt_session_reports, p_token_expires timestamptz)
returns text language sql stable set search_path = public as $$
  select case
    when r.submitted_at is not null and now() < r.submitted_at + make_interval(hours => public.pt_setting_int('pt_report_edit_hours', 24)) then 'edit'
    when r.submitted_at is not null then 'locked'
    when coalesce(p_token_expires, r.link_expires_at,
                  public.pt_session_end(r.session_id) + make_interval(hours => public.pt_setting_int('pt_report_link_hours', 72))) <= now() then 'expired'
    else 'open'
  end
$$;
revoke all on function public.pt_report_state(public.pt_session_reports, timestamptz) from public, anon, authenticated;

create or replace function public.pt_report_payload(r public.pt_session_reports, p_state text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_slot public.pt_slots;
  v_name text;
  v_trainer text;
  v_consent boolean;
begin
  if p_state = 'expired' then return jsonb_build_object('state', 'expired'); end if;
  select s.* into v_slot from public.bookings b join public.pt_slots s on s.id = b.slot_id where b.id = r.session_id;
  select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '') into v_name from public.profiles p where p.id = r.member_id;
  select nullif(trim(concat_ws(' ', p.first_name, p.last_name)), '') into v_trainer from public.profiles p where p.id = r.trainer_id;
  select health_consent_at is not null into v_consent from public.pt_report_member_settings where user_id = r.member_id;
  return jsonb_build_object(
    'state', p_state,
    'session', jsonb_build_object('id', r.session_id, 'member_name', coalesce(v_name, ''), 'trainer_name', coalesce(v_trainer, 'Fitin'),
      'starts_at', v_slot.starts_at, 'ends_at', public.pt_session_end(r.session_id), 'session_no', public.pt_session_number(r.session_id)),
    'health_consent', coalesce(v_consent, false),
    'submitted_at', r.submitted_at,
    'edit_until', case when r.submitted_at is not null then r.submitted_at + make_interval(hours => public.pt_setting_int('pt_report_edit_hours', 24)) end,
    'report', case when r.submitted_at is null then null else jsonb_build_object(
      'body_parts', r.body_parts, 'exercises', r.exercises, 'cue', r.cue, 'learned', r.learned, 'hard', r.hard,
      'rpe', r.rpe, 'condition', r.condition, 'pain', r.pain, 'pain_note', r.pain_note, 'solo_planned', r.solo_planned,
      'focus', r.focus, 'pledge', r.pledge, 'satisfaction', r.satisfaction, 'to_trainer', r.to_trainer) end
  );
end;
$$;
revoke all on function public.pt_report_payload(public.pt_session_reports, text) from public, anon, authenticated;

-- 링크로 열기 (읽기만 — 토큰도 상태도 바뀌지 않는다)
create or replace function public.pt_report_get(p_token text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  t record;
  r public.pt_session_reports;
begin
  select * into t from public.pt_report_token_session(p_token);
  if t.session_id is null then raise exception 'invalid_token'; end if;
  select * into r from public.pt_session_reports where session_id = t.session_id;
  if r.id is null then raise exception 'invalid_token'; end if;
  return public.pt_report_payload(r, public.pt_report_state(r, t.expires_at));
end;
$$;
revoke all on function public.pt_report_get(text) from public;
grant execute on function public.pt_report_get(text) to anon, authenticated;

-- 로그인한 회원: 내 세션 리포트
create or replace function public.pt_report_my(p_session bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  r public.pt_session_reports;
begin
  select * into r from public.pt_session_reports where session_id = p_session and member_id = auth.uid();
  if r.id is null then raise exception 'not_found'; end if;
  return public.pt_report_payload(r, public.pt_report_state(r, null));
end;
$$;
revoke all on function public.pt_report_my(bigint) from public, anon;
grant execute on function public.pt_report_my(bigint) to authenticated;

-- 링크 열람 기록 (화면이 그려진 뒤 따로 부른다. 처음 한 번만 기록)
create or replace function public.pt_report_mark_opened(p_token text)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
begin
  select * into t from public.pt_report_token_session(p_token);
  if t.session_id is null then return; end if;
  update public.pt_session_reports set opened_at = now() where session_id = t.session_id and opened_at is null;
end;
$$;
revoke all on function public.pt_report_mark_opened(text) from public;
grant execute on function public.pt_report_mark_opened(text) to anon, authenticated;

-- 값 검사 도우미
create or replace function public.pt_json_int(p jsonb, p_key text, p_min int, p_max int)
returns int language plpgsql immutable as $$
declare
  v jsonb := p -> p_key;
begin
  if v is null or jsonb_typeof(v) = 'null' then return null; end if;
  if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then raise exception 'invalid_value:%', p_key; end if;
  if (v #>> '{}')::numeric < p_min or (v #>> '{}')::numeric > p_max then raise exception 'invalid_value:%', p_key; end if;
  return (v #>> '{}')::int;
end;
$$;
create or replace function public.pt_json_text(p jsonb, p_key text, p_max int)
returns text language plpgsql immutable as $$
declare
  v jsonb := p -> p_key;
  s text;
begin
  if v is null or jsonb_typeof(v) = 'null' then return null; end if;
  if jsonb_typeof(v) <> 'string' then raise exception 'invalid_value:%', p_key; end if;
  s := nullif(trim(v #>> '{}'), '');
  if char_length(s) > p_max then raise exception 'too_long:%', p_key; end if;
  return s;
end;
$$;
create or replace function public.pt_json_choices(p jsonb, p_key text, p_allowed text[])
returns text[] language plpgsql immutable as $$
declare
  v jsonb := p -> p_key;
  a text[];
begin
  if v is null or jsonb_typeof(v) = 'null' then return '{}'; end if;
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 20 then raise exception 'invalid_value:%', p_key; end if;
  if exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string') then raise exception 'invalid_value:%', p_key; end if;
  select coalesce(array_agg(distinct x), '{}') into a from jsonb_array_elements_text(v) x;
  if not a <@ p_allowed then raise exception 'invalid_value:%', p_key; end if;
  return a;
end;
$$;

-- 제출 (토큰 또는 로그인). 오류는 코드로: body_parts_required, cue_required, invalid_value:칸, too_long:칸,
-- consent_required, invalid_token, not_found, expired, locked
create or replace function public.pt_report_submit(p_token text, p_session bigint, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t record;
  v_tok_exp timestamptz;
  r public.pt_session_reports;
  v_state text;
  v_parts text[];
  v_pain text[];
  v_focus text[];
  v_ex jsonb := '[]'::jsonb;
  e jsonb;
  v_name text;
  v_consent boolean;
begin
  if p_token is not null then
    select * into t from public.pt_report_token_session(p_token);
    if t.session_id is null then raise exception 'invalid_token'; end if;
    v_tok_exp := t.expires_at;
    select * into r from public.pt_session_reports where session_id = t.session_id for update;   -- 세션은 토큰이 정한다(보낸 id는 무시)
  else
    if auth.uid() is null then raise exception 'invalid_token'; end if;
    select * into r from public.pt_session_reports where session_id = p_session and member_id = auth.uid() for update;
  end if;
  if r.id is null then raise exception 'not_found'; end if;
  v_state := public.pt_report_state(r, v_tok_exp);
  if v_state = 'expired' then raise exception 'expired'; end if;
  if v_state = 'locked' then raise exception 'locked'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'invalid_value:data'; end if;

  v_parts := public.pt_json_choices(p_data, 'body_parts', array['chest', 'back', 'legs', 'shoulders', 'arms', 'core', 'full', 'cardio']);
  if cardinality(v_parts) = 0 then raise exception 'body_parts_required'; end if;
  if public.pt_json_text(p_data, 'cue', 1000) is null then raise exception 'cue_required'; end if;

  -- 종목: 최대 20행, 빈 행은 버림
  if p_data ? 'exercises' and jsonb_typeof(p_data -> 'exercises') <> 'null' then
    if jsonb_typeof(p_data -> 'exercises') <> 'array' or jsonb_array_length(p_data -> 'exercises') > 20 then raise exception 'invalid_value:exercises'; end if;
    for e in select * from jsonb_array_elements(p_data -> 'exercises') loop
      if jsonb_typeof(e) <> 'object' then raise exception 'invalid_value:exercises'; end if;
      v_name := public.pt_json_text(e, 'name', 60);
      if v_name is null and coalesce(e ->> 'kg', e ->> 'sets', e ->> 'reps') is null then continue; end if;
      if v_name is null then raise exception 'invalid_value:exercises'; end if;
      if e -> 'kg' is not null and jsonb_typeof(e -> 'kg') <> 'null'
         and (jsonb_typeof(e -> 'kg') <> 'number' or (e ->> 'kg')::numeric < 0 or (e ->> 'kg')::numeric > 500) then
        raise exception 'invalid_value:exercises';
      end if;
      v_ex := v_ex || jsonb_build_array(jsonb_build_object(
        'name', v_name,
        'kg', case when jsonb_typeof(e -> 'kg') = 'number' then round((e ->> 'kg')::numeric, 1) end,
        'sets', public.pt_json_int(e, 'sets', 1, 20),
        'reps', public.pt_json_int(e, 'reps', 1, 100)));
    end loop;
  end if;

  -- 통증(건강 정보): 동의한 회원만
  v_pain := public.pt_json_choices(p_data, 'pain', array['none', 'neck', 'shoulder', 'lower_back', 'knee', 'wrist', 'elbow', 'hip', 'other']);
  if 'none' = any(v_pain) and cardinality(v_pain) > 1 then raise exception 'invalid_value:pain'; end if;
  select health_consent_at is not null into v_consent from public.pt_report_member_settings where user_id = r.member_id;
  if (cardinality(array_remove(v_pain, 'none')) > 0 or public.pt_json_text(p_data, 'pain_note', 1000) is not null) then
    if coalesce(p_data -> 'health_consent', 'false'::jsonb) = 'true'::jsonb and not coalesce(v_consent, false) then
      insert into public.pt_report_member_settings (user_id, health_consent_at) values (r.member_id, now())
      on conflict (user_id) do update set health_consent_at = now(), updated_at = now();
      v_consent := true;
    end if;
    if not coalesce(v_consent, false) then raise exception 'consent_required'; end if;
  end if;
  if not coalesce(v_consent, false) then v_pain := '{}'; end if;   -- 동의 전에는 "없음"도 저장하지 않는다
  v_focus := public.pt_json_choices(p_data, 'focus', array['form', 'strength', 'hypertrophy', 'fat_loss', 'endurance', 'mobility', 'injury_prevention']);

  update public.pt_session_reports set
    body_parts = v_parts,
    exercises = v_ex,
    cue = public.pt_json_text(p_data, 'cue', 1000),
    learned = public.pt_json_text(p_data, 'learned', 1000),
    hard = public.pt_json_text(p_data, 'hard', 1000),
    rpe = public.pt_json_int(p_data, 'rpe', 1, 10),
    condition = public.pt_json_int(p_data, 'condition', 1, 5),
    pain = v_pain,
    pain_note = case when cardinality(array_remove(v_pain, 'none')) > 0 then public.pt_json_text(p_data, 'pain_note', 1000) end,
    solo_planned = public.pt_json_int(p_data, 'solo_planned', 0, 7),
    focus = v_focus,
    pledge = public.pt_json_text(p_data, 'pledge', 200),
    satisfaction = public.pt_json_int(p_data, 'satisfaction', 1, 5),
    to_trainer = public.pt_json_text(p_data, 'to_trainer', 1000),
    status = 'submitted',
    submitted_at = coalesce(submitted_at, now()),
    updated_at = now()
  where id = r.id
  returning * into r;

  if p_token is not null then
    update public.pt_report_tokens set submitted_at = coalesce(submitted_at, now())
    where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  end if;
  update public.notification_jobs set status = 'canceled', last_error = 'submitted', updated_at = now()
  where session_id = r.session_id and status = 'scheduled';

  return jsonb_build_object('ok', true, 'session_no', public.pt_session_number(r.session_id), 'rpe', r.rpe,
    'satisfaction', r.satisfaction, 'solo_planned', r.solo_planned, 'submitted_at', r.submitted_at);
end;
$$;
revoke all on function public.pt_report_submit(text, bigint, jsonb) from public;
grant execute on function public.pt_report_submit(text, bigint, jsonb) to anon, authenticated;

-- 내 기록: 리포트 목록(최근 PT 먼저) — 작성 가능한 것 + 제출한 것
create or replace function public.pt_report_my_list()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'starts_at' desc), '[]'::jsonb) from (
    select public.pt_report_payload(r, public.pt_report_state(r, null)) || jsonb_build_object('starts_at', s.starts_at, 'session_id', r.session_id) x
    from public.pt_session_reports r
    join public.bookings b on b.id = r.session_id
    join public.pt_slots s on s.id = b.slot_id
    where r.member_id = auth.uid() and r.status <> 'canceled'
  ) q
$$;
revoke all on function public.pt_report_my_list() from public, anon;
grant execute on function public.pt_report_my_list() to authenticated;

-- 알림 설정: 메일 끄기 / 건강 정보 동의 철회(그동안 적은 통증 기록도 지움)
create or replace function public.pt_report_set_prefs(p_email_opt_out boolean, p_withdraw_health boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'login_required'; end if;
  insert into public.pt_report_member_settings (user_id, email_opt_out) values (auth.uid(), coalesce(p_email_opt_out, false))
  on conflict (user_id) do update set email_opt_out = coalesce(p_email_opt_out, public.pt_report_member_settings.email_opt_out), updated_at = now();
  if p_withdraw_health then
    update public.pt_report_member_settings set health_consent_at = null, updated_at = now() where user_id = auth.uid();
    update public.pt_session_reports set pain = '{}', pain_note = null, updated_at = now() where member_id = auth.uid();
  end if;
  return (select jsonb_build_object('email_opt_out', email_opt_out, 'health_consent', health_consent_at is not null)
          from public.pt_report_member_settings where user_id = auth.uid());
end;
$$;
revoke all on function public.pt_report_set_prefs(boolean, boolean) from public, anon;
grant execute on function public.pt_report_set_prefs(boolean, boolean) to authenticated;

-- =====================================================================
-- 7. 관리자(트레이너) 화면
-- =====================================================================
-- 확인 필요 신호 (회원별 가장 최근 리포트 기준). 나중에 "이탈 위험" 계산에 그대로 넣을 수 있게 따로 둔다
create or replace function public.pt_report_member_signals()
returns table (member_id uuid, reasons text[], latest_session bigint)
language sql stable security definer set search_path = public as $$
  with ranked as (
    select r.*, s.starts_at, row_number() over (partition by r.member_id order by s.starts_at desc) rn
    from public.pt_session_reports r
    join public.bookings b on b.id = r.session_id
    join public.pt_slots s on s.id = b.slot_id
    where r.status in ('sent', 'reminded', 'submitted', 'expired')
  )
  select l.member_id,
         array_remove(array[
           case when l.submitted_at is not null and l.satisfaction <= 2 then 'low_satisfaction' end,
           case when l.submitted_at is not null and cardinality(array_remove(l.pain, 'none')) > 0 then 'pain' end,
           case when l.submitted_at is not null and l.solo_planned = 0 then 'no_solo_plan' end,
           case when l.status = 'expired' and p.status = 'expired' then 'missed_twice' end
         ], null),
         l.session_id
  from ranked l left join ranked p on p.member_id = l.member_id and p.rn = 2
  where l.rn = 1
$$;
revoke all on function public.pt_report_member_signals() from public, anon, authenticated;

create or replace function public.pt_admin_guard()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'admin_only'; end if;
end;
$$;
revoke all on function public.pt_admin_guard() from public, anon;
grant execute on function public.pt_admin_guard() to authenticated;

-- 날짜(한국)별 PT 목록 + 참석·리포트·발송 상태
create or replace function public.admin_pt_report_day(p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.pt_admin_guard();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'session_id', b.id, 'member_id', b.user_id,
      'member_name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), '-'),
      'starts_at', s.starts_at, 'ends_at', public.pt_session_end(b.id),
      'attendance', b.attendance_status,
      'report_status', r.status, 'bounced', coalesce(r.bounced, false), 'submitted_at', r.submitted_at,
      'report_job', (select jsonb_build_object('status', j.status, 'send_at', j.send_at, 'sent_at', j.sent_at, 'error', j.last_error)
                     from public.notification_jobs j where j.session_id = b.id and j.kind = 'report'),
      'reminder_job', (select jsonb_build_object('status', j.status, 'send_at', j.send_at, 'sent_at', j.sent_at)
                       from public.notification_jobs j where j.session_id = b.id and j.kind = 'reminder')
    ) order by s.starts_at)
    from public.bookings b
    join public.pt_slots s on s.id = b.slot_id
    left join public.profiles p on p.id = b.user_id
    left join public.pt_session_reports r on r.session_id = b.id
    where b.cancelled_at is null and (s.starts_at at time zone 'Asia/Seoul')::date = p_date), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_pt_report_day(date) from public, anon;
grant execute on function public.admin_pt_report_day(date) to authenticated;

-- 지금 보내기: 리포트 메일을 아직 안 보냈을 때만
create or replace function public.admin_pt_report_send_now(p_session bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
  v_job public.notification_jobs;
begin
  perform public.pt_admin_guard();
  select * into b from public.bookings where id = p_session;
  if b.id is null or b.cancelled_at is not null or b.attendance_status <> 'attended' then raise exception 'not_attended'; end if;
  insert into public.pt_session_reports (session_id, member_id, trainer_id) values (b.id, b.user_id, auth.uid())
  on conflict (session_id) do update set status = 'scheduled', updated_at = now() where public.pt_session_reports.status = 'canceled';
  if exists (select 1 from public.pt_session_reports where session_id = p_session and submitted_at is not null) then raise exception 'already_submitted'; end if;
  select * into v_job from public.notification_jobs where session_id = p_session and kind = 'report' for update;
  if v_job.id is not null and v_job.status in ('sent', 'sending') then raise exception 'already_sent'; end if;
  insert into public.notification_jobs (session_id, kind, send_at) values (p_session, 'report', now())
  on conflict (session_id, kind) do update
    set status = 'scheduled', send_at = now(), attempts = 0, retried = false, last_error = null, updated_at = now()
    where public.notification_jobs.status in ('scheduled', 'canceled', 'failed');
  update public.pt_session_reports set status = 'scheduled', last_error = null, updated_at = now()
   where session_id = p_session and status in ('no_email', 'opted_out', 'failed') and not bounced;
  perform public.ping_pt_report_dispatch();
  return 'scheduled';
end;
$$;
revoke all on function public.admin_pt_report_send_now(bigint) from public, anon;
grant execute on function public.admin_pt_report_send_now(bigint) to authenticated;

-- 다시 보내기: 리포트 메일을 보냈고, 리마인드를 아직 안 보냈을 때만 (리마인드 1통으로 셈)
create or replace function public.admin_pt_report_resend(p_session bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_job public.notification_jobs;
begin
  perform public.pt_admin_guard();
  if not exists (select 1 from public.notification_jobs where session_id = p_session and kind = 'report' and status = 'sent') then
    raise exception 'not_sent_yet';
  end if;
  if exists (select 1 from public.pt_session_reports where session_id = p_session and submitted_at is not null) then raise exception 'already_submitted'; end if;
  select * into v_job from public.notification_jobs where session_id = p_session and kind = 'reminder' for update;
  if v_job.id is not null and v_job.status in ('sent', 'sending') then raise exception 'already_sent'; end if;
  insert into public.notification_jobs (session_id, kind, send_at) values (p_session, 'reminder', now())
  on conflict (session_id, kind) do update
    set status = 'scheduled', send_at = now(), attempts = 0, retried = false, last_error = null, updated_at = now()
    where public.notification_jobs.status in ('scheduled', 'canceled', 'failed');
  perform public.ping_pt_report_dispatch();
  return 'scheduled';
end;
$$;
revoke all on function public.admin_pt_report_resend(bigint) from public, anon;
grant execute on function public.admin_pt_report_resend(bigint) to authenticated;

-- 링크 복사: 새 토큰을 하나 더 만들어 원문을 돌려준다(메일로 보낸 링크도 그대로 유효)
create or replace function public.admin_pt_report_link(p_session bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  b public.bookings;
begin
  perform public.pt_admin_guard();
  select * into b from public.bookings where id = p_session;
  if b.id is null or b.cancelled_at is not null or b.attendance_status <> 'attended' then raise exception 'not_attended'; end if;
  insert into public.pt_session_reports (session_id, member_id, trainer_id) values (b.id, b.user_id, auth.uid())
  on conflict (session_id) do update set status = 'scheduled', updated_at = now() where public.pt_session_reports.status = 'canceled';
  return public.pt_report_issue_token(p_session, now() + make_interval(hours => public.pt_setting_int('pt_report_link_hours', 72)));
end;
$$;
revoke all on function public.admin_pt_report_link(bigint) from public, anon;
grant execute on function public.admin_pt_report_link(bigint) to authenticated;

-- 요약 숫자 4개 + 확인 필요 회원
create or replace function public.admin_pt_report_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.pt_admin_guard();
  return jsonb_build_object(
    'sent_7d', (select count(*) from public.pt_session_reports where sent_at >= now() - interval '7 days'),
    'submitted_7d', (select count(*) from public.pt_session_reports where sent_at >= now() - interval '7 days' and submitted_at is not null),
    'avg_satisfaction', (select round(avg(satisfaction), 1) from public.pt_session_reports where submitted_at >= now() - interval '7 days'),
    'avg_rpe', (select round(avg(rpe), 1) from public.pt_session_reports where submitted_at >= now() - interval '7 days'),
    'attention', coalesce((
      select jsonb_agg(jsonb_build_object('member_id', g.member_id, 'reasons', g.reasons, 'session_id', g.latest_session,
               'member_name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), '-')) order by p.first_name)
      from public.pt_report_member_signals() g left join public.profiles p on p.id = g.member_id
      where cardinality(g.reasons) > 0), '[]'::jsonb),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('member_id', m.member_id,
               'member_name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), '-')) order by p.first_name)
      from (select distinct member_id from public.pt_session_reports where status <> 'canceled') m left join public.profiles p on p.id = m.member_id), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.admin_pt_report_overview() from public, anon;
grant execute on function public.admin_pt_report_overview() to authenticated;

-- 회원별 리포트 (시간순)
create or replace function public.admin_pt_report_member(p_member uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.pt_admin_guard();
  return coalesce((
    select jsonb_agg(to_jsonb(r) - 'member_id' - 'trainer_id' || jsonb_build_object('starts_at', s.starts_at,
             'session_no', public.pt_session_number(r.session_id)) order by s.starts_at)
    from public.pt_session_reports r
    join public.bookings b on b.id = r.session_id
    join public.pt_slots s on s.id = b.slot_id
    where r.member_id = p_member and r.status <> 'canceled'), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_pt_report_member(uuid) from public, anon;
grant execute on function public.admin_pt_report_member(uuid) to authenticated;

-- =====================================================================
-- 8. 1분마다 확인 (pg_cron). Supabase에서 pg_cron을 못 켜면 이 부분만 건너뛴다
-- =====================================================================
do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron 확장을 켤 수 없어요: Database → Extensions 에서 pg_cron 을 켠 뒤 이 SQL을 다시 실행하세요.';
    return;
  end;
  perform cron.unschedule(jobid) from cron.job where jobname = 'pt-report-dispatch';
  perform cron.schedule('pt-report-dispatch', '* * * * *', 'select public.pt_report_cron_tick()');
exception when others then
  raise notice 'pt-report-dispatch 예약을 만들지 못했어요: %', sqlerrm;
end;
$$;

commit;

-- 실행이 끝나면 아래 한 줄을 따로 실행해서 나온 값을 Vercel 환경변수 PT_REPORT_CRON_SECRET 에 넣는다:
--   select value from public.app_secrets where key = 'pt_report_cron_secret';
