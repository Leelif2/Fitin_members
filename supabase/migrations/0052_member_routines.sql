-- 0052 — 초보자 근성장 루틴은 멤버십 회원 전용 (2026-12-04 사용자 결정)
--   * 루틴(요일별 운동·세트·횟수)을 공개 파일(assets)에서 DB로 옮겼다 → 화면을 조작해도 회원이 아니면 받을 수 없다.
--   * 볼 수 있는 사람 = 식단 상담과 같은 기준(0036 diet_access): 입금 확인된 이용 중 멤버십, 관리자.
--   * 루틴 내용을 바꾸려면 아래 JSON을 고쳐 다시 실행한다. 운동 키(back_squat 등)는 assets/beginner-routine-data.js의 EXERCISES와 같아야 한다.
-- 0036을 먼저 실행한 뒤 실행. Supabase → SQL Editor → New query → 전체 붙여넣기 → Run. 여러 번 실행해도 안전.
begin;

create table if not exists public.member_content (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
-- 정책 없음 = 아무도 표를 직접 못 읽는다. 아래 함수로만 나간다.
alter table public.member_content enable row level security;
revoke all on table public.member_content from anon, authenticated;

insert into public.member_content (key, value) values
  ('beginner_routines', $json${
    "week3": {"key":"week3","label":["3 days a week","주 3일 루틴"],"schedule":["Mon · Wed · Fri — rest at least one day between sessions.","월·수·금처럼 운동 사이에 하루 이상 쉬어요."],"who":["Start here if you’re new to the gym.","헬스가 처음이라면 여기서 시작하세요."],"restDays":["Rest: Tue · Thu · Sat · Sun","휴식: 화·목·토·일"],
      "days": [
        {"title":["Squat + bench","스쿼트 + 벤치 중심"],"icon":"ph-barbell","when":["Mon","월"], "rows": [
          {"ex":["back_squat"],"sets":[3],"reps":[6,8],"join":"or"},
          {"ex":["bench_press"],"sets":[3],"reps":[6,8],"join":"or"},
          {"ex":["cable_row","barbell_row"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["db_rdl"],"sets":[2],"reps":[8,10],"join":"or"},
          {"ex":["plank"],"sets":[2],"reps":[30,45],"join":"or"}
        ]},
        {"title":["Deadlift + overhead press","데드리프트 + 오버헤드프레스 중심"],"icon":"ph-arrow-fat-lines-up","when":["Wed","수"], "rows": [
          {"ex":["deadlift"],"sets":[2],"reps":[5],"join":"or"},
          {"ex":["ohp"],"sets":[3],"reps":[6,8],"join":"or"},
          {"ex":["lat_pulldown","assisted_pullup"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["db_bulgarian_split_squat"],"sets":[2],"reps":[8,10],"join":"or","side":true},
          {"ex":["face_pull"],"sets":[2],"reps":[12,15],"join":"or"}
        ]},
        {"title":["Light squat + upper-body volume","가벼운 스쿼트 + 상체 볼륨"],"icon":"ph-stack","when":["Fri","금"], "rows": [
          {"ex":["back_squat","goblet_squat"],"sets":[3],"reps":[8,10],"join":"or"},
          {"ex":["incline_db_press"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["barbell_row","one_arm_db_row"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["hip_thrust"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["cable_crunch","hanging_knee_raise"],"sets":[2],"reps":[10,15],"join":"or"}
        ]}
      ]},
    "week5": {"key":"week5","label":["5 days a week","주 5일 루틴"],"schedule":["Mon · Tue · Thu · Fri · Sat — Wednesday and Sunday are rest days.","월·화·목·금·토 운동, 수요일과 일요일은 휴식이에요."],"who":["For people who have run the 3-day plan steadily for at least 8 weeks.","주 3일 루틴을 8주 이상 꾸준히 해 온 분께 권장해요."],"restDays":["Rest: Wed · Sun","휴식: 수·일"],
      "days": [
        {"title":["Lower-body strength: squat","하체 힘: 스쿼트"],"icon":"ph-barbell","when":["Mon","월"], "rows": [
          {"ex":["back_squat"],"sets":[3],"reps":[5,6],"join":"or"},
          {"ex":["barbell_rdl"],"sets":[3],"reps":[8],"join":"or"},
          {"ex":["db_lunge"],"sets":[2],"reps":[10],"join":"or","side":true},
          {"ex":["calf_raise"],"sets":[2],"reps":[12,15],"join":"or"},
          {"ex":["plank"],"sets":[2],"reps":null,"join":"or"}
        ]},
        {"title":["Upper-body strength: bench","상체 힘: 벤치"],"icon":"ph-arrows-out-line-horizontal","when":["Tue","화"], "rows": [
          {"ex":["bench_press"],"sets":[3],"reps":[5,6],"join":"or"},
          {"ex":["barbell_row"],"sets":[3],"reps":[6,8],"join":"or"},
          {"ex":["incline_db_press"],"sets":[2],"reps":[8,10],"join":"or"},
          {"ex":["lat_pulldown"],"sets":[2],"reps":[8,12],"join":"or"},
          {"ex":["cable_lateral_raise"],"sets":[2],"reps":[12,15],"join":"or"}
        ]},
        {"title":["Lower-body hypertrophy","하체 근비대"],"icon":"ph-person-simple-run","when":["Thu","목"], "rows": [
          {"ex":["front_squat","goblet_squat"],"sets":[3],"reps":[8,10],"join":"or"},
          {"ex":["hip_thrust"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["bulgarian_split_squat"],"sets":[2],"reps":[10],"join":"or","side":true},
          {"ex":["cable_leg_curl","sliding_leg_curl"],"sets":[2],"reps":[10,15],"join":"or"},
          {"ex":["abs"],"sets":[2],"reps":null,"join":"or"}
        ]},
        {"title":["Upper-body hypertrophy","상체 근비대"],"icon":"ph-stack","when":["Fri","금"], "rows": [
          {"ex":["ohp"],"sets":[3],"reps":[6,8],"join":"or"},
          {"ex":["pullup","lat_pulldown"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["db_bench_press"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["cable_row"],"sets":[2],"reps":[10,12],"join":"or"},
          {"ex":["face_pull","db_curl"],"sets":[2],"reps":[12,15],"join":"and"}
        ]},
        {"title":["Deadlift + full-body accessories","데드리프트 + 전신 보완"],"icon":"ph-arrow-fat-lines-up","when":["Sat","토"], "rows": [
          {"ex":["deadlift"],"sets":[2,3],"reps":[4,6],"join":"or"},
          {"ex":["bench_press"],"sets":[3],"reps":[8,10],"join":"or"},
          {"ex":["one_arm_db_row"],"sets":[3],"reps":[8,12],"join":"or"},
          {"ex":["db_reverse_lunge"],"sets":[2],"reps":[10],"join":"or","side":true},
          {"ex":["cable_pushdown","db_curl"],"sets":[2],"reps":[10,15],"join":"or"}
        ]}
      ]}
  }$json$::jsonb)
on conflict (key) do update set value = excluded.value, updated_at = now();

-- 멤버십 회원이면 루틴까지, 아니면 이유만: {access: 'ok' | 'membership_pending' | 'membership_required'}
create or replace function public.member_routines()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select case when a.access = 'ok'
    then jsonb_build_object('access', a.access, 'routines', (select value from public.member_content where key = 'beginner_routines'))
    else jsonb_build_object('access', a.access)
  end
  from (select public.diet_access() as access) a;
$$;
revoke all on function public.member_routines() from public, anon;
grant execute on function public.member_routines() to authenticated;

commit;

notify pgrst, 'reload schema';
