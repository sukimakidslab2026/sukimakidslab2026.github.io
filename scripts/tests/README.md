# テスト（scripts/tests/）

変更したときに、**本番のSupabaseに触れずに**、動きを確かめるためのテストです。ふだんの運営（管理画面の操作・文章の修正）には、いりません。
プログラムを直す人（エンジニア・AI）が使います。

| ファイル | 何を確かめるか |
|---|---|
| `db_ops.py` | `sql/update_2026-12-23.sql` と `sql/schema.sql` を、**本物のPostgreSQL**で動かして確かめる（224項目）。権限・個人情報が読めないこと・発送の記録と削除・自動削除の安全装置・アンケートの受け付け終了・お知らせ・管理者の追加と削除・2回実行しても同じ結果になること・「いまの本番＋追加分」と「まっさらな schema.sql」が同じになること |
| `admin_ops.mjs` | 管理画面の新しい画面（景品の発送と個人情報の削除・お知らせ・開催結果のまとめ・システムの状態・メニューの知らせ）を、ブラウザで動かして確かめる（117項目） |
| `admin_mobile.mjs` | 上の画面を、スマートフォンの幅（390px）で開いて、はみ出さないか確かめる |
| `public_notices.mjs` | 参加者のページ（トップ・スタンプラリー・アンケート・ギャラリー）の「お知らせ」と、アンケートの受け付け終了を確かめる（タグが実行されない・危険なリンクを出さない・取れないときは何も出さない・スマホ幅） |
| `mock.mjs` | **偽のSupabase。** 関数（RPC）の名前・引数・戻り値・エラーを、SQLと同じにしてあります。SQLを変えたら、ここも合わせます |
| `supabase-stub.js` | CDNの `supabase-js` の代わり（インターネットにつながらない環境でも、動かせます） |
| `run_browser.mjs` | ブラウザのテストを動かす道具（サイトのフォルダを配信して、Chromiumで実行） |

## 1. SQLのテスト（db_ops.py）

必要なもの：Python 3.9以上・git。

```sh
python3 -m venv venv
venv/bin/python -m pip install pgserver
venv/bin/python scripts/tests/db_ops.py
```

- 使い捨てのPostgreSQL（`pgserver`）を、自分で起動して、終わったら片づけます。**本番には、つながりません。**
- 最後に `224 passed, 0 failed` と出れば成功です（項目数は、テストを足すと変わります）。
- 「更新の前の、本番と同じ状態」は、git の履歴から取り出します（初期は、コミット `c494626` ＝ 2026-12-17 の更新のあと）。別の状態から試すときは、`OLD_REV=コミット venv/bin/python scripts/tests/db_ops.py`。

## 2. ブラウザのテスト（run_browser.mjs）

必要なもの：Node.js 18以上。

```sh
cd scripts/tests
npm install --no-save playwright
npx playwright install chromium
cd ../..
node scripts/tests/run_browser.mjs            # すべて
node scripts/tests/run_browser.mjs admin_ops  # 1つだけ
node scripts/tests/run_browser.mjs --serve-only   # サイトを配信するだけ（手で確かめたいとき。http://127.0.0.1:8792/）
```

- サイトのフォルダを、自分で配信して、偽のSupabase（`mock.mjs`）を付けて動かします。**本物のSupabaseには、つながりません。**
- スクリーンショットは、環境変数 `TEST_OUT`（初期：一時フォルダ）に保存されます。
- **注意：** `run_browser.mjs` は、配信の部分だけを動かして確かめてあります。Playwrightでの実行は、確かめられていません（テストの中身は、Playwrightと同じAPIの互換版で、全項目が成功することを確かめました）。うまく動かないときは、`run_browser.mjs` の10行ほどの部分（ブラウザを起動して、テストの関数を呼ぶところ）を、見直してください。

## 3. サイト全体の検査（check_site.py）

```sh
python3 scripts/stamp_assets.py   # CSS・JS・HTMLを変えたあとに1回
python3 scripts/check_site.py     # 問題が0件になること
```

## 4. テストの足し方

- 新しいSQLの関数を作ったら：`db_ops.py` に、「管理者は呼べる」「一般の人（anon）と、管理者ではない人は呼べない」「正常なとき」「エラーのとき」を足す。
- 管理画面の画面を作ったら：`mock.mjs` の `rpcTable()` に、同じ名前の関数を足して、`admin_ops.mjs` に、操作と確認を足す。
- 参加者の画面を変えたら：`public_notices.mjs` のように、`page.context().route` で、Supabaseの返事を作って確かめる。
- ユーザーが書いた文字を表示するところは、必ず、`<img src=x onerror=…>` のような文字を入れて、文字のまま表示されること（実行されないこと）を確かめる。
