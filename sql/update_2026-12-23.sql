-- すきまキッズラボ：2026-12-23 の追加分（Claude Code が使えなくなっても、運営だけで続けられるようにするための機能）
--   ・景品の発送の管理：発送済みの印・発送先の訂正・発送先（個人情報）の削除・自動削除の設定（規約の「景品発送後60日以内に削除」を守るため）
--   ・アンケート（景品の申し込み）の受け付け終了日
--   ・サイトに出す「お知らせ」の管理
--   ・管理画面の「システムの状態」（SQLの実行状況・スプレッドシートの同期・管理者アカウントの追加と削除）
--   ・アンケートの自由記述を消す
-- 使い方：SupabaseのSQL Editorに、このファイルの全体を貼り付けて、Run を押します。最後に「準備ができました」と出れば完了です。
-- 実行するまでは、管理画面の新しい画面は使えません（参加者の画面は、これまでどおり動きます）。実行しても、参加者の画面は、そのままです。
--   ・今までの回答・発送先・記録は変えません。開催中に実行できます
--   ・受け付けの終了日・自動削除は、初期は「設定なし」です（管理画面の「景品の発送」で決めるまで、何も起きません）
--   ・何度実行しても、同じ結果になります
--   ・「lock timeout」と出たときは、何も変わっていません。少し待って、もう一度 Run を押してください
-- sql/schema.sql にも、同じ内容が入っています。schema.sql の全体を実行した場合は、このファイルは要りません。
begin;
set local lock_timeout = '5s';

-- ---- 0. 前の更新（2026-12-16・2026-12-17）を、実行済みかを確かめる。まだなら、ここで止まる（何も変わらない）
do $$
begin
  if to_regprocedure('public.admin_audit_list(bigint,integer,text,text)') is null then
    raise exception '先に sql/update_2026-12-16.sql を実行してください（管理画面の「ログインと操作の履歴」の仕組みが、まだありません）';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'survey_responses' and column_name = 'prize_sets') then
    raise exception '先に sql/update_2026-12-17.sql を実行してください（アンケートの人数とセット数の列が、まだありません）';
  end if;
end $$;

-- ============================================================
-- 13. 景品の発送の管理・個人情報の削除・アンケートの受け付け終了・お知らせ・システムの状態（2026-12-23 の追加分）
-- ============================================================
-- 管理画面の「景品の発送」「お知らせ」「開催結果のまとめ」「システムの状態」で使う。コードを書き換えなくても、運営だけで続けられるようにするためのもの。
--   ・景品の発送先（個人情報）は、規約（5. 保管期間）のとおり、景品の発送後60日以内に削除する。発送済みの印と、削除の期限・自動削除の設定を持つ。
--   ・アンケート（景品の申し込み）の受け付けを、決めた日で締め切れる。
--   ・サイトに出す「お知らせ」を、管理画面から出し入れできる。
--   ・SQLの実行状況・スプレッドシートの同期・管理者のアカウントを、管理画面から確かめられる。
create schema if not exists private;

-- ---- 13-1. 設定（rally_settings）に足す列
--   survey_end_date           アンケート（景品の申し込み）の受け付け終了日。この日の 23:59:59（日本時間）まで受け付ける。空なら、いつまでも受け付ける
--   pii_erase_days            景品を発送済みにしてから、この日数がたった発送先（個人情報）を、自動で削除する（1〜365。空なら、自動では削除しない）
--   pii_erase_deadline        この日の 0:00（日本時間）になったら、残っているすべての発送先（個人情報）を、発送済みかどうかにかかわらず、自動で削除する（空なら、しない）
--   prize_policy_updated_at/by  この3つの設定を、最後に保存した日時・管理者
alter table public.rally_settings add column if not exists survey_end_date date
  check (survey_end_date is null or survey_end_date between date '2000-01-01' and date '2100-12-31');
alter table public.rally_settings add column if not exists pii_erase_days integer
  check (pii_erase_days is null or pii_erase_days between 1 and 365);
alter table public.rally_settings add column if not exists pii_erase_deadline date
  check (pii_erase_deadline is null or pii_erase_deadline between date '2000-01-01' and date '2100-12-31');
alter table public.rally_settings add column if not exists prize_policy_updated_at timestamptz;
alter table public.rally_settings add column if not exists prize_policy_updated_by uuid;

-- ---- 13-2. 景品の発送の状況
-- 発送先（prize_shipping）に、管理者のメモを足す（発送先を削除するときに、いっしょに消える）
alter table public.prize_shipping add column if not exists admin_note text
  check (admin_note is null or length(admin_note) <= 300);

-- 景品の発送の状況（個人情報は入れない）。発送先を削除したあとも残るので、「発送した」「削除した」の記録として使える。
--   shipped_at  発送済みにした日時（空なら未発送）。ここから60日以内に、発送先を削除する
--   erased_at   発送先（個人情報）を削除した日時（空なら、まだ削除していない）
create table if not exists public.prize_status (
  participant_id text primary key references public.survey_responses (participant_id) on delete cascade,
  shipped_at timestamptz,
  erased_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.prize_status enable row level security;
drop policy if exists "prize_status_admin_select" on public.prize_status;
create policy "prize_status_admin_select" on public.prize_status
for select to authenticated using ((select public.is_admin()));
revoke all on public.prize_status from public, anon, authenticated;
grant select on public.prize_status to authenticated;

-- ---- 13-3. アンケートの受け付け終了日
-- 受け付けを終了する日時（受け付け終了日の翌日の 0:00・日本時間。設定がなければ null）と、いま終了しているか
create or replace function public.rally_survey_close_at()
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select ((s.survey_end_date + 1)::timestamp at time zone 'Asia/Tokyo')
  from public.rally_settings s
  where s.id = 1 and s.survey_end_date is not null;
$$;

create or replace function public.rally_survey_closed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.rally_survey_close_at() <= now(), false);
$$;
revoke all on function public.rally_survey_close_at(), public.rally_survey_closed() from public, anon, authenticated;

-- ---- 13-4. 発送先（個人情報）の自動削除
-- いま削除の対象になる発送先（参加者ID）。
--   ・発送済みにしてから pii_erase_days 日がたったもの
--   ・pii_erase_deadline の 0:00（日本時間）を過ぎたら、残っているすべて
-- 引数で、設定の候補を渡せる（設定を保存する前に、いま何件が消えるかを確かめるため）。どちらも空なら、何も返さない。
create or replace function private.pii_erase_due(p_days integer, p_deadline date)
returns table (participant_id text)
language sql
stable
security definer
set search_path = public
as $$
  select sh.participant_id
  from public.prize_shipping sh
  left join public.prize_status ps on ps.participant_id = sh.participant_id
  where (p_days is not null and ps.shipped_at is not null and ps.shipped_at + (p_days * interval '1 day') <= now())
     or (p_deadline is not null and (p_deadline::timestamp at time zone 'Asia/Tokyo') <= now());
$$;
revoke all on function private.pii_erase_due(integer, date) from public, anon, authenticated;

-- 自動削除を実行する（rally_tick から呼ばれる）。削除した件数を返す。設定がなければ、何もしない。
create or replace function private.pii_auto_erase()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days integer;
  v_deadline date;
  v_n integer := 0;
begin
  select s.pii_erase_days, s.pii_erase_deadline into v_days, v_deadline from public.rally_settings s where s.id = 1;
  if v_days is null and v_deadline is null then
    return 0;
  end if;
  with doomed as (
    select d.participant_id from private.pii_erase_due(v_days, v_deadline) d
  ), gone as (
    delete from public.prize_shipping sh using doomed d where sh.participant_id = d.participant_id returning sh.participant_id
  ), marked as (
    insert into public.prize_status as ps (participant_id, erased_at, updated_at)
    select g.participant_id, now(), now() from gone g
    on conflict (participant_id) do update set erased_at = excluded.erased_at, updated_at = excluded.updated_at
    returning 1
  )
  select count(*)::integer into v_n from marked;
  return v_n;
end;
$$;
revoke all on function private.pii_auto_erase() from public, anon, authenticated;

-- ---- 13-5. 管理画面「景品の発送」から呼ぶ関数（管理者のみ）
-- 受け付けの終了日と、自動削除の設定を読む
create or replace function public.admin_prize_policy()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'survey_end_date', s.survey_end_date,
      'survey_close_at', public.rally_survey_close_at(),
      'pii_erase_days', s.pii_erase_days,
      'pii_erase_deadline', s.pii_erase_deadline,
      'updated_at', s.prize_policy_updated_at
    )
    from (select 1) as one
    left join public.rally_settings s on s.id = 1
  );
end;
$$;

-- アンケートの受け付け終了日と、自動削除の設定を保存する（空（null）は、その設定を使わない）。
--   p_survey_end_date     アンケート（景品の申し込み）の受け付け終了日。この日の 23:59:59 まで受け付ける
--   p_pii_erase_days      発送済みにしてから、この日数（1〜365）がたった発送先を、自動で削除する
--   p_pii_erase_deadline  この日の 0:00 になったら、残っているすべての発送先を、自動で削除する。
--                         受け付けを終了していないと、あとから申し込まれた発送先が、すぐに消えてしまうので、受け付け終了日（この日より前）も、必ず決める
--   p_confirm_erase       この設定で、いますぐ削除される発送先があるときは、true にしないと保存できない（'erase would run' のエラーになり、何も保存しない。DETAIL に件数が入る）
-- 戻り値：保存後の設定（admin_prize_policy() と同じ）
create or replace function public.admin_set_prize_policy(
  p_survey_end_date date,
  p_pii_erase_days integer,
  p_pii_erase_deadline date,
  p_confirm_erase boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_due integer;
  v_unshipped integer;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_survey_end_date is not null and (p_survey_end_date < date '2000-01-01' or p_survey_end_date > date '2100-12-31') then
    raise exception 'invalid survey end date';
  end if;
  if p_pii_erase_days is not null and (p_pii_erase_days < 1 or p_pii_erase_days > 365) then
    raise exception 'invalid erase days';
  end if;
  if p_pii_erase_deadline is not null and (p_pii_erase_deadline < date '2000-01-01' or p_pii_erase_deadline > date '2100-12-31') then
    raise exception 'invalid erase deadline';
  end if;
  -- 最終期限を決めるときは、受け付けの終了日も決めて、受け付けを終えてから、削除する（受け付けが続いていると、申し込みの直後に、発送先が消えてしまう）
  if p_pii_erase_deadline is not null and (p_survey_end_date is null or p_survey_end_date >= p_pii_erase_deadline) then
    raise exception 'invalid policy order';
  end if;
  insert into public.rally_settings (id, fish_order)
  values (1, public.rally_default_fish_order())
  on conflict (id) do nothing;
  select count(*)::integer,
         count(*) filter (where not exists (select 1 from public.prize_status ps where ps.participant_id = d.participant_id and ps.shipped_at is not null))::integer
    into v_due, v_unshipped
    from private.pii_erase_due(p_pii_erase_days, p_pii_erase_deadline) d;
  if v_due > 0 and not coalesce(p_confirm_erase, false) then
    raise exception 'erase would run' using detail = jsonb_build_object('n', v_due, 'unshipped', v_unshipped)::text;
  end if;
  update public.rally_settings
     set survey_end_date = p_survey_end_date,
         pii_erase_days = p_pii_erase_days,
         pii_erase_deadline = p_pii_erase_deadline,
         prize_policy_updated_at = now(),
         prize_policy_updated_by = auth.uid()
   where id = 1;
  perform public.rally_tick();   -- 確認のうえで、いますぐ削除される発送先があるときは、ここで、すぐに実行する
  return public.admin_prize_policy();
end;
$$;

-- 景品を「発送済み」にする（p_shipped = true）／「未発送」に戻す（false）。戻り値は、変更した件数（{changed}）。
--   p_date  発送した日（日本時間。空なら、いま）。今日より先の日は、指定できない。60日の数え始めになる
-- 景品を希望した回答だけが対象（景品を希望していない回答のIDは、無視する）
create or replace function public.admin_set_shipped(p_participant_ids text[], p_shipped boolean, p_date date default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_at timestamptz;
  v_n integer;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_ids := public.admin_clean_ids(p_participant_ids);
  if p_shipped is null then
    raise exception 'invalid shipped';
  end if;
  if p_shipped then
    if p_date is not null then
      if p_date < date '2000-01-01' or p_date > (now() at time zone 'Asia/Tokyo')::date then
        raise exception 'invalid shipped date';
      end if;
      v_at := ((p_date::timestamp + time '12:00') at time zone 'Asia/Tokyo');
    else
      v_at := now();
    end if;
    with target as (
      select r.participant_id from public.survey_responses r where r.participant_id = any (v_ids) and r.prize_requested
    ), changed as (
      insert into public.prize_status as ps (participant_id, shipped_at, updated_at, updated_by)
      select t.participant_id, v_at, now(), auth.uid() from target t
      on conflict (participant_id) do update
        set shipped_at = excluded.shipped_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      returning 1
    )
    select count(*)::integer into v_n from changed;
  else
    with changed as (
      update public.prize_status ps
         set shipped_at = null, updated_at = now(), updated_by = auth.uid()
       where ps.participant_id = any (v_ids) and ps.shipped_at is not null
      returning 1
    )
    select count(*)::integer into v_n from changed;
  end if;
  return jsonb_build_object('changed', v_n);
end;
$$;

-- 発送先（個人情報）を削除する。アンケートの回答は、残る（景品を希望した、という記録は残り、発送先だけが消える）。戻り値は、削除した件数（{erased}）。
-- 元に戻せない。削除した日時は、prize_status に残る。
create or replace function public.admin_erase_shipping(p_participant_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_n integer;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_ids := public.admin_clean_ids(p_participant_ids);
  with gone as (
    delete from public.prize_shipping where participant_id = any (v_ids) returning participant_id
  ), marked as (
    insert into public.prize_status as ps (participant_id, erased_at, updated_at, updated_by)
    select g.participant_id, now(), now(), auth.uid() from gone g
    on conflict (participant_id) do update
      set erased_at = excluded.erased_at, updated_at = excluded.updated_at, updated_by = excluded.updated_by
    returning 1
  )
  select count(*)::integer into v_n from marked;
  return jsonb_build_object('erased', v_n);
end;
$$;

-- 発送先を訂正する（参加者から、住所などの間違いを知らせてもらったとき）。形の検査は、アンケートの送信（submit_survey）と同じ。
-- 郵便番号は 123-4567 の形にそろえて保存する。p_admin_note は、管理者のメモ（300文字まで。空なら消す）
create or replace function public.admin_update_shipping(
  p_participant_id text,
  p_recipient_name text,
  p_postal_code text,
  p_address text,
  p_phone text,
  p_email text,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text := btrim(coalesce(p_participant_id, ''));
  v_name text := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_postal text := nullif(btrim(coalesce(p_postal_code, '')), '');
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
  v_note text := nullif(btrim(coalesce(p_admin_note, '')), '');
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if length(v_id) not between 4 and 64 then
    raise exception 'invalid participant id';
  end if;
  if v_name is null or length(v_name) > 100 then raise exception 'invalid name'; end if;
  if v_postal is null or v_postal !~ '^[0-9]{3}-?[0-9]{4}$' then raise exception 'invalid postal'; end if;
  if v_address is null or length(v_address) > 300 then raise exception 'invalid address'; end if;
  if v_phone is null or v_phone !~ '^[0-9]{10,11}$' then raise exception 'invalid phone'; end if;
  if v_email is null or length(v_email) > 254
     or v_email !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$'
     or length(split_part(v_email, '@', 1)) > 64
     or split_part(v_email, '@', 1) ~ '^\.|\.$|\.\.' then
    raise exception 'invalid email';
  end if;
  if v_note is not null and length(v_note) > 300 then raise exception 'invalid note'; end if;
  if v_postal ~ '^[0-9]{7}$' then
    v_postal := substr(v_postal, 1, 3) || '-' || substr(v_postal, 4);
  end if;
  update public.prize_shipping
     set recipient_name = v_name, postal_code = v_postal, address = v_address, phone = v_phone, email = v_email, admin_note = v_note
   where participant_id = v_id;
  if not found then
    raise exception 'no shipping';
  end if;
  return jsonb_build_object('participant_id', v_id);
end;
$$;

-- アンケートの自由記述（きっかけ・ご意見ご感想）を消す。名前や住所などが書かれていたときや、削除を求められたときに使う。
-- 回答そのもの（点数・はい／いいえなど）は残る。戻り値は、消した回答の件数（{cleared}）
create or replace function public.admin_clear_survey_text(p_participant_ids text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_n integer;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_ids := public.admin_clean_ids(p_participant_ids);
  with changed as (
    update public.survey_responses
       set comment = null, motivation = null
     where participant_id = any (v_ids) and (comment is not null or motivation is not null)
    returning 1
  )
  select count(*)::integer into v_n from changed;
  return jsonb_build_object('cleared', v_n);
end;
$$;

-- ---- 13-6. お知らせ（サイトに出す、管理画面から出し入れできるお知らせ）
--   title / body   見出し（80文字まで）・本文（1500文字まで。改行はそのまま。HTMLは使えない）
--   link_url       本文の下に出すリンク（https:// で始まるアドレス、またはこのサイトの中の /survey/ のような形。空ならリンクなし）
--   pages          出すページ（top＝トップ／rally＝スタンプラリー／survey＝アンケート／gallery＝ギャラリー）
--   show_from/until  出す期間（空なら、期間を決めない）。until の時刻になると、自動で消える
--   style          info＝ふつう／important＝重要（枠と印を強くする）
--   sort_order     並び順（小さいほど上。同じなら、新しいほど上）
-- 参加者は site_notices_for() だけを通して、いま出すお知らせの見出し・本文・リンクだけを読める。管理者は、テーブルを読み、admin_notice_save() / admin_notice_delete() で書く。
create or replace function public.rally_valid_notice_link(p_url text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_url is not null
    and length(p_url) <= 500
    and (
      p_url ~ '^https://[A-Za-z0-9][A-Za-z0-9.-]*(:[0-9]{1,5})?(/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*)?$'
      or (p_url ~ '^/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]*$' and p_url !~ '^//')
    );
$$;

create table if not exists public.site_notices (
  id bigint generated by default as identity primary key,
  title text not null check (length(title) between 1 and 80),
  body text not null default '' check (length(body) <= 1500),
  link_url text check (link_url is null or public.rally_valid_notice_link(link_url)),
  link_label text check (link_label is null or length(link_label) between 1 and 40),
  pages text[] not null default array['rally']::text[]
    check (pages <@ array['top', 'rally', 'survey', 'gallery']::text[] and cardinality(pages) between 1 and 4),
  show_from timestamptz,
  show_until timestamptz,
  enabled boolean not null default true,
  style text not null default 'info' check (style in ('info', 'important')),
  sort_order integer not null default 0 check (sort_order between -1000 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (show_from is null or show_until is null or show_from < show_until)
);
alter table public.site_notices enable row level security;
drop policy if exists "site_notices_admin_select" on public.site_notices;
create policy "site_notices_admin_select" on public.site_notices
for select to authenticated using ((select public.is_admin()));
revoke all on public.site_notices from public, anon, authenticated;
grant select on public.site_notices to authenticated;

-- いま出すお知らせ（誰でも読める）。p_page のページに出すもので、有効・期間の中のものだけ。最大5件。ページ名が違えば、空の配列
create or replace function public.site_notices_for(p_page text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', n.id, 'title', n.title, 'body', n.body, 'link_url', n.link_url, 'link_label', n.link_label, 'style', n.style
         ) order by n.sort_order, n.id desc), '[]'::jsonb)
  from (
    select * from public.site_notices x
    where x.enabled
      and p_page in ('top', 'rally', 'survey', 'gallery')
      and p_page = any (x.pages)
      and (x.show_from is null or x.show_from <= now())
      and (x.show_until is null or now() < x.show_until)
    order by x.sort_order, x.id desc
    limit 5
  ) n;
$$;
revoke all on function public.site_notices_for(text) from public;
grant execute on function public.site_notices_for(text) to anon, authenticated;

-- お知らせを、追加（p_id が空）・変更（p_id を指定）する。戻り値は、そのお知らせの id。形が正しくない値は、何も保存せずに、エラーにする。
create or replace function public.admin_notice_save(
  p_id bigint,
  p_title text,
  p_body text,
  p_link_url text,
  p_link_label text,
  p_pages text[],
  p_show_from timestamptz,
  p_show_until timestamptz,
  p_enabled boolean,
  p_style text,
  p_sort_order integer
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
  v_link text := nullif(btrim(coalesce(p_link_url, '')), '');
  v_label text := nullif(btrim(coalesce(p_link_label, '')), '');
  v_pages text[];
  v_style text := coalesce(nullif(btrim(coalesce(p_style, '')), ''), 'info');
  v_id bigint;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if length(v_title) not between 1 and 80 then raise exception 'invalid title'; end if;
  if length(v_body) > 1500 then raise exception 'invalid body'; end if;
  if v_link is not null and not public.rally_valid_notice_link(v_link) then raise exception 'invalid link'; end if;
  if v_label is not null and length(v_label) > 40 then raise exception 'invalid link label'; end if;
  if v_link is not null and v_label is null then v_label := '詳しく見る'; end if;
  if v_link is null then v_label := null; end if;
  select array_agg(distinct x order by x) into v_pages from unnest(coalesce(p_pages, array[]::text[])) as x;
  if v_pages is null or cardinality(v_pages) not between 1 and 4 or not (v_pages <@ array['top', 'rally', 'survey', 'gallery']::text[]) then
    raise exception 'invalid pages';
  end if;
  if v_style not in ('info', 'important') then raise exception 'invalid style'; end if;
  if p_sort_order is not null and p_sort_order not between -1000 and 1000 then raise exception 'invalid sort order'; end if;
  if p_show_from is not null and p_show_until is not null and p_show_from >= p_show_until then raise exception 'invalid period'; end if;
  if p_id is null then
    if (select count(*) from public.site_notices) >= 30 then raise exception 'too many notices'; end if;
    insert into public.site_notices (title, body, link_url, link_label, pages, show_from, show_until, enabled, style, sort_order, updated_by)
    values (v_title, v_body, v_link, v_label, v_pages, p_show_from, p_show_until, coalesce(p_enabled, true), v_style, coalesce(p_sort_order, 0), auth.uid())
    returning id into v_id;
  else
    update public.site_notices
       set title = v_title, body = v_body, link_url = v_link, link_label = v_label, pages = v_pages,
           show_from = p_show_from, show_until = p_show_until, enabled = coalesce(p_enabled, true), style = v_style,
           sort_order = coalesce(p_sort_order, 0), updated_at = now(), updated_by = auth.uid()
     where id = p_id
    returning id into v_id;
    if v_id is null then raise exception 'no such notice'; end if;
  end if;
  return v_id;
end;
$$;

create or replace function public.admin_notice_delete(p_id bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  delete from public.site_notices where id = p_id;
  return found;
end;
$$;

-- ---- 13-7. システムの状態（管理画面の「システムの状態」）
-- スプレッドシートの同期が、最後に問い合わせてきた日時（同期のスクリプトが sheets_version / sheets_export を呼ぶたびに、書き込む）
create table if not exists private.sheets_sync_status (
  id integer primary key check (id = 1),
  polled_at timestamptz,
  exported_at timestamptz
);
revoke all on private.sheets_sync_status from public, anon, authenticated;

-- 管理画面の「システムの状態」と、メニューの「いま対応が必要なこと」が使う、まとめ（管理者のみ）。個人情報は返さない。
--   features   SQLの更新の実行状況（true＝実行済み）
--   sheets     スプレッドシートの同期の、最後の問い合わせ・書き出しの日時
--   admins     管理者のアカウント（メールアドレス・登録日・最後にログイン／訪問した日時）
--   backup     最後にバックアップを書き出した日時（個人情報を含むもの／含まないもの）
--   counts     記録の件数
--   prize      景品の発送の状況（発送先の数・未発送・発送済み・削除済み・期限の近いもの）と、受け付けの終了・自動削除の設定
create or replace function public.admin_system_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'now', now(),
    'db_bytes', pg_database_size(current_database()),
    'features', jsonb_build_object(
      'audit_log', to_regprocedure('public.admin_audit_list(bigint,integer,text,text)') is not null,
      'public_counts', to_regprocedure('public.rally_public_counts()') is not null,
      'party', to_regprocedure('public.survey_party_max()') is not null,
      'operations', to_regprocedure('public.admin_set_shipped(text[],boolean,date)') is not null
    ),
    'sheets', (select jsonb_build_object('polled_at', t.polled_at, 'exported_at', t.exported_at) from private.sheets_sync_status t where t.id = 1),
    'admins', coalesce((
      select jsonb_agg(jsonb_build_object(
        'email', u.email::text,
        'created_at', a.created_at,
        'last_seen_at', (select max(l.at) from public.admin_audit_log l where l.actor_id = a.user_id and l.action in ('login', 'visit')),
        'is_me', a.user_id = auth.uid()
      ) order by a.created_at, u.email)
      from public.admin_users a
      left join auth.users u on u.id = a.user_id
    ), '[]'::jsonb),
    'backup', jsonb_build_object(
      'last_at', (select max(l.at) from public.admin_audit_log l where l.action = 'backup'),
      'last_nopii_at', (select max(l.at) from public.admin_audit_log l where l.action = 'backup_nopii')
    ),
    'counts', jsonb_build_object(
      'scan_events', (select count(*) from public.scan_events),
      'stamp_claims', (select count(*) from public.stamp_claims),
      'survey_responses', (select count(*) from public.survey_responses),
      'prize_shipping', (select count(*) from public.prize_shipping),
      'boards', (select count(*) from public.stamp_boards where not public.rally_is_debug_board(board_no))
    ),
    'prize', jsonb_build_object(
      'requested', (select count(*) from public.survey_responses r
                    where r.prize_requested and not exists (select 1 from public.excluded_participants x where x.participant_id = r.participant_id)),
      'with_address', (select count(*) from public.prize_shipping),
      'unshipped', (select count(*) from public.prize_shipping sh
                    where not exists (select 1 from public.prize_status ps where ps.participant_id = sh.participant_id and ps.shipped_at is not null)),
      'shipped_with_address', (select count(*) from public.prize_shipping sh
                    where exists (select 1 from public.prize_status ps where ps.participant_id = sh.participant_id and ps.shipped_at is not null)),
      'erased', (select count(*) from public.prize_status where erased_at is not null),
      -- 発送済みにしてから、50日以上たった発送先（規約の「60日以内に削除」まで、あと10日以内。すでに過ぎたものも含む）と、60日を過ぎたもの
      'due_soon', (select count(*) from public.prize_shipping sh join public.prize_status ps on ps.participant_id = sh.participant_id
                   where ps.shipped_at is not null and ps.shipped_at + interval '50 days' <= now()),
      'overdue', (select count(*) from public.prize_shipping sh join public.prize_status ps on ps.participant_id = sh.participant_id
                  where ps.shipped_at is not null and ps.shipped_at + interval '60 days' <= now()),
      'policy', public.admin_prize_policy()
    )
  );
end;
$$;

-- 管理者を、メールアドレスで追加する（先に、Supabaseの Authentication > Users で、そのアカウントを作っておく）。戻り値：'added'（追加した）／'exists'（すでに管理者）
create or replace function public.admin_add_admin(p_email text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if v_email = '' or length(v_email) > 254 then
    raise exception 'invalid email';
  end if;
  select u.id into v_id from auth.users u where lower(u.email::text) = v_email limit 1;
  if v_id is null then
    raise exception 'no such user';
  end if;
  insert into public.admin_users (user_id) values (v_id) on conflict do nothing;
  if not found then
    return 'exists';
  end if;
  return 'added';
end;
$$;

-- 管理者から外す（アカウントそのものは、消えない）。自分自身と、最後の1人は、外せない。戻り値：'removed'／'not_admin'（管理者ではなかった）
create or replace function public.admin_remove_admin(p_email text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select u.id into v_id from auth.users u where lower(u.email::text) = v_email limit 1;
  if v_id is null then
    raise exception 'no such user';
  end if;
  if v_id = auth.uid() then
    raise exception 'cannot remove self';
  end if;
  if not exists (select 1 from public.admin_users where user_id = v_id) then
    return 'not_admin';
  end if;
  if (select count(*) from public.admin_users) <= 1 then
    raise exception 'last admin';
  end if;
  delete from public.admin_users where user_id = v_id;
  return 'removed';
end;
$$;

revoke all on function public.admin_prize_policy() from public, anon;
revoke all on function public.admin_set_prize_policy(date, integer, date, boolean) from public, anon;
revoke all on function public.admin_set_shipped(text[], boolean, date) from public, anon;
revoke all on function public.admin_erase_shipping(text[]) from public, anon;
revoke all on function public.admin_update_shipping(text, text, text, text, text, text, text) from public, anon;
revoke all on function public.admin_clear_survey_text(text[]) from public, anon;
revoke all on function public.admin_notice_save(bigint, text, text, text, text, text[], timestamptz, timestamptz, boolean, text, integer) from public, anon;
revoke all on function public.admin_notice_delete(bigint) from public, anon;
revoke all on function public.admin_system_status() from public, anon;
revoke all on function public.admin_add_admin(text) from public, anon;
revoke all on function public.admin_remove_admin(text) from public, anon;
grant execute on function public.admin_prize_policy() to authenticated;
grant execute on function public.admin_set_prize_policy(date, integer, date, boolean) to authenticated;
grant execute on function public.admin_set_shipped(text[], boolean, date) to authenticated;
grant execute on function public.admin_erase_shipping(text[]) to authenticated;
grant execute on function public.admin_update_shipping(text, text, text, text, text, text, text) to authenticated;
grant execute on function public.admin_clear_survey_text(text[]) to authenticated;
grant execute on function public.admin_notice_save(bigint, text, text, text, text, text[], timestamptz, timestamptz, boolean, text, integer) to authenticated;
grant execute on function public.admin_notice_delete(bigint) to authenticated;
grant execute on function public.admin_system_status() to authenticated;
grant execute on function public.admin_add_admin(text) to authenticated;
grant execute on function public.admin_remove_admin(text) to authenticated;

-- ---- 13-8. ログインと操作の履歴（11章）への追加：発送の記録・お知らせ・自由記述の削除
-- 発送済みの印・発送先の削除
create or replace function private.admin_audit_on_prize_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  begin
    if tg_op = 'INSERT' then
      v_key := case when new.erased_at is not null then 'erased' when new.shipped_at is not null then 'shipped' end;
    elsif new.erased_at is distinct from old.erased_at and new.erased_at is not null then
      v_key := 'erased';
    elsif new.shipped_at is distinct from old.shipped_at then
      v_key := case when new.shipped_at is null then 'unshipped' else 'shipped' end;
    end if;
    if v_key is not null then
      perform private.admin_audit_add(jsonb_build_object(v_key, jsonb_build_object('n', 1, 'ids', jsonb_build_array(new.participant_id))));
    end if;
  exception when others then
    raise warning 'admin_audit_log: %', sqlerrm;
  end;
  return null;
end;
$$;

-- 発送先の訂正（中身は記録せず、だれの発送先かだけを残す）
create or replace function private.admin_audit_on_shipping_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.admin_audit_add(jsonb_build_object('shipping_edit', jsonb_build_object('n', 1, 'ids', jsonb_build_array(new.participant_id))));
  exception when others then
    raise warning 'admin_audit_log: %', sqlerrm;
  end;
  return null;
end;
$$;

-- アンケートの自由記述を消した
create or replace function private.admin_audit_on_survey_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if (new.comment is null and old.comment is not null) or (new.motivation is null and old.motivation is not null) then
      perform private.admin_audit_add(jsonb_build_object('text_cleared', jsonb_build_object('n', 1, 'ids', jsonb_build_array(new.participant_id))));
    end if;
  exception when others then
    raise warning 'admin_audit_log: %', sqlerrm;
  end;
  return null;
end;
$$;

-- お知らせの追加・変更・削除（見出しだけを残す）
create or replace function private.admin_audit_on_notice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_title text;
begin
  begin
    v_key := case tg_op when 'INSERT' then 'added' when 'UPDATE' then 'saved' else 'deleted' end;
    v_title := left(case when tg_op = 'DELETE' then old.title else new.title end, 40);
    perform private.admin_audit_add(jsonb_build_object('notices', jsonb_build_object(v_key, v_title)));
  exception when others then
    raise warning 'admin_audit_log: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function private.admin_audit_on_prize_status(), private.admin_audit_on_shipping_edit(),
  private.admin_audit_on_survey_text(), private.admin_audit_on_notice() from public, anon, authenticated;

create or replace trigger admin_audit_prize_status after insert or update on public.prize_status
  for each row execute function private.admin_audit_on_prize_status();
create or replace trigger admin_audit_shipping_edit after update on public.prize_shipping
  for each row execute function private.admin_audit_on_shipping_edit();
create or replace trigger admin_audit_survey_text after update of comment, motivation on public.survey_responses
  for each row execute function private.admin_audit_on_survey_text();
create or replace trigger admin_audit_notices after insert or update or delete on public.site_notices
  for each row execute function private.admin_audit_on_notice();

-- ---- 13-9. 列・テーブルの説明
comment on table public.prize_status is '景品の発送の状況（発送済みにした日時・発送先を削除した日時）。個人情報は入っていない。発送先を削除したあとも残る';
comment on column public.prize_status.shipped_at is '発送済みにした日時。ここから60日以内に、発送先（個人情報）を削除する';
comment on column public.prize_status.erased_at is '発送先（個人情報）を削除した日時';
comment on column public.prize_shipping.admin_note is '管理者のメモ（発送先を削除するときに、いっしょに消える）';
comment on column public.rally_settings.survey_end_date is 'アンケート（景品の申し込み）の受け付け終了日。この日の 23:59:59（日本時間）まで。空なら、いつまでも受け付ける';
comment on column public.rally_settings.pii_erase_days is '発送済みにしてから、この日数がたった発送先を、自動で削除する。空なら、自動では削除しない';
comment on column public.rally_settings.pii_erase_deadline is 'この日の 0:00（日本時間）になったら、残っているすべての発送先を、自動で削除する。空なら、しない';
comment on table public.site_notices is 'サイトに出すお知らせ。参加者は site_notices_for() だけを通して、いま出すものを読める';
comment on function public.site_notices_for(text) is 'いま出すお知らせ（指定したページ・有効・期間の中のものだけ。最大5件）';
comment on function public.admin_system_status() is '管理画面の「システムの状態」のまとめ（管理者のみ。個人情報は返さない）';

-- ---- 13-10. ダッシュボード用のビュー：発送日とメモの列を足す
drop view if exists public.ja_shipping;
create view public.ja_shipping with (security_invoker = true) as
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
       coalesce((select r.prize_sets from public.survey_responses r where r.participant_id = s.participant_id), 1) as "景品のセット数",
       (select (ps.shipped_at at time zone 'Asia/Tokyo') from public.prize_status ps where ps.participant_id = s.participant_id) as "発送日（日本時間）",
       s.admin_note as "メモ"
from public.prize_shipping s
order by s.created_at desc, s.participant_id;
alter view public.ja_shipping set (security_invoker = true);
revoke all on public.ja_shipping from public, anon, authenticated;

-- ---- 13-11. すでにある関数の書き換え（動きは変えずに、上の新しい機能に対応させる）
create or replace function public.rally_config()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.rally_tick();
  return (
    select jsonb_build_object(
      'required', public.rally_required_stamps(),
      'fish_order', to_jsonb(coalesce(s.fish_order, public.rally_default_fish_order())),
      'updated_at', s.updated_at,
      'places_public', coalesce(s.places_public, false),
      'mymap_embed_url', case when coalesce(s.places_public, false) then s.mymap_embed_url end,
      'places_map_link', case when coalesce(s.places_public, false) then m.link end,
      'places_map_version', case when coalesce(s.places_public, false) and m.image is not null
                                 then to_char(m.updated_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS') end,
      'start_date', s.start_date,
      'phase', public.rally_time_phase(),
      'open_at', public.rally_open_at(),
      'close_at', public.rally_close_at(),
      'rally_ongoing', public.rally_time_phase() = 'open',
      'survey_close_at', public.rally_survey_close_at(),
      'survey_open', not public.rally_survey_closed()
    )
    from (select 1) as one
    left join public.rally_settings s on s.id = 1
    left join public.rally_places_map m on m.id = 1
  );
end;
$$;

create or replace function public.submit_survey(
  p_participant_id text,
  p_satisfaction integer,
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
  v_participant text := btrim(coalesce(p_participant_id, ''));
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_prize boolean := coalesce(p_prize_requested, false);
  v_name text := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_postal text := nullif(btrim(coalesce(p_postal_code, '')), '');
  v_address text := nullif(btrim(coalesce(p_address, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_email text := nullif(btrim(coalesce(p_email, '')), '');
  v_workshop text := nullif(btrim(coalesce(p_workshop_participation, '')), '');
  v_privacy_version text := left(nullif(btrim(coalesce(p_privacy_version, '')), ''), 40);
  v_motivation text := nullif(btrim(coalesce(p_motivation, '')), '');
begin
  if public.rally_survey_closed() then
    return 'survey_closed';
  end if;
  if length(v_participant) not between 4 and 64 then
    return 'invalid_participant';
  end if;
  if not public.is_completed(v_participant) then
    return 'not_completed';
  end if;
  if p_satisfaction is null or p_satisfaction not between 1 and 5 then
    return 'invalid_satisfaction';
  end if;
  if length(v_comment) > 2000 then
    return 'invalid_comment';
  end if;
  if length(v_motivation) > 2000 then
    return 'invalid_motivation';
  end if;
  if v_workshop is not null and v_workshop not in ('attended', 'not_attended', 'unsure') then
    return 'invalid_workshop';
  end if;

  if v_prize then
    if v_name is null or length(v_name) > 100 then return 'invalid_name'; end if;
    if v_postal is null or v_postal !~ '^[0-9]{3}-?[0-9]{4}$' then return 'invalid_postal'; end if;
    if v_address is null or length(v_address) > 300 then return 'invalid_address'; end if;
    if v_phone is null or v_phone !~ '^[0-9]{10,11}$' then return 'invalid_phone'; end if;
    -- メールアドレス：半角英数字と記号。「名前@ドメイン」の形で、ドメインに「.」があり、最後の部分は英字2文字以上
    if v_email is null or length(v_email) > 254
       or v_email !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}$'
       or length(split_part(v_email, '@', 1)) > 64
       or split_part(v_email, '@', 1) ~ '^\.|\.$|\.\.' then
      return 'invalid_email';
    end if;
    if not coalesce(p_consent, false) then return 'invalid_consent'; end if;
  end if;

  insert into public.survey_responses (
    participant_id, satisfaction, memorable_spot, comment, prize_requested, workshop_participation,
    visited_new_place, checks_boards, saw_other_notices, motivation
  ) values (
    v_participant, p_satisfaction, null, v_comment, v_prize, v_workshop,
    p_visited_new_place, p_checks_boards, p_saw_other_notices, v_motivation
  )
  on conflict (participant_id) do nothing;

  if not found then
    return 'already_submitted';
  end if;

  -- 景品を希望しない回答では、個人情報を一切保存しない
  if v_prize then
    insert into public.prize_shipping (
      participant_id, recipient_name, postal_code, address, phone, email, consent, privacy_version
    ) values (
      v_participant, v_name, v_postal, v_address, v_phone, v_email, true, v_privacy_version
    );
  end if;

  return 'ok';
end;
$$;

create or replace function public.rally_tick()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_purged timestamptz;
  v_failed timestamptz;
  v_days integer;
  v_deadline date;
begin
  select s.purged_at, s.purge_failed_at, s.pii_erase_days, s.pii_erase_deadline
    into v_purged, v_failed, v_days, v_deadline
    from public.rally_settings s where s.id = 1;
  if not found then
    return;
  end if;
  -- 景品の発送先（個人情報）の自動削除：管理画面の「景品の発送」で設定してあるときだけ動く（設定がなければ、何もしない）。失敗しても、呼び出し元の処理は止めない
  if v_days is not null or v_deadline is not null then
    begin
      perform private.pii_auto_erase();
    exception when others then
      raise warning 'pii_auto_erase: %', sqlerrm;
    end;
  end if;
  if v_purged is not null then
    return;
  end if;
  if now() < public.rally_purge_at() then
    return;
  end if;
  if v_failed is not null and v_failed > now() - interval '10 minutes' then
    return;
  end if;
  begin
    perform public.rally_purge_now();
  exception when others then
    update public.rally_settings set purge_failed_at = now(), purge_error = left(sqlerrm, 500) where id = 1;
  end;
end;
$$;

create or replace function private.admin_audit_merge(p_old jsonb, p_new jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := coalesce(p_old, '{}'::jsonb);
  k text;
  val jsonb;
  f text;
  fv jsonb;
  cur jsonb;
begin
  for k, val in select e.key, e.value from jsonb_each(coalesce(p_new, '{}'::jsonb)) as e loop
    cur := v -> k;
    if k = 'deleted' then
      cur := coalesce(cur, '{}'::jsonb);
      for f, fv in select e.key, e.value from jsonb_each(val) as e loop
        cur := cur || jsonb_build_object(f, coalesce((cur ->> f)::bigint, 0) + (fv #>> '{}')::bigint);
      end loop;
    elsif k = 'settings' then
      cur := coalesce(cur, '{}'::jsonb);
      for f, fv in select e.key, e.value from jsonb_each(val) as e loop
        cur := cur || jsonb_build_object(f, jsonb_build_array(coalesce(cur -> f -> 0, fv -> 0), fv -> 1));
      end loop;
    elsif k in ('reset', 'full_reset', 'exclude', 'unexclude', 'shipped', 'unshipped', 'erased', 'shipping_edit', 'text_cleared') then
      cur := coalesce(cur, '{}'::jsonb) || (val - 'n' - 'ids') || jsonb_build_object(
        'n', coalesce((cur ->> 'n')::bigint, 0) + coalesce((val ->> 'n')::bigint, 0),
        'ids', (select coalesce(jsonb_agg(x.id order by x.pos), '[]'::jsonb)
                from jsonb_array_elements(coalesce(cur -> 'ids', '[]'::jsonb) || coalesce(val -> 'ids', '[]'::jsonb)) with ordinality as x(id, pos)
                where x.pos <= 20));
    elsif k in ('admins_add', 'admins_remove') then
      cur := coalesce(cur, '[]'::jsonb) || val;
    else
      cur := coalesce(cur, '{}'::jsonb) || val;
    end if;
    v := v || jsonb_build_object(k, cur);
  end loop;
  return v;
end;
$$;

create or replace function private.admin_audit_on_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb := '{}'::jsonb;
begin
  begin
    if new.fish_order is distinct from old.fish_order then
      v := v || jsonb_build_object('fish_order', jsonb_build_array(to_jsonb(old.fish_order), to_jsonb(new.fish_order)));
    end if;
    if new.places_public is distinct from old.places_public then
      v := v || jsonb_build_object('places_public', jsonb_build_array(old.places_public, new.places_public));
    end if;
    if new.mymap_embed_url is distinct from old.mymap_embed_url then
      v := v || jsonb_build_object('mymap_embed_url', jsonb_build_array(old.mymap_embed_url, new.mymap_embed_url));
    end if;
    if new.start_date is distinct from old.start_date then
      v := v || jsonb_build_object('start_date', jsonb_build_array(old.start_date, new.start_date));
    end if;
    if new.end_date is distinct from old.end_date then
      v := v || jsonb_build_object('end_date', jsonb_build_array(old.end_date, new.end_date));
    end if;
    if new.survey_end_date is distinct from old.survey_end_date then
      v := v || jsonb_build_object('survey_end_date', jsonb_build_array(old.survey_end_date, new.survey_end_date));
    end if;
    if new.pii_erase_days is distinct from old.pii_erase_days then
      v := v || jsonb_build_object('pii_erase_days', jsonb_build_array(old.pii_erase_days, new.pii_erase_days));
    end if;
    if new.pii_erase_deadline is distinct from old.pii_erase_deadline then
      v := v || jsonb_build_object('pii_erase_deadline', jsonb_build_array(old.pii_erase_deadline, new.pii_erase_deadline));
    end if;
    if v <> '{}'::jsonb then
      perform private.admin_audit_add(jsonb_build_object('settings', v));
    elsif new.updated_at is distinct from old.updated_at then
      perform private.admin_audit_add(jsonb_build_object('saved', jsonb_build_object('fish', true)));
    elsif new.info_updated_at is distinct from old.info_updated_at then
      perform private.admin_audit_add(jsonb_build_object('saved', jsonb_build_object('publish', true)));
    elsif new.prize_policy_updated_at is distinct from old.prize_policy_updated_at then
      perform private.admin_audit_add(jsonb_build_object('saved', jsonb_build_object('prize_policy', true)));
    end if;
    if new.phase_override is distinct from old.phase_override or new.phase_override_until is distinct from old.phase_override_until then
      perform private.admin_audit_add(jsonb_build_object('phase', jsonb_build_object('to', new.phase_override, 'until', new.phase_override_until)));
    end if;
    if new.purged_at is not null and new.purged_at is distinct from old.purged_at then
      perform private.admin_audit_add(jsonb_build_object('purge', coalesce(new.purge_result, '{}'::jsonb)));
    end if;
  exception when others then
    raise warning 'admin_audit_log: %', sqlerrm;
  end;
  return null;
end;
$$;

create or replace function public.admin_log_event(p_event text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kind text;
  a record;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  v_kind := case
    when p_event in ('login', 'visit', 'logout', 'password_change') then 'access'
    when p_event in ('view_shipping', 'csv_shipping', 'csv_survey', 'backup', 'backup_nopii', 'archive_download') then 'data'
  end;
  if v_kind is null then
    raise exception 'invalid event';
  end if;
  if p_event = 'visit' and exists (
    select 1 from public.admin_audit_log l
    where l.actor_id = auth.uid() and l.action in ('login', 'visit') and l.at > now() - interval '1 minute'
  ) then
    return;
  end if;
  if p_event = 'view_shipping' and exists (
    select 1 from public.admin_audit_log l
    where l.actor_id = auth.uid() and l.action = 'view_shipping' and l.at > now() - interval '10 minutes'
  ) then
    return;
  end if;
  select * into a from private.admin_audit_actor();
  insert into public.admin_audit_log (source, kind, action, actor_id, actor_email, device)
  values (a.o_source, v_kind, p_event, a.o_id, a.o_email, a.o_device);
end;
$$;

create or replace function public.sheets_version(p_token text)
returns text
language plpgsql
security definer
set search_path = public, private
as $$
begin
  perform private.assert_sheets_token(p_token);
  begin   -- 管理画面の「システムの状態」に、同期が最後に動いた日時を出すため。書き込めなくても、同期は止めない
    insert into private.sheets_sync_status as t (id, polled_at) values (1, now())
    on conflict (id) do update set polled_at = excluded.polled_at;
  exception when others then
    raise warning 'sheets_sync_status: %', sqlerrm;
  end;
  perform public.rally_tick();   -- 5分ごとに呼ばれるので、誰もサイトを開いていなくても、自動削除の時刻から5分以内に実行される
  return private.sheets_fingerprint();
end;
$$;

create or replace function public.sheets_export(p_token text, p_include_shipping boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
begin
  perform private.assert_sheets_token(p_token);
  begin   -- 管理画面の「システムの状態」に、同期が最後に動いた日時を出すため。書き込めなくても、同期は止めない
    insert into private.sheets_sync_status as t (id, polled_at, exported_at) values (1, now(), now())
    on conflict (id) do update set polled_at = excluded.polled_at, exported_at = excluded.exported_at;
  exception when others then
    raise warning 'sheets_sync_status: %', sqlerrm;
  end;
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

commit;

notify pgrst, 'reload schema';
select '準備ができました。管理画面に、景品の発送・お知らせ・開催結果のまとめ・システムの状態が使えるようになります。' as "結果";
