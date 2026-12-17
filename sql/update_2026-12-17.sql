-- すきまキッズラボ：2026-12-17 の追加分
--   ・アンケートの質問「このスマホ1台で何人でスタンプラリーをしましたか？」
--   ・「参加した人数分の景品を希望する」のチェックボックス
-- 使い方：SupabaseのSQL Editorに、このファイルの全体を貼り付けて、Run を押します。最後に「準備ができました」と出れば完了です。
-- 実行するまでは、アンケートに人数の質問は出ません（これまでどおり送れます）。実行すると、そのときから出ます。
--   ・今までの回答・発送先は変えません。開催中に実行できます
--   ・何度実行しても、同じ結果になります
--   ・「lock timeout」と出たときは、何も変わっていません。少し待って、もう一度 Run を押してください
-- sql/schema.sql にも、同じ内容が入っています。schema.sql の全体を実行した場合は、このファイルは要りません。
begin;
set local lock_timeout = '5s';

-- ---- 1. 回答に、人数とセット数の列を足す
-- アンケート：何人かで、1台のスマホで参加したときの人数と、送る景品の数。この質問を足す前の回答は、どちらも null。
--   party_size  このスマホ1台で、何人でスタンプラリーをしたか
--   prize_sets  送る景品のセット数。景品を希望した回答だけ（参加した人数分を希望したら party_size、希望しなければ 1）
alter table public.survey_responses add column if not exists party_size smallint;
alter table public.survey_responses add column if not exists prize_sets smallint;
alter table public.survey_responses drop constraint if exists survey_party_check;
alter table public.survey_responses add constraint survey_party_check check (
  (party_size is null or party_size between 1 and 10) and (prize_sets is null or prize_sets between 1 and 10)
);

-- ---- 2. 人数つきでアンケートを送る関数（これまでの submit_survey は、変えない）
-- 「このスマホ1台で、何人でスタンプラリーをしたか」の上限。
-- アンケートの画面は、この関数があるときだけ、人数の質問を出す（SQLを実行する前に、人数を聞いてしまわないように）。
-- 変えるときは、survey/index.html の選択肢と、上の survey_party_check も、同じ数にする。
create or replace function public.survey_party_max()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 10
$$;

revoke all on function public.survey_party_max() from public;
grant execute on function public.survey_party_max() to anon, authenticated;

-- アンケート送信（人数つき）。検査と保存は、そのまま submit_survey に任せて、保存できたときだけ、同じ処理の中で、人数とセット数を書き足す。
--   p_party_size      このスマホ1台で、何人でスタンプラリーをしたか（1〜survey_party_max()）。範囲の外は 'invalid_party_size'（何も保存しない）
--   p_prize_for_party 参加した人数分の景品を希望するか。希望しなければ、景品は1セット
-- ほかの引数と戻り値は、submit_survey と同じ。人数の質問がない画面からの回答は、これまでどおり submit_survey が受け付ける。
create or replace function public.submit_survey_group(
  p_participant_id text,
  p_satisfaction integer,
  p_party_size integer,
  p_prize_for_party boolean default false,
  p_memorable_spot text default null,
  p_comment text default null,
  p_prize_requested boolean default false,
  p_recipient_name text default null,
  p_postal_code text default null,
  p_address text default null,
  p_phone text default null,
  p_consent boolean default false,
  p_workshop_participation text default null,
  p_privacy_version text default null,
  p_email text default null,
  p_visited_new_place boolean default null,
  p_checks_boards boolean default null,
  p_saw_other_notices boolean default null,
  p_motivation text default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_result text;
begin
  if p_party_size is null or p_party_size not between 1 and public.survey_party_max() then
    return 'invalid_party_size';
  end if;

  v_result := public.submit_survey(
    p_participant_id => p_participant_id,
    p_satisfaction => p_satisfaction,
    p_memorable_spot => p_memorable_spot,
    p_comment => p_comment,
    p_prize_requested => p_prize_requested,
    p_recipient_name => p_recipient_name,
    p_postal_code => p_postal_code,
    p_address => p_address,
    p_phone => p_phone,
    p_consent => p_consent,
    p_workshop_participation => p_workshop_participation,
    p_privacy_version => p_privacy_version,
    p_email => p_email,
    p_visited_new_place => p_visited_new_place,
    p_checks_boards => p_checks_boards,
    p_saw_other_notices => p_saw_other_notices,
    p_motivation => p_motivation
  );

  if v_result = 'ok' then
    update public.survey_responses
    set party_size = p_party_size,
        prize_sets = case
          when not coalesce(p_prize_requested, false) then null
          when coalesce(p_prize_for_party, false) then p_party_size
          else 1
        end
    where participant_id = btrim(p_participant_id);
  end if;

  return v_result;
end;
$$;

revoke all on function public.submit_survey_group(text, integer, integer, boolean, text, text, boolean, text, text, text, text, boolean, text, text, text, boolean, boolean, boolean, text) from public;
grant execute on function public.submit_survey_group(text, integer, integer, boolean, text, text, boolean, text, text, text, text, boolean, text, text, text, boolean, boolean, boolean, text) to anon, authenticated;

-- ---- 3. スプレッドシート同期：「景品」の列に、2セット以上のときだけ、数を付ける（変わるのは 'prize' の行だけ）
create or replace function public.sheets_export(p_token text, p_include_shipping boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
begin
  perform private.assert_sheets_token(p_token);
  perform public.rally_tick();

  return (
    private.stats_json() || jsonb_build_object(
      'version', private.sheets_fingerprint(),
      'generated_at', now(),
      'scans', coalesce((
        select jsonb_agg(jsonb_build_object(
          'scanned_at', s.scanned_at,
          'participant_id', s.participant_id,
          'stamp_name', s.stamp_name,
          'scan_type', s.scan_type,
          'device', s.device,
          'resend', case when s.is_resend then '再送' end
        ) order by s.scanned_at desc, s.id desc)
        from public.v_admin_scans s
        where not s.is_excluded
      ), '[]'::jsonb),
      'participants', coalesce((
        select jsonb_agg(jsonb_build_object(
          'participant_id', p.participant_id,
          'status', case when p.completed then 'コンプリート' else '途中' end,
          'stamps', p.stamps,
          'completed_at', p.completed_at,
          'route', p.route,
          'first_scan_at', p.first_scan_at,
          'last_scan_at', p.last_scan_at,
          'total_scans', p.total_scans,
          'rescans', p.rescans,
          'device', p.device,
          'survey', case when p.survey_submitted then '回答済み' end,
          'workshop', public.workshop_label(p.workshop_participation)
        ) order by p.last_scan_at desc, p.participant_id)
        from public.v_admin_participants p
        where not p.is_excluded
      ), '[]'::jsonb),
      'surveys', coalesce((
        select jsonb_agg(jsonb_build_object(
          'submitted_at', r.submitted_at,
          'participant_id', r.participant_id,
          'satisfaction', r.satisfaction,
          'visited_new_place', case r.visited_new_place when true then 'はい' when false then 'いいえ' end,
          'checks_boards', case r.checks_boards when true then 'はい' when false then 'いいえ' end,
          'saw_other_notices', case r.saw_other_notices when true then 'はい' when false then 'いいえ' end,
          'motivation', r.motivation,
          'comment', r.comment,
          'workshop', public.workshop_label(r.workshop_participation),
          'prize', case when not r.prize_requested then '希望しない'
                        when r.prize_sets > 1 then '希望（' || r.prize_sets || 'セット）'
                        else '希望' end
        ) order by r.submitted_at desc, r.id desc)
        from public.survey_responses r
        where not exists (select 1 from public.excluded_participants x where x.participant_id = r.participant_id)
      ), '[]'::jsonb),
      'shipping', '[]'::jsonb   -- 旧版のスクリプト（発送先の同期を設定していたもの）が、空の表を書くだけにする。個人情報は入れない
    )
  );
end;
$$;

revoke all on function public.sheets_export(text, boolean) from public, anon, authenticated;
grant execute on function public.sheets_export(text, boolean) to anon;

-- ---- 4. Supabase の Table Editor 用のビュー：人数とセット数の列を、うしろに足す
create or replace view public.ja_surveys with (security_invoker = true) as
select (r.submitted_at at time zone 'Asia/Tokyo') as "回答日時（日本時間）",
       r.participant_id as "参加者ID",
       r.satisfaction as "楽しかった度（1〜5）",
       case r.visited_new_place when true then 'はい' when false then 'いいえ' end as "普段行かない場所に行った",
       case r.checks_boards when true then 'はい' when false then 'いいえ' end as "普段掲示板を見る",
       case r.saw_other_notices when true then 'はい' when false then 'いいえ' end as "他の掲示物も見た",
       r.motivation as "きっかけ（ワークショップ不参加の方）",
       r.comment as "ご意見・ご感想",
       public.workshop_label(r.workshop_participation) as "ワークショップ参加",
       case when r.prize_requested then '希望' else '希望しない' end as "景品",
       case when exists (select 1 from public.excluded_participants x where x.participant_id = r.participant_id)
            then '除外' end as "テスト除外",
       r.party_size as "1台のスマホで参加した人数",
       case when r.prize_requested then coalesce(r.prize_sets, 1) end as "景品のセット数"
from public.survey_responses r
order by r.submitted_at desc, r.id desc;

create or replace view public.ja_shipping with (security_invoker = true) as
select (s.created_at at time zone 'Asia/Tokyo') as "回答日時（日本時間）",
       s.participant_id as "参加者ID",
       s.recipient_name as "氏名",
       s.postal_code as "郵便番号",
       s.address as "住所",
       s.phone as "電話番号",
       s.email as "メールアドレス",
       s.privacy_version as "同意した規約の版",
       case when exists (select 1 from public.excluded_participants x where x.participant_id = s.participant_id)
            then '除外' end as "テスト除外",
       coalesce((select r.prize_sets from public.survey_responses r where r.participant_id = s.participant_id), 1) as "景品のセット数"
from public.prize_shipping s
order by s.created_at desc, s.participant_id;

revoke all on public.ja_surveys, public.ja_shipping from public, anon, authenticated;

-- ---- 5. 列の説明
comment on column public.survey_responses.party_size is 'このスマホ1台で、何人でスタンプラリーをしたか（1〜10）。この質問を足す前の回答は null';
comment on column public.survey_responses.prize_sets is '送る景品のセット数（1〜10）。景品を希望した回答だけ。参加した人数分を希望しなければ 1。この質問を足す前の回答は null（1セット）';

commit;

notify pgrst, 'reload schema';
select '準備ができました。アンケートに、人数の質問と「人数分の景品を希望する」が出ます。' as "結果";
