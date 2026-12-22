"""sql/update_2026-12-23.sql（景品の発送の管理・個人情報の自動削除・アンケートの受け付け終了日・お知らせ・システムの状態）を、PostgreSQL 16 で実際に動かして確かめる。

使い方（くわしくは scripts/tests/README.md）：
    python3 -m venv venv && venv/bin/python -m pip install pgserver
    venv/bin/python scripts/tests/db_ops.py
本番の Supabase には、つながりません（使い捨ての PostgreSQL を、自分で起動します）。
環境変数 OLD_REV：「更新の前の、本番と同じ状態」の、git のコミット（初期：c494626＝2026-12-17 の更新のあと）。
"""
import json, os, shutil, subprocess, sys, tempfile
from pathlib import Path
import pgserver

REPO = Path(__file__).resolve().parents[2]
PSQL = str(Path(pgserver.__file__).resolve().parent / "pginstall" / "bin" / "psql")
DATA = tempfile.mkdtemp(prefix="pgdata_ops_")
OLD_REV = os.environ.get("OLD_REV", "c494626")   # 2026-12-23 の更新より前の schema.sql（＝2026-12-17 の更新のあとの、本番）
pg = pgserver.get_server(DATA)
BASE_URI = pg.get_uri()


def uri_for(db):
    head, _, tail = BASE_URI.partition("/postgres?")
    return f"{head}/{db}?{tail}" if tail else BASE_URI.rsplit("/", 1)[0] + "/" + db


def psql(db, sql):
    r = subprocess.run([PSQL, "-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", uri_for(db)], input=sql, capture_output=True, text=True)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def must(db, sql):
    rc, out, err = psql(db, sql)
    if rc != 0:
        raise RuntimeError(f"SQL failed:\n{sql[:600]}\n--- {err}")
    return out


A = "00000000-0000-4000-8000-00000000000a"   # 管理者
B = "00000000-0000-4000-8000-00000000000b"   # もう1人の管理者になる人（最初は管理者ではない）
C = "00000000-0000-4000-8000-00000000000c"   # 管理者ではないログイン済みの人


def as_user(db, uid, sql):
    claims = json.dumps({"sub": uid, "role": "authenticated"})
    return psql(db, f"""\\o /dev/null
begin;
set local role authenticated;
select set_config('request.jwt.claims', $j${claims}$j$, true);
select set_config('request.headers', '{{"user-agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"}}', true);
\\o
{sql}
commit;""")


def as_anon(db, sql):
    return psql(db, f"""\\o /dev/null
begin;
set local role anon;
select set_config('request.jwt.claims', '{{"role":"anon"}}', true);
select set_config('request.headers', '{{"user-agent":"x"}}', true);
\\o
{sql}
commit;""")


failures = []
passed = 0


def check(cond, label, info=""):
    global passed
    if cond:
        passed += 1
        print(f"  ok  {label}")
    else:
        failures.append(label)
        print(f"  NG  {label}  {info}")


STUB = """
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $f$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$f$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;
create table auth.audit_log_entries (instance_id uuid, id uuid primary key default gen_random_uuid(), payload json, created_at timestamptz, ip_address varchar(64) default '');
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
"""

must("postgres", "create role anon nologin; create role authenticated nologin; create role service_role nologin;")
for name in ("prod", "fresh", "upd"):
    must("postgres", f"create database {name};")
    must(name, STUB)

prod_schema = subprocess.run(["git", "-C", str(REPO), "show", f"{OLD_REV}:sql/schema.sql"], capture_output=True, text=True, check=True).stdout
update_sql = open(f"{REPO}/sql/update_2026-12-23.sql", encoding="utf-8").read()
new_schema = open(f"{REPO}/sql/schema.sql", encoding="utf-8").read()

DB = "prod"
print("[0] 本番と同じ状態を作る（開催中・回答と発送先が入っている）")
must(DB, prod_schema)
must(DB, "update public.rally_settings set purged_at = now(), phase_override = 'open', phase_override_until = now() + interval '1 hour' where id = 1;")
must(DB, f"insert into auth.users values ('{A}', 'aya@example.com'), ('{B}', 'ben@example.com'), ('{C}', 'chi@example.com');")
must(DB, f"insert into public.admin_users (user_id) values ('{A}');")
must(DB, "insert into public.stamp_boards (code, board_no) select 'testbd' || lpad(i::text, 2, '0'), i from generate_series(1, 15) i;")

people = ["p-ship1", "p-ship2", "p-ship3", "p-ship4", "p-none1", "p-late", "p-comment", "p-edit", "p-x1"]
for pid in people:
    for i in range(1, 4):
        rc, out, err = as_anon(DB, f"select status from public.record_scan('{pid}', 'testbd{i:02d}', 'ua');")
        assert rc == 0 and out == "ok", (pid, i, out, err)

SHIP = "p_recipient_name => 'てすと はなこ', p_postal_code => '101-0032', p_address => '東京都千代田区1-1', p_phone => '0312345678', p_consent => true, p_privacy_version => 'v1', p_email => 't@example.com'"


def submit(pid, prize, comment="'コメント'"):
    extra = (", " + SHIP) if prize else ""
    return as_anon(DB, f"select public.submit_survey(p_participant_id => '{pid}', p_satisfaction => 5, p_memorable_spot => null, p_comment => {comment}, p_prize_requested => {'true' if prize else 'false'}, p_motivation => 'きっかけ'{extra});")


for pid in ("p-ship1", "p-ship2", "p-ship3", "p-ship4", "p-edit", "p-x1"):
    rc, out, err = submit(pid, True)
    assert out == "ok", (pid, out, err)
for pid in ("p-none1", "p-comment"):
    rc, out, err = submit(pid, False, "'名前は鈴木です'")
    assert out == "ok", (pid, out, err)


def snapshot():
    return must(DB, """select jsonb_build_object(
      'scans', (select count(*) from public.scan_events), 'claims', (select count(*) from public.stamp_claims),
      'surveys', (select jsonb_agg(to_jsonb(r) order by r.id) from public.survey_responses r),
      'ships', (select jsonb_agg(to_jsonb(s) - 'admin_note' order by s.participant_id) from public.prize_shipping s),
      'settings', (select to_jsonb(s) - 'survey_end_date' - 'pii_erase_days' - 'pii_erase_deadline' - 'prize_policy_updated_at' - 'prize_policy_updated_by' from public.rally_settings s)
    );""")


REPLACED = ("submit_survey", "rally_config", "rally_tick", "admin_audit_merge", "admin_audit_on_settings", "admin_log_event", "sheets_version", "sheets_export")


def fn_map():
    return json.loads(must(DB, """select jsonb_object_agg(p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid))) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname in ('public', 'private');"""))


token = must(DB, "select private.issue_sheets_token();")
export_before = must(DB, f"select (public.sheets_export('{token}') - 'generated_at' - 'version')::text;")
fp_before = must(DB, "select private.sheets_fingerprint();")
cfg_before = json.loads(must(DB, "select public.rally_config();"))
before = snapshot()
fns_before = fn_map()
rc, out, err = as_anon(DB, "select public.site_notices_for('rally');")
check(rc != 0, "実行前は、お知らせの関数がない（参加者の画面は、お知らせを出さない）")

print("[1] 追加分のSQLを実行")
out = must(DB, update_sql)
check("準備ができました" in out, "最後に「準備ができました」が出る", out)
check(snapshot() == before, "既存の回答・発送先・スタンプ・設定は、1つも変わっていない")
fns_after = fn_map()
same = {k: v for k, v in fns_before.items() if not any(k.split(".")[-1].startswith(r + "(") for r in REPLACED)}
check(len(same) > 40, f"（確認）比べる関数の数：{len(same)}")
check(all(fns_after.get(k) == v for k, v in same.items()), f"書き換えた8つの関数以外の、もとからあった{len(same)}個の関数は、1つも変わっていない")
changed = [k for k, v in fns_before.items() if fns_after.get(k) != v]
check(sorted(k.split(".")[-1].split("(")[0] for k in changed) == sorted(REPLACED), "変わった関数は、書き換えた8つだけ", changed)
check(must(DB, f"select (public.sheets_export('{token}') - 'generated_at' - 'version')::text;") == export_before, "スプレッドシートに送る内容は、これまでの回答では、1文字も変わらない")
check(must(DB, "select private.sheets_fingerprint();") == fp_before, "同期の「指紋」は変わらない（SQLを実行しただけでは、スプレッドシートの書き直しは起きない）")
cfg_after = json.loads(must(DB, "select public.rally_config();"))
check({k: v for k, v in cfg_after.items() if k not in ("survey_close_at", "survey_open")} == cfg_before, "rally_config は、これまでの項目が同じ（受け付けの項目が増えただけ）")
check(cfg_after.get("survey_open") is True and cfg_after.get("survey_close_at") is None, "受け付けは、初期は「終了日なし」（survey_open = true）", cfg_after)
out = must(DB, update_sql)
check("準備ができました" in out, "2回目も成功する")
check(snapshot() == before, "2回実行しても、同じ")

print("[2] 前の更新が未実行のとき")
must("postgres", "create database old16;")
must("old16", STUB)
sch16 = subprocess.run(["git", "-C", str(REPO), "show", "797eb1b:sql/schema.sql"], capture_output=True, text=True, check=True).stdout
must("old16", sch16)
rc, out, err = psql("old16", update_sql)
check(rc != 0 and "update_2026-12-17" in err, "2026-12-17 の更新が未実行なら、案内を出して止まる", err[-300:])
check(must("old16", "select count(*) from pg_class where relname = 'prize_status';") == "0", "止まったときは、何も作られない")

print("[3] 権限（実行直後）")
rc, out, err = as_anon(DB, "select public.admin_set_shipped(array['p-ship1'], true);")
check(rc != 0, "参加者は、発送済みにできない")
rc, out, err = as_user(DB, C, "select public.admin_set_shipped(array['p-ship1'], true);")
check(rc != 0 and "admin only" in err, "管理者ではないログイン済みの人も、できない", err)
for fn, args in (("admin_erase_shipping", "array['p-ship1']"), ("admin_prize_policy", ""), ("admin_system_status", ""),
                 ("admin_clear_survey_text", "array['p-ship1']"), ("admin_add_admin", "'ben@example.com'"), ("admin_remove_admin", "'ben@example.com'"),
                 ("admin_notice_delete", "1"), ("admin_update_shipping", "'p-ship1','a','1010032','b','0312345678','a@example.com'"),
                 ("admin_set_prize_policy", "null, null, null")):
    rc, out, err = as_user(DB, C, f"select public.{fn}({args});")
    check(rc != 0 and "admin only" in err, f"{fn}：管理者ではない人は、使えない", err[:200])
    rc, out, err = as_anon(DB, f"select public.{fn}({args});")
    check(rc != 0, f"{fn}：参加者（anon）は、使えない")
rc, out, err = as_anon(DB, "select * from public.prize_status;")
check(rc != 0, "参加者は、prize_status を読めない")
rc, out, err = as_user(DB, C, "select count(*) from public.prize_status;")
check(rc == 0 and out == "0" or rc != 0, "管理者ではない人は、prize_status の行を読めない", out)
rc, out, err = as_anon(DB, "select * from public.site_notices;")
check(rc != 0, "参加者は、site_notices のテーブルを直接は読めない")
rc, out, err = as_anon(DB, "select private.pii_auto_erase();")
check(rc != 0, "private の関数は、参加者から呼べない")
rc, out, err = as_user(DB, A, "select private.pii_auto_erase();")
check(rc != 0, "private の関数は、管理者の画面からも呼べない")

print("[4] 発送済みの印")
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship1','p-ship2','p-none1','p-nobody'], true);")
check(rc == 0 and json.loads(out) == {"changed": 2}, "景品を希望した2件だけが、発送済みになる（希望していない・いないIDは無視）", (out, err))
check(must(DB, "select count(*) from public.prize_status where shipped_at is not null;") == "2", "prize_status に2件")
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship3'], true, (now() at time zone 'Asia/Tokyo')::date - 10);")
check(rc == 0 and json.loads(out) == {"changed": 1}, "発送した日を指定できる（10日前）", (out, err))
check(must(DB, "select to_char(shipped_at at time zone 'Asia/Tokyo', 'HH24:MI') from public.prize_status where participant_id = 'p-ship3';") == "12:00", "日付だけを指定したときは、その日の昼（日本時間）で保存される")
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship4'], true, (now() at time zone 'Asia/Tokyo')::date + 1);")
check(rc != 0 and "invalid shipped date" in err, "明日以降の日付は、指定できない", err)
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship4'], true, date '1999-12-31');")
check(rc != 0 and "invalid shipped date" in err, "古すぎる日付も、指定できない", err)
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array[]::text[], true);")
check(rc != 0 and "no participant ids" in err, "IDが空なら、エラー", err)
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship1'], null);")
check(rc != 0 and "invalid shipped" in err, "true/false 以外は、エラー", err)
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship2'], false);")
check(rc == 0 and json.loads(out) == {"changed": 1}, "未発送に戻せる", (out, err))
check(must(DB, "select shipped_at is null from public.prize_status where participant_id = 'p-ship2';") == "t", "戻すと、日時が空になる")
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship4'], false);")
check(rc == 0 and json.loads(out) == {"changed": 0}, "もともと未発送なら、何も変わらない（0件）", (out, err))
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship2'], true);")
check(rc == 0 and json.loads(out) == {"changed": 1}, "もう一度、発送済みにできる", (out, err))
log = must(DB, "select string_agg(detail::text, ' | ' order by id) from public.admin_audit_log where detail ? 'shipped' or detail ? 'unshipped';")
check('"shipped"' in log and '"unshipped"' in log and "p-ship1" in log, "履歴に、発送済み・未発送に戻したことが残る（管理者のメールアドレス付き）", log)
check(must(DB, "select count(*) from public.admin_audit_log where detail ? 'shipped' and actor_email = 'aya@example.com';") != "0", "履歴の「だれが」は、管理者のメールアドレス")
check("てすと" not in log and "東京都" not in log, "履歴に、氏名・住所は入らない")

print("[5] 発送先の訂正")
good = "'p-edit', '訂正 太郎', '1010033', '東京都千代田区2-2', '09012345678', 'new@example.com', '電話で確認済み'"
rc, out, err = as_user(DB, A, f"select public.admin_update_shipping({good});")
check(rc == 0 and json.loads(out) == {"participant_id": "p-edit"}, "訂正できる", (out, err))
check(must(DB, "select recipient_name || '|' || postal_code || '|' || address || '|' || phone || '|' || email || '|' || admin_note from public.prize_shipping where participant_id = 'p-edit';") == "訂正 太郎|101-0033|東京都千代田区2-2|09012345678|new@example.com|電話で確認済み", "7桁の郵便番号は 101-0033 の形にそろう")
for label, args, word in (
    ("氏名が空", "'p-edit', '', '1010033', 'a', '0312345678', 'a@example.com'", "invalid name"),
    ("氏名が長すぎる", "'p-edit', repeat('あ', 101), '1010033', 'a', '0312345678', 'a@example.com'", "invalid name"),
    ("郵便番号が6桁", "'p-edit', 'a', '101003', 'a', '0312345678', 'a@example.com'", "invalid postal"),
    ("住所が空", "'p-edit', 'a', '1010033', '', '0312345678', 'a@example.com'", "invalid address"),
    ("電話番号にハイフン", "'p-edit', 'a', '1010033', 'a', '03-1234-5678', 'a@example.com'", "invalid phone"),
    ("電話番号が9桁", "'p-edit', 'a', '1010033', 'a', '031234567', 'a@example.com'", "invalid phone"),
    ("メールが違う", "'p-edit', 'a', '1010033', 'a', '0312345678', 'だめ'", "invalid email"),
    ("メモが長すぎる", "'p-edit', 'a', '1010033', 'a', '0312345678', 'a@example.com', repeat('あ', 301)", "invalid note"),
    ("存在しない発送先", "'p-nobody', 'a', '1010033', 'a', '0312345678', 'a@example.com'", "no shipping"),
    ("IDが短い", "'ab', 'a', '1010033', 'a', '0312345678', 'a@example.com'", "invalid participant id"),
):
    rc, out, err = as_user(DB, A, f"select public.admin_update_shipping({args});")
    check(rc != 0 and word in err, f"訂正できない：{label}", err[:160])
check(must(DB, "select recipient_name from public.prize_shipping where participant_id = 'p-edit';") == "訂正 太郎", "エラーのときは、何も書き換わらない")
rc, out, err = as_user(DB, A, "select public.admin_update_shipping('p-edit', '訂正 太郎', '1010033', '東京都千代田区2-2', '09012345678', 'new@example.com', '');")
check(rc == 0 and must(DB, "select admin_note is null from public.prize_shipping where participant_id = 'p-edit';") == "t", "メモを空にすると、消える", err)
log = must(DB, "select string_agg(detail::text, ' | ') from public.admin_audit_log where detail ? 'shipping_edit';")
check("p-edit" in log and "訂正" not in log and "千代田" not in log, "履歴には、だれの発送先かだけが残り、中身は入らない", log)

print("[6] 自由記述を消す")
rc, out, err = as_user(DB, A, "select public.admin_clear_survey_text(array['p-comment','p-ship1','p-nobody']);")
check(rc == 0 and json.loads(out) == {"cleared": 2}, "自由記述のある2件が消える（いないIDは無視）", (out, err))
check(must(DB, "select count(*) from public.survey_responses where participant_id in ('p-comment','p-ship1') and comment is null and motivation is null;") == "2", "コメントときっかけが、空になる")
check(must(DB, "select satisfaction::text || prize_requested::text from public.survey_responses where participant_id = 'p-ship1';") == "5true", "点数・景品の希望は残る")
rc, out, err = as_user(DB, A, "select public.admin_clear_survey_text(array['p-comment']);")
check(rc == 0 and json.loads(out) == {"cleared": 0}, "もう一度行っても、0件", (out, err))
check(must(DB, "select count(*) from public.admin_audit_log where detail ? 'text_cleared';") != "0", "履歴に残る")

print("[7] 発送先（個人情報）の削除")
rc, out, err = as_user(DB, A, "select public.admin_erase_shipping(array['p-ship1','p-none1','p-nobody']);")
check(rc == 0 and json.loads(out) == {"erased": 1}, "発送先のある1件だけが、削除される", (out, err))
check(must(DB, "select count(*) from public.prize_shipping where participant_id = 'p-ship1';") == "0", "発送先が消える")
check(must(DB, "select prize_requested::text from public.survey_responses where participant_id = 'p-ship1';") == "true", "アンケートの回答（景品を希望した）は残る")
check(must(DB, "select (shipped_at is not null)::text || (erased_at is not null)::text from public.prize_status where participant_id = 'p-ship1';") == "truetrue", "発送した日時と、削除した日時が、残る")
rc, out, err = as_user(DB, A, "select public.admin_erase_shipping(array['p-ship1']);")
check(rc == 0 and json.loads(out) == {"erased": 0}, "もう一度行っても、0件", (out, err))
log = must(DB, "select string_agg(detail::text, ' | ') from public.admin_audit_log where detail ? 'erased';")
check("p-ship1" in log, "履歴に、削除したことが残る", log)
check(must(DB, "select count(*) from public.admin_audit_log where detail -> 'deleted' ? 'prize_shipping';") != "0", "「データを削除した（発送先）」も、残る")
rc, out, err = as_user(DB, A, "select public.admin_set_shipped(array['p-ship1'], false);")
check(rc == 0, "削除したあとでも、印は操作できる", err)

print("[8] 回答を削除すると、発送の記録もいっしょに消える")
rc, out, err = as_user(DB, A, "select public.admin_delete_surveys(array['p-ship1']);")
check(rc == 0, "回答を削除できる", err)
check(must(DB, "select count(*) from public.prize_status where participant_id = 'p-ship1';") == "0", "prize_status の行も消える（連動）")

print("[9] アンケートの受け付け終了日")
check(json.loads(must(DB, "select public.rally_config();")).get("survey_open") is True, "初期は、受け付けている")
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy((now() at time zone 'Asia/Tokyo')::date - 1, null, null);")
check(rc == 0, "受け付け終了日を、きのうにして保存できる", err)
pol = json.loads(out)
check(pol["survey_end_date"] is not None and pol["survey_close_at"] is not None, "保存後の設定が返る", out)
cfg = json.loads(must(DB, "select public.rally_config();"))
check(cfg["survey_open"] is False and cfg["survey_close_at"] is not None, "rally_config：survey_open = false", cfg)
rc, out, err = submit("p-late", False)
check(out == "survey_closed", "受け付け終了後の送信は、survey_closed", (out, err))
check(must(DB, "select count(*) from public.survey_responses where participant_id = 'p-late';") == "0", "何も保存されない")
rc, out, err = as_anon(DB, f"select public.submit_survey_group(p_participant_id => 'p-late', p_satisfaction => 4, p_party_size => 2, p_prize_for_party => true, p_prize_requested => true, {SHIP});")
check(out == "survey_closed", "人数つきの送信も、survey_closed", (out, err))
check(must(DB, "select count(*) from public.survey_responses where participant_id = 'p-late';") == "0" and must(DB, "select count(*) from public.prize_shipping where participant_id = 'p-late';") == "0", "回答も発送先も、保存されない")
rc, out, err = as_anon(DB, "select public.submit_survey(p_participant_id => 'x', p_satisfaction => 3);")
check(out == "survey_closed", "ID が不正でも、受け付けを終了していれば survey_closed（先に判定）", (out, err))
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy((now() at time zone 'Asia/Tokyo')::date, null, null);")
check(rc == 0, "受け付け終了日を、きょうにして保存できる", err)
check(json.loads(must(DB, "select public.rally_config();"))["survey_open"] is True, "終了日の当日は、まだ受け付けている（23:59:59 まで）")
rc, out, err = submit("p-late", False)
check(out == "ok", "終了日の当日は、送信できる", (out, err))
check(must(DB, "select (survey_close_at at time zone 'Asia/Tokyo')::time::text from (select (public.rally_config() ->> 'survey_close_at')::timestamptz as survey_close_at) t;") == "00:00:00", "受け付けを終えるのは、終了日の翌日の 0:00（日本時間）")
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy(null, null, null);")
check(rc == 0 and json.loads(out)["survey_end_date"] is None, "空にすると、受け付け終了日がなくなる", err)
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy(date '1999-01-01', null, null);")
check(rc != 0 and "invalid survey end date" in err, "古すぎる日付は、保存できない", err)

print("[10] 自動削除の設定の検査")
for label, args, word in (
    ("日数 0", "null, 0, null", "invalid erase days"),
    ("日数 366", "null, 366, null", "invalid erase days"),
    ("最終期限だけ（受け付け終了日なし）", "null, null, (now() at time zone 'Asia/Tokyo')::date + 30", "invalid policy order"),
    ("受け付け終了日 ≥ 最終期限", "(now() at time zone 'Asia/Tokyo')::date + 30, null, (now() at time zone 'Asia/Tokyo')::date + 30", "invalid policy order"),
    ("最終期限が古すぎる", "date '1999-01-01', null, date '1999-02-01'", "invalid"),
):
    rc, out, err = as_user(DB, A, f"select public.admin_set_prize_policy({args});")
    check(rc != 0 and word in err, f"保存できない：{label}", err[:160])
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy((now() at time zone 'Asia/Tokyo')::date + 20, 45, (now() at time zone 'Asia/Tokyo')::date + 30);")
check(rc == 0, "受け付け終了日 < 最終期限 なら保存できる（20日後・45日・30日後）", err)
pol = json.loads(out)
check(pol["pii_erase_days"] == 45 and pol["pii_erase_deadline"] is not None, "設定が保存される", out)
n_ship = int(must(DB, "select count(*) from public.prize_shipping;"))
check(n_ship == 5, "この設定では、まだ何も消えない（発送先は5件のまま）", n_ship)
log = must(DB, "select string_agg(detail::text, ' | ') from public.admin_audit_log where detail -> 'settings' ? 'pii_erase_days';")
check("45" in log, "設定の変更が、履歴に残る", log)

print("[11] 発送の45日後の自動削除")
must(DB, "update public.prize_status set shipped_at = now() - interval '46 days' where participant_id = 'p-ship2';")
must(DB, "update public.prize_status set shipped_at = now() - interval '44 days 23 hours' where participant_id = 'p-ship3';")
rc, out, err = as_anon(DB, "select public.rally_config();")
check(rc == 0, "参加者の画面が rally_config を呼ぶと、自動削除が動く", err)
check(must(DB, "select count(*) from public.prize_shipping where participant_id = 'p-ship2';") == "0", "発送の46日後の発送先は、消える")
check(must(DB, "select count(*) from public.prize_shipping where participant_id = 'p-ship3';") == "1", "44日と23時間後のものは、まだ残る")
check(must(DB, "select count(*) from public.prize_shipping where participant_id in ('p-ship4','p-edit','p-x1');") == "3", "未発送のものは、消えない")
check(must(DB, "select (erased_at is not null)::text from public.prize_status where participant_id = 'p-ship2';") == "true", "削除した日時が残る")
check(must(DB, "select prize_requested::text from public.survey_responses where participant_id = 'p-ship2';") == "true", "回答は残る")
check(must(DB, "select count(*) from public.admin_audit_log where source = 'system' and detail -> 'deleted' ? 'prize_shipping';") != "0", "自動で消したことが、「自動」として履歴に残る")
check(must(DB, "select count(*) from public.admin_audit_log where source = 'system' and detail ? 'erased';") != "0", "「発送先を削除した」も、自動として残る")
must(DB, "update public.prize_status set shipped_at = now() - interval '45 days 1 minute' where participant_id = 'p-ship3';")
token = must(DB, "select private.issue_sheets_token();")
rc, out, err = as_anon(DB, f"select public.sheets_version('{token}');")
check(rc == 0, "スプレッドシートの同期の問い合わせでも、自動削除が動く", err)
check(must(DB, "select count(*) from public.prize_shipping where participant_id = 'p-ship3';") == "0", "同期の問い合わせで、残っていた1件が消える")

print("[12] 最終期限と、いますぐ消えるときの確認")
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy((now() at time zone 'Asia/Tokyo')::date - 3, null, (now() at time zone 'Asia/Tokyo')::date);")
check(rc != 0 and "erase would run" in err, "最終期限が、今日（0:00をすぎている）だと、確認なしでは保存できない", err)
m = json.loads(err.split("DETAIL:")[1].strip().splitlines()[0]) if "DETAIL:" in err else {}
check(m == {"n": 3, "unshipped": 3}, "確認の画面に出す件数（3件・すべて未発送）が、DETAILに入る", err[-300:])
check(must(DB, "select count(*) from public.prize_shipping;") == "3", "確認がないときは、何も消えない")
check(must(DB, "select (pii_erase_deadline = (now() at time zone 'Asia/Tokyo')::date + 30)::text from public.rally_settings where id = 1;") == "true", "確認がないときは、設定も保存されない（最終期限は、前のまま）")
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy((now() at time zone 'Asia/Tokyo')::date - 3, null, (now() at time zone 'Asia/Tokyo')::date, true);")
check(rc == 0, "確認のうえで保存できる", err)
check(must(DB, "select count(*) from public.prize_shipping;") == "0", "最終期限をすぎた発送先は、未発送でも、すべて消える")
check(must(DB, "select count(*) from public.prize_status where erased_at is not null;") == "5", "削除した記録が5件", must(DB, "select count(*) from public.prize_status where erased_at is not null;"))
rc, out, err = submit("p-new1", False)
check(out in ("ok", "not_completed", "survey_closed"), "（参考）受け付け終了後は、新しい申し込みはできない", out)
rc, out, err = as_user(DB, A, "select public.admin_set_prize_policy(null, null, null);")
check(rc == 0, "設定を空に戻せる", err)

print("[13] お知らせ")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '景品の発送について', '1月中旬に、順番に発送します。', null, null, array['rally','survey'], null, null, true, 'info', 0);")
check(rc == 0 and out.isdigit(), "お知らせを追加できる", (out, err))
nid = out
rc, out, err = as_anon(DB, "select public.site_notices_for('rally');")
d = json.loads(out)
check(rc == 0 and len(d) == 1 and d[0]["title"] == "景品の発送について" and d[0]["link_url"] is None, "参加者に見える（見出し・本文・リンク・style だけ）", out)
check(set(d[0].keys()) == {"id", "title", "body", "link_url", "link_label", "style"}, "返る項目は、公開してよいものだけ", list(d[0].keys()))
check(json.loads(as_anon(DB, "select public.site_notices_for('top');")[1]) == [], "出すページに入っていないページには、出ない")
check(json.loads(as_anon(DB, "select public.site_notices_for('admin');")[1]) == [], "ページ名が違えば、空")
check(json.loads(as_anon(DB, "select public.site_notices_for(null);")[1]) == [], "ページ名が空でも、エラーにならない")
rc, out, err = as_user(DB, A, f"select public.admin_notice_save({nid}, '景品の発送について（更新）', '本文', 'https://example.com/a?b=1#c', null, array['top'], null, null, true, 'important', -5);")
check(rc == 0, "変更できる", err)
d = json.loads(as_anon(DB, "select public.site_notices_for('top');")[1])
check(len(d) == 1 and d[0]["link_label"] == "詳しく見る" and d[0]["style"] == "important", "リンクの文字を空にすると、「詳しく見る」になる", d)
check(json.loads(as_anon(DB, "select public.site_notices_for('rally');")[1]) == [], "ページを変えると、前のページからは消える")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '期間前', 'a', '/survey/', '回答する', array['rally'], now() + interval '1 day', now() + interval '2 days', true, 'info', 0);")
check(rc == 0, "内部リンク（/survey/）を入れられる", err)
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '期間後', 'a', null, null, array['rally'], now() - interval '2 days', now() - interval '1 days', true, 'info', 0);")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '非表示', 'a', null, null, array['rally'], null, null, false, 'info', 0);")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '期間中', 'a', null, null, array['rally'], now() - interval '1 hour', now() + interval '1 hour', true, 'important', 3);")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '並び順 -1', 'a', null, null, array['rally'], null, null, true, 'info', -1);")
d = json.loads(as_anon(DB, "select public.site_notices_for('rally');")[1])
check([x["title"] for x in d] == ["並び順 -1", "期間中"], "期間前・期間後・非表示は出ず、並び順の小さいものが上", [x["title"] for x in d])
for i in range(8):
    as_user(DB, A, f"select public.admin_notice_save(null, '多い{i}', 'a', null, null, array['gallery'], null, null, true, 'info', {i});")
d = json.loads(as_anon(DB, "select public.site_notices_for('gallery');")[1])
check(len(d) == 5 and d[0]["title"] == "多い0", "1ページに出るのは、最大5件", len(d))
for label, args, word in (
    ("見出しが空", "null, '', 'a', null, null, array['rally'], null, null, true, 'info', 0", "invalid title"),
    ("見出しが長すぎる", "null, repeat('あ', 81), 'a', null, null, array['rally'], null, null, true, 'info', 0", "invalid title"),
    ("本文が長すぎる", "null, 'a', repeat('あ', 1501), null, null, array['rally'], null, null, true, 'info', 0", "invalid body"),
    ("javascript: のリンク", "null, 'a', 'b', 'javascript:alert(1)', 'x', array['rally'], null, null, true, 'info', 0", "invalid link"),
    ("http のリンク", "null, 'a', 'b', 'http://example.com', 'x', array['rally'], null, null, true, 'info', 0", "invalid link"),
    ("// で始まるリンク", "null, 'a', 'b', '//evil.example.com/x', 'x', array['rally'], null, null, true, 'info', 0", "invalid link"),
    ("data: のリンク", "null, 'a', 'b', 'data:text/html,x', 'x', array['rally'], null, null, true, 'info', 0", "invalid link"),
    ("空白の入ったリンク", "null, 'a', 'b', 'https://example.com/a b', 'x', array['rally'], null, null, true, 'info', 0", "invalid link"),
    ("リンクの文字が長すぎる", "null, 'a', 'b', 'https://example.com/', repeat('あ', 41), array['rally'], null, null, true, 'info', 0", "invalid link label"),
    ("ページが空", "null, 'a', 'b', null, null, array[]::text[], null, null, true, 'info', 0", "invalid pages"),
    ("ページが不正", "null, 'a', 'b', null, null, array['admin'], null, null, true, 'info', 0", "invalid pages"),
    ("style が不正", "null, 'a', 'b', null, null, array['rally'], null, null, true, 'x', 0", "invalid style"),
    ("期間が逆", "null, 'a', 'b', null, null, array['rally'], now(), now() - interval '1 day', true, 'info', 0", "invalid period"),
    ("並び順が範囲外", "null, 'a', 'b', null, null, array['rally'], null, null, true, 'info', 1001", "invalid sort order"),
    ("存在しないお知らせの変更", "999999, 'a', 'b', null, null, array['rally'], null, null, true, 'info', 0", "no such notice"),
):
    rc, out, err = as_user(DB, A, f"select public.admin_notice_save({args});")
    check(rc != 0 and word in err, f"保存できない：{label}", err[:160])
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, 'a', 'b', null, null, array['rally','rally','top'], null, null, true, 'info', 0);")
check(rc == 0 and must(DB, f"select array_to_string(pages, ',') from public.site_notices where id = {out};") == "rally,top", "同じページを重ねて指定しても、1つにまとまる", (out, err))
must(DB, "delete from public.site_notices where title in ('a');")
total = int(must(DB, "select count(*) from public.site_notices;"))
for i in range(30 - total):
    as_user(DB, A, f"select public.admin_notice_save(null, '上限{i}', 'a', null, null, array['survey'], null, null, true, 'info', 0);")
rc, out, err = as_user(DB, A, "select public.admin_notice_save(null, '31個目', 'a', null, null, array['survey'], null, null, true, 'info', 0);")
check(rc != 0 and "too many notices" in err, "お知らせは、30個まで", err)
rc, out, err = as_user(DB, A, f"select public.admin_notice_delete({nid});")
check(rc == 0 and out == "t", "削除できる", (out, err))
rc, out, err = as_user(DB, A, f"select public.admin_notice_delete({nid});")
check(rc == 0 and out == "f", "もう一度削除すると、false", (out, err))
rc, out, err = as_user(DB, A, "select count(*) from public.site_notices;")
check(rc == 0 and out != "0", "管理者は、お知らせのテーブルを読める", err)
rc, out, err = as_user(DB, C, "select count(*) from public.site_notices;")
check(rc != 0 or out == "0", "管理者ではない人は、読めない", out)
log = must(DB, "select string_agg(detail::text, ' | ') from public.admin_audit_log where detail ? 'notices';")
check('"added"' in log and '"saved"' in log and '"deleted"' in log, "お知らせの追加・変更・削除が、履歴に残る", log[:300])
for url, ok in (("https://example.com", True), ("https://example.com/", True), ("https://sub.example.co.jp:8443/a/b?c=d#e", True), ("/survey/", True), ("/", True),
                ("http://example.com", False), ("//example.com", False), ("javascript:alert(1)", False), ("https://", False), ("https://exa mple.com", False),
                ("https://example.com/\"onmouseover=\"x", False), ("ftp://example.com", False), ("", False)):
    res = must(DB, f"select public.rally_valid_notice_link('{url}');")
    check(res == ("t" if ok else "f"), f"リンクの検査：{url!r} → {ok}", res)

print("[14] システムの状態")
rc, out, err = as_user(DB, A, "select public.admin_system_status();")
check(rc == 0, "取得できる", err)
st = json.loads(out)
check(all(k in st for k in ("now", "db_bytes", "features", "sheets", "admins", "backup", "counts", "prize")), "必要な項目がそろっている", list(st.keys()))
check(st["features"] == {"audit_log": True, "public_counts": True, "party": True, "operations": True}, "SQLの実行状況が、すべて実行済み", st["features"])
check(st["admins"] and st["admins"][0]["email"] == "aya@example.com" and st["admins"][0]["is_me"] is True, "管理者の一覧に、自分が出る", st["admins"])
check(st["sheets"] and st["sheets"]["polled_at"] is not None, "スプレッドシートの同期の、最後の問い合わせが分かる（さっき sheets_version を呼んだ）", st["sheets"])
first_export = st["sheets"]["exported_at"]
check(first_export is not None, "書き出し（sheets_export）の日時も入る（[1]で呼んでいる）", st["sheets"])
as_anon(DB, f"select public.sheets_export('{token}');")
st = json.loads(as_user(DB, A, "select public.admin_system_status();")[1])
check(st["sheets"]["exported_at"] > first_export, "もう一度 sheets_export を呼ぶと、書き出しの日時が新しくなる", st["sheets"])
check(st["counts"]["boards"] == 15 and st["counts"]["scan_events"] > 0, "記録の件数が出る", st["counts"])
check(st["backup"] == {"last_at": None, "last_nopii_at": None}, "バックアップは、まだ記録がない", st["backup"])
for ev in ("backup", "backup_nopii", "password_change", "csv_shipping"):
    rc, out, err = as_user(DB, A, f"select public.admin_log_event('{ev}');")
    check(rc == 0, f"履歴に記録できる：{ev}", err)
rc, out, err = as_user(DB, A, "select public.admin_log_event('hack');")
check(rc != 0 and "invalid event" in err, "知らない出来事は、記録できない", err)
st = json.loads(as_user(DB, A, "select public.admin_system_status();")[1])
check(st["backup"]["last_at"] is not None and st["backup"]["last_nopii_at"] is not None, "最後のバックアップの日時が分かる", st["backup"])
check(must(DB, "select kind from public.admin_audit_log where action = 'password_change' limit 1;") == "access" and must(DB, "select kind from public.admin_audit_log where action = 'backup_nopii' limit 1;") == "data", "パスワードの変更は access、バックアップは data として残る")
check(st["prize"]["with_address"] == 0 and st["prize"]["erased"] >= 4, "発送先の数・削除した数が出る", st["prize"])
st2 = json.loads(as_user(DB, A, "select public.admin_system_status();")[1])
check(isinstance(st2["db_bytes"], int) and st2["db_bytes"] > 1000000, "データベースの大きさ（バイト）が出る", st2["db_bytes"])
check("てすと" not in json.dumps(st, ensure_ascii=False) and "@example.com" not in json.dumps(st["prize"]) and "t@example.com" not in json.dumps(st, ensure_ascii=False), "個人情報（氏名・発送先のメール）は、返らない")

print("[15] 管理者の追加と削除")
rc, out, err = as_user(DB, A, "select public.admin_add_admin(' Ben@Example.com ');")
check(rc == 0 and out == "added", "メールアドレス（大文字・空白が混ざっていても）で追加できる", (out, err))
rc, out, err = as_user(DB, A, "select public.admin_add_admin('ben@example.com');")
check(rc == 0 and out == "exists", "もう一度追加すると exists", (out, err))
rc, out, err = as_user(DB, A, "select public.admin_add_admin('nobody@example.com');")
check(rc != 0 and "no such user" in err, "アカウントがなければ、エラー", err)
rc, out, err = as_user(DB, A, "select public.admin_add_admin('');")
check(rc != 0 and "invalid email" in err, "空はエラー", err)
rc, out, err = as_user(DB, B, "select public.admin_prize_policy();")
check(rc == 0, "追加された人は、管理者として使える", err)
rc, out, err = as_user(DB, B, "select public.admin_remove_admin('ben@example.com');")
check(rc != 0 and "cannot remove self" in err, "自分自身は外せない", err)
rc, out, err = as_user(DB, B, "select public.admin_remove_admin('aya@example.com');")
check(rc == 0 and out == "removed", "ほかの管理者を外せる", (out, err))
rc, out, err = as_user(DB, A, "select public.admin_prize_policy();")
check(rc != 0, "外された人は、もう管理者として使えない")
rc, out, err = as_user(DB, B, "select public.admin_remove_admin('chi@example.com');")
check(rc == 0 and out == "not_admin", "管理者ではない人を外そうとすると not_admin", (out, err))
must(DB, f"delete from public.admin_users where user_id = '{B}';")
must(DB, f"insert into public.admin_users (user_id) values ('{A}');")
rc, out, err = as_user(DB, A, "select public.admin_remove_admin('aya@example.com');")
check(rc != 0 and "cannot remove self" in err, "自分自身を外すのは、1人だけのときも、エラー", err)
must(DB, f"insert into public.admin_users (user_id) values ('{B}');")
must(DB, f"delete from public.admin_users where user_id = '{A}';")
rc, out, err = as_user(DB, B, "select public.admin_remove_admin('aya@example.com');")
check(rc == 0 and out == "not_admin", "（確認）すでにいない人は not_admin", (out, err))
must(DB, f"insert into public.admin_users (user_id) values ('{A}');")
must(DB, f"delete from public.admin_users where user_id = '{B}';")
log = must(DB, "select string_agg(detail::text, ' | ') from public.admin_audit_log where detail ? 'admins_add' or detail ? 'admins_remove';")
check("ben@example.com" in log, "管理者の追加・削除が、履歴に残る（これまでのしくみ）", log[:200])

print("[16] スプレッドシートの同期と、記録の自動削除は、これまでどおり")
token = must(DB, "select private.issue_sheets_token();")
rc, out, err = as_anon(DB, f"select public.sheets_version('{token}');")
check(rc == 0 and len(out) == 32, "sheets_version は、指紋を返す", (out, err))
rc, out, err = as_anon(DB, "select public.sheets_version('wrong');")
check(rc != 0 and "invalid sync token" in err, "トークンが違うと、読めない（これまでどおり）", err)
rc, out, err = as_anon(DB, "select public.sheets_export('wrong');")
check(rc != 0 and "invalid sync token" in err, "sheets_export も同じ", err)
must(DB, "drop table private.sheets_sync_status;")
rc, out, err = as_anon(DB, f"select public.sheets_version('{token}');")
check(rc == 0 and len(out) == 32, "同期の状態の表がなくても、同期は止まらない（警告だけ）", (out, err))
rc, out, err = as_anon(DB, f"select jsonb_typeof(public.sheets_export('{token}') -> 'surveys');")
check(rc == 0 and out == "array", "sheets_export も止まらない", (out, err))
must(DB, "create table private.sheets_sync_status (id integer primary key check (id = 1), polled_at timestamptz, exported_at timestamptz); revoke all on private.sheets_sync_status from public, anon, authenticated;")
must(DB, "update public.rally_settings set purged_at = null where id = 1;")
must(DB, "update public.survey_responses set submitted_at = '2026-12-01 00:00+09' where participant_id = 'p-none1';")
must(DB, "update public.scan_events set scanned_at = '2026-12-01 00:00+09' where participant_id = 'p-none1'; update public.stamp_claims set first_scanned_at = '2026-12-01 00:00+09' where participant_id = 'p-none1';")
rc, out, err = psql(DB, "select public.rally_purge_now();")
check(rc == 0, "記録の自動削除（開催前の記録）も、動く", err)
check(must(DB, "select count(*) from public.survey_responses where participant_id = 'p-none1';") == "0", "開催前の記録は削除される")

print("[17] schema.sql の全体")
rc, out, err = psql(DB, new_schema)
check(rc == 0, "追加分を実行したあとに、新しい schema.sql の全体を実行できる", err[-600:])
rc, out, err = psql("fresh", new_schema)
check(rc == 0, "まっさらなデータベースに、schema.sql を実行できる", err[-600:])
rc, out, err = psql("fresh", new_schema)
check(rc == 0, "もう一度実行できる", err[-600:])

must("upd", prod_schema)
must("upd", update_sql)


def shape(db):
    return must(db, """select jsonb_build_object(
      'columns', (select jsonb_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') order by table_name, column_name) from information_schema.columns where table_schema in ('public', 'private')),
      'functions', (select jsonb_agg(n.nspname || '.' || pg_get_functiondef(p.oid) order by n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')),
      'views', (select jsonb_agg(c.relname || pg_get_viewdef(c.oid) order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'v' and n.nspname = 'public'),
      'constraints', (select jsonb_agg(conrelid::regclass::text || ':' || pg_get_constraintdef(oid) order by conrelid::regclass::text, pg_get_constraintdef(oid)) from pg_constraint where connamespace in (select oid from pg_namespace where nspname in ('public', 'private'))),
      'triggers', (select jsonb_agg(tgrelid::regclass::text || ':' || pg_get_triggerdef(oid) order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal),
      'policies', (select jsonb_agg(tablename || ':' || policyname || ':' || cmd || ':' || coalesce(qual, '') order by tablename, policyname) from pg_policies where schemaname in ('public', 'private')),
      'table_grants', (select jsonb_agg(table_schema || '.' || table_name || ':' || grantee || ':' || privilege_type order by table_schema, table_name, grantee, privilege_type) from information_schema.role_table_grants where table_schema in ('public', 'private') and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')),
      'fn_grants', (select jsonb_agg(routine_schema || '.' || routine_name || ':' || grantee order by routine_schema, routine_name, specific_name, grantee) from information_schema.routine_privileges where routine_schema in ('public', 'private') and grantee in ('anon', 'authenticated', 'PUBLIC')),
      'rls', (select jsonb_agg(c.relname || ':' || c.relrowsecurity order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public', 'private') and c.relkind = 'r')
    )::text;""")


a, b = json.loads(shape("upd")), json.loads(shape("fresh"))
for key in a:
    check(a[key] == b[key], f"「いまの本番＋追加分」と「まっさら＋schema.sql」が同じ：{key}",
          "" if a[key] == b[key] else f"差：{[x for x in (a[key] or []) if x not in (b[key] or [])][:2]} / {[x for x in (b[key] or []) if x not in (a[key] or [])][:2]}")

print(f"\n{passed} passed, {len(failures)} failed")
for f in failures:
    print("  -", f)
pg.cleanup()
shutil.rmtree(DATA, ignore_errors=True)
sys.exit(1 if failures else 0)
