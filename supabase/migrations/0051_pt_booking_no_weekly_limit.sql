-- 0051 — PT 1:1 예약 "주 1회" 제한 없애기 (2026-12-03 사용자 결정)
--   * 회원도 관리자처럼 같은 주에 원하는 만큼 PT를 예약할 수 있다.
--   * 그대로인 규칙: 월~금 17~22시만, 이번 주·다음 주만, 지난 시간 불가, 그룹 PT 반 수업 시간 불가,
--     한 시간에는 예약 1건만(다른 회원이 잡은 시간은 못 잡음 — bookings.slot_id 유니크).
--   * 0043의 enforce_weekly_booking_limit에서 "주 1회" 확인만 뺐다(함수 이름은 트리거가 쓰고 있어서 그대로).
-- Supabase → SQL Editor → New query → 전체 붙여넣기 → Run. 여러 번 실행해도 안전.
begin;

create or replace function public.enforce_weekly_booking_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_week date;
  target_start timestamptz;
  target_end timestamptz;
  current_week date := date_trunc('week', now() at time zone 'Asia/Seoul')::date;
begin
  select
    date_trunc('week', starts_at at time zone 'Asia/Seoul')::date,
    starts_at,
    ends_at
  into target_week, target_start, target_end
  from public.pt_slots
  where id = new.slot_id;

  if target_week is null or target_start is null then
    raise exception 'The selected PT slot does not exist.' using errcode = 'P0001';
  end if;

  if target_start <= now()
    or extract(isodow from target_start at time zone 'Asia/Seoul') not between 1 and 5
    or extract(hour from target_start at time zone 'Asia/Seoul') not between 17 and 21
    or public.slot_conflicts_class(target_start, target_end) then
    raise exception 'The selected PT slot is not available.' using errcode = 'P0001';
  end if;

  if target_week > current_week + 7 then
    raise exception 'Only this week and next week can be booked.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

commit;

notify pgrst, 'reload schema';
