# AGENTS.md（このリポジトリで作業するAI・開発者へ）

すきまキッズラボのスタンプラリーのサイトです（GitHub Pages ＋ Supabase）。**変更を始める前に、このファイルと [README.md](README.md) を読んでください。**
運営の人向けの手順書は [docs/運用マニュアル.md](docs/運用マニュアル.md) です。

> このファイルは公開されています。**鍵・パスワード・掲示板のコード・個人情報は、書かないでください。**

## 依頼する人について

- 運営者は、プログラムを書く人ではありません。**日本語で、番号を付けた具体的な手順**で説明してください（どの画面の、どのボタンを押すか）。
- 画面の文章（参加者に見えるもの）は、日本語です。読点（、）は最小限にして、句点（。）は付けます（運営者の指示。管理画面の文章は対象外）。
- **日本語の折り返しは、ブラウザの標準に任せます。** `<wbr>`・文節を区切るスクリプト・`text-wrap`・`word-break: keep-all` は使いません（見出しの「かたまり」は、CSSの `.ph`（inline-block）だけ）。
- 運営者に代わって、確認なしにしてよいのは、このリポジトリの中の編集・テストです。**GitHubへのpush・Supabaseの本番へのSQLの実行・個人情報に触る操作は、運営者の指示（または、以前に出された継続の許可）があるときだけ**します。

## 絶対に守ること

1. **個人情報（氏名・住所・電話番号・メールアドレス）は、一般の人に読ませない。Googleスプレッドシートにも同期しない。** 読めるのは、`is_admin()` が真の管理者だけです。`sheets_export` は、発送先を返しません。
2. **掲示板のQRコードの文字（合言葉）は、公開しない。** `qr/boards/`・`private/` などは `.gitignore` で除外されています。コミットしない・コードやドキュメントに書かない。
3. **秘密の鍵（`service_role`・secret key）を、フロントエンド・ドキュメント・コミットに書かない。** `js/config.js` には、公開しても安全な `anon`（publishable）キーだけが入っています。**`js/config.js` は変更しません。**
4. **公開の順序：SQLを先に実行 → そのあとで、サイトを公開（push）。** 画面は、古いSQLでも、壊れないように作ります（機能が使えるかを、先に確かめてから使う）。
5. **印刷したQRコードのURL（ドメイン）を変えない。**
6. 運営者が手で直した文章・設定を、勝手に書き換えない。

## 構成（詳しくは README.md の1章）

| 場所 | 内容 |
|---|---|
| `index.html` `gallery/` `rally/` `survey/` `reset/` | 参加者のページ。`js/` と `brand.css` を共有 |
| `admin/` | 管理画面。`app.js`（本体）・`ops.js`（景品の発送・お知らせ・システムの状態）・`report.js`（開催結果のまとめ）・`crop.js` |
| `js/notices.js` | 各ページの上に出す「お知らせ」（`site_notices_for` を呼ぶ） |
| `sql/schema.sql` | データベースの定義の**全体**（何度実行しても同じ結果になる） |
| `sql/update_YYYY-MM-DD.sql` | すでに運用している本番に、足す・直す差分（`schema.sql` と同じ内容） |
| `gas/sheets-sync.gs` | スプレッドシートの同期（Apps Script。5分ごとに `sheets_version`／`sheets_export` を呼ぶ） |
| `scripts/` | `check_site.py`（整合性の検査）・`stamp_assets.py`（キャッシュ対策の版 `?v=`）・画像／QRを作る道具・`tests/`（テスト） |

## 変更の手順

1. **変更する前に**、`python3 scripts/check_site.py` を実行して、いまの状態（問題0件）を確かめる。
2. 変更する。**SQLを変えるときは、`sql/update_日付.sql`（差分）と `sql/schema.sql`（全体）の、両方に同じ内容を入れる。**
3. CSS・JavaScript・HTMLを変えたら、`python3 scripts/stamp_assets.py` を実行する（HTMLの `?v=…` を更新。`git config core.hooksPath .githooks` で、コミットのたびに自動で実行されます）。
4. `python3 scripts/check_site.py` を実行して、**問題が0件**になること。新しい仕様には、`check_site.py` に、検査を足す。
5. JavaScriptは、`node --check ファイル` で、文法を確かめる。
6. 画面を変えたときは、実際にブラウザで開いて確かめる（スマートフォンの幅も）。Supabaseを、偽のサーバー（`scripts/tests/` の `mock.mjs`）に置き換えると、本番に触れずに試せます。
7. コミットする（日本語のメッセージ。何を・なぜ）。pushする前に、`git status` で、**非公開のファイルが入っていない**ことを確かめる。

## SQLの決まり

- `update_*.sql` は、**追加のみ・何度実行しても同じ結果・今までのデータは消さない**。先頭で `begin; set local lock_timeout = '5s';`、末尾で `commit;` と `notify pgrst, 'reload schema';`。前提のSQLが未実行のときは、わかりやすいメッセージで止める。
- 関数は `security definer` ＋ `set search_path = public`。管理者用は、最初に `is_admin()` を確かめて、`42501` で止める。`revoke … from public` → 必要な役割（`anon`／`authenticated`）にだけ `grant execute`。
- 表は、行レベルセキュリティ（RLS）を有効にして、**一般の人（`anon`）には、何も許可しない**（公開する値は、関数経由で、必要な分だけ返す）。
- 時刻は、日本時間（`Asia/Tokyo`）で扱う画面と、UTCで保存するデータの境界に、注意する（受け付け終了日は、その日の翌日0:00 JST）。
- 操作の履歴は、データベースのトリガーで残す（`admin_audit_log`）。**履歴に、個人情報の中身を入れない。** 記録の失敗で、本来の操作を止めない。
- 本番のSQLは、運営者が、Supabaseの SQL Editor に貼って実行します。**実行する前に、必ず、空のPostgreSQLで、`schema.sql` と `update_*.sql` を通して実行し（2回）、動きを確かめる**（`scripts/tests/db_ops.py` が、その例です）。

## フロントエンドの決まり

- 外のライブラリは、読み込まない（Supabaseのクライアントだけ、CDNから）。
- ユーザーが入力した文字・サーバーから来た文字は、**`textContent` で入れる**（`innerHTML` に入れる前に、必ず `esc()`）。お知らせのリンクは、`https://` か `/` で始まるものだけ（SQLと `js/notices.js` と `admin/ops.js` で、同じ正規表現）。
- 管理画面のスクリプトは、`<script>` の読み込み順で、グローバルな定義を共有する（`admin/ops.js` と `report.js` は `app.js` より先。`app.js` が `AdminOps.init()` を呼ぶ）。
- 新しいSQLの機能を使う画面は、SQLが未実行でも壊れない（「先にSQLを実行してください」の案内を出して、止まる）。
- 色・フォント・角丸は、`brand.css` の変数を使う（色を直接書かない）。グラフは、データを作るときに、コントラストと色覚への配慮を確かめる。

## テスト

- `scripts/check_site.py`：HTML・JS・SQL・規約・ドキュメントの整合性を、41グループで検査（問題0件にする）。
- `scripts/tests/`：本物のPostgreSQLでSQLを試す `db_ops.py`、偽のSupabaseでブラウザを動かす `*.mjs`。使い方は `scripts/tests/README.md`。
- テストは、**本番のSupabaseに、つながない。** 偽の接続先（`mock.mjs`）か、使い捨てのPostgreSQLを使う。

## 本番の運用（運営者が行う）

- 開催期間：2026年12月9日 0:00〜12月31日 23:59:59（JST）。期間の切り替えは、`rally_tick()`（画面が開かれたとき・スプレッドシートの同期のとき・設定を保存したときに実行）。
- 景品の発送先は、**発送後60日以内に削除**（規約）。管理画面の「景品の発送と個人情報の削除」で、発送済みの記録・削除・自動削除の設定をする。
- Supabaseの無料プランは、使われないと一時停止し、自動バックアップがない。バックアップは、管理画面（システムの状態・管理者・バックアップ）で、CSVとして保存する。
