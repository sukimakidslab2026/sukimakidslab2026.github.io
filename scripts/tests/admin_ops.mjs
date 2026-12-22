// 管理画面の新しい画面（発送・お知らせ・まとめ・システム・メニューの知らせ）を、偽のサーバーにつないで、動かして確かめる。
// 使い方：node scripts/tests/run_browser.mjs admin_ops（README.md を見てください）
import fs from "node:fs";
import { BASE, makeState, install, makeChecker } from "./mock.mjs";
import os from "node:os";
const OUT = process.env.TEST_OUT || os.tmpdir();   // スクリーンショットの保存先（初期：一時フォルダ）

function zipNames(buf) { // 圧縮しない ZIP の、ファイル名の一覧
  const names = []; let i = 0;
  while ((i = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), i)) >= 0) {
    const size = buf.readUInt32LE(i + 18), nl = buf.readUInt16LE(i + 26), el = buf.readUInt16LE(i + 28);
    names.push(buf.slice(i + 30, i + 30 + nl).toString("utf8")); i += 30 + nl + el + size;
  }
  return names;
}
const ymd = (offsetDays) => new Date(Date.now() + 9 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);

export default async function run(page, ui) {
  const st = makeState(), C = makeChecker("admin_ops"), { check } = C;
  const errors = [], bad404 = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push("console: " + m.text().slice(0, 200)); });
  page.on("response", (r) => { const u = r.url(); if (r.status() >= 400 && u.startsWith(BASE) && !/favicon/.test(u)) bad404.push(r.status() + " " + u); });
  let dialogs = []; page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
  await install(page, st);
  await page.setViewportSize({ width: 1200, height: 950 });
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ");
  const html = async (sel) => page.locator(sel).first().innerHTML();
  const calls = (fn) => st.calls.filter((c) => c.fn === fn);
  // ページ本来の世界で、実行する（app.js の変数に、さわる）：<script> を足して実行し、結果を、画面の属性に書き出して、読み取る
  const main = async (fn) => {
    const id = "r" + Math.random().toString(36).slice(2);
    await page.addScriptTag({ content: `(async()=>{try{const r=await (${fn.toString()})();document.documentElement.setAttribute("data-${id}",JSON.stringify({v:r===undefined?null:r}));}catch(e){document.documentElement.setAttribute("data-${id}",JSON.stringify({e:String(e)}));}})()` });
    await page.waitForFunction((i) => document.documentElement.hasAttribute("data-" + i), id);
    const out = JSON.parse(await page.evaluate((i) => document.documentElement.getAttribute("data-" + i), id));
    if (out.e) throw new Error(out.e);
    return out.v;
  };
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(150); };
  const shot = async (name) => page.screenshot({ path: `${OUT}/shot_${name}.png`, fullPage: true });

  // ===== メニュー =====
  await page.goto(BASE + "/admin/#menu");
  await page.waitForSelector("#adminMenu:not([hidden])");
  await page.waitForSelector("#menuAlerts:not([hidden])");
  const alerts = await text("#menuAlertList");
  check("メニュー：期限切れの警告", /発送から60日を過ぎた発送先が 1件/.test(alerts), alerts);
  check("メニュー：期限が近い警告", /発送から50日以上たった発送先が 1件/.test(alerts), alerts);
  check("メニュー：未発送のお知らせ", /まだ発送していない発送先が 2件/.test(alerts), alerts);
  check("メニュー：自動削除の未設定", /自動削除が、設定されていません/.test(alerts), alerts);
  check("メニュー：バックアップの警告", /バックアップを、まだ取っていません/.test(alerts), alerts);
  check("メニュー：カードが4つ増えた", (await page.locator('.menu-card[href="#shipping"],.menu-card[href="#notices"],.menu-card[href="#report"],.menu-card[href="#system"]').count()) === 4);
  await shot("menu");

  // ===== 景品の発送と個人情報の削除 =====
  await go("#shipping");
  await page.waitForSelector("#shipMain:not([hidden])");
  await page.waitForSelector("#shipRows tr");
  let cards = await text("#shipSummary");
  check("発送：集計のカード", /未発送 1/.test(cards) && /削除の期限を過ぎた 1/.test(cards) && /削除済み 1/.test(cards), cards);
  let table = await text("#shipRows");
  check("発送：個人情報は、最初は隠れている", !/試験 P-0001|岩本町/.test(table) && /非表示/.test(table), table);
  check("発送：除外した参加者（P-0005）は、最初は出ない", !/P-0005/.test(table));
  check("発送：行の並び（未発送→発送済み→削除済み）", (await page.locator("#shipRows tr").first().innerText()).includes("P-0001"));
  await page.click("#shipPiiToggle");
  table = await text("#shipRows");
  check("発送：「表示する」で、個人情報が見える", /試験 P-0001/.test(table) && /岩本町/.test(table), table);
  check("発送：表示すると、履歴に残す（view_shipping）", calls("admin_log_event").some((c) => c.body.p_event === "view_shipping"));
  check("発送：ボタンの文字が、「隠す」に変わる", (await text("#shipPiiToggle")) === "個人情報を隠す");
  await page.click("#shipShowExcluded");
  check("発送：除外した参加者も表示", /P-0005/.test(await text("#shipRows")));
  await page.click("#shipShowExcluded");
  await page.selectOption("#shipFilter", "overdue");
  let rows = await page.locator("#shipRows tr").count();
  check("発送：「期限を過ぎた」で絞り込む", rows === 1 && /P-0004/.test(await text("#shipRows")), await text("#shipRows"));
  await page.selectOption("#shipFilter", "soon");
  check("発送：「期限が近い」には、過ぎたものも含む", (await page.locator("#shipRows tr").count()) === 2);
  await page.selectOption("#shipFilter", "all");
  await page.fill("#shipSearch", "0003");
  check("発送：IDの検索", (await page.locator("#shipRows tr").count()) === 1);
  await page.fill("#shipSearch", "");
  const dueText = await text("#shipRows");
  check("発送：削除の目安（規約の期限）が出る", /規約の期限：/.test(dueText) && /期限を過ぎた/.test(dueText) && /期限が近い/.test(dueText), dueText.slice(0, 400));
  await shot("shipping");

  // 発送済みにする
  await page.check('input[data-pick="P-0001"]');
  check("発送：選ぶと、まとめての操作が出る", await page.locator("#shipBulk").isVisible());
  check("発送：「発送済みにする（1件）」", (await text("#shipMark")) === "発送済みにする（1件）" && (await page.locator("#shipUnmark").isDisabled()));
  await page.fill("#shipDate", ymd(2));
  await page.click("#shipMark");
  await page.waitForTimeout(150);
  check("発送：未来の日付は、送らない", calls("admin_set_shipped").length === 0 && /今日までの日付/.test(await text("#shipNotice")), await text("#shipNotice"));
  await page.fill("#shipDate", ymd(-1));
  await page.click("#shipMark");
  await page.waitForFunction(() => /1件を、発送済みにしました/.test(document.getElementById("shipNotice").textContent));
  const set1 = calls("admin_set_shipped")[0];
  check("発送：発送済みにする（引数）", set1 && set1.body.p_shipped === true && set1.body.p_participant_ids.join() === "P-0001" && set1.body.p_date === ymd(-1), JSON.stringify(set1));
  check("発送：発送済みになった（一覧が読み直される）", /発送済み/.test(await page.locator("#shipRows tr:has-text('P-0001')").innerText()));
  check("発送：選択が外れる", !(await page.locator("#shipBulk").isVisible()));
  // 未発送に戻す
  await page.check('input[data-pick="P-0002"]');
  check("発送：「未発送に戻す（1件）」", (await text("#shipUnmark")) === "未発送に戻す（1件）");
  await page.click("#shipUnmark");
  await page.waitForFunction(() => /未発送に戻しました/.test(document.getElementById("shipNotice").textContent));
  const set2 = calls("admin_set_shipped")[1];
  check("発送：未発送に戻す（引数）", set2 && set2.body.p_shipped === false && set2.body.p_date === null, JSON.stringify(set2));

  // 修正
  await page.click("button[data-edit='P-0003']");
  check("修正：ダイアログが開く", await page.locator("#shipEditDialog").evaluate((d) => d.open));
  check("修正：いまの内容が入っている", (await page.inputValue("#seName")) === "試験 P-0003" && (await page.inputValue("#sePostal")) === "101-0032");
  await page.fill("#sePostal", "123");
  await page.click("#seSave");
  check("修正：郵便番号の間違いは、送らずに止める", /郵便番号を、7桁/.test(await text("#seError")) && calls("admin_update_shipping").length === 0);
  await page.fill("#sePostal", "１２３－４５６７");
  await page.fill("#sePhone", "090-1234-5678");
  await page.fill("#seEmail", "ＡＢＣ＠example.com");
  await page.fill("#seNote", "不在のため再配達");
  await page.click("#seSave");
  await page.waitForFunction(() => !document.getElementById("shipEditDialog").open);
  const upd = calls("admin_update_shipping")[0];
  check("修正：そろえてから送る（全角→半角・ハイフン・電話は数字だけ）", upd && upd.body.p_postal_code === "123-4567" && upd.body.p_phone === "09012345678" && upd.body.p_email === "ABC@example.com" && upd.body.p_admin_note === "不在のため再配達", JSON.stringify(upd && upd.body));
  check("修正：保存した内容が、表に出る", /123-4567/.test(await text("#shipRows")));
  await page.click("button[data-edit='P-0003']");
  await page.fill("#seEmail", "bad-address");
  await page.click("#seSave");
  check("修正：メールアドレスの形も検査する", /メールアドレスの形/.test(await text("#seError")));
  await page.click("#seCancel");

  // 個人情報の削除
  await page.check('input[data-pick="P-0001"]');
  await page.check('input[data-pick="P-0004"]');
  await page.click("#shipErase");
  check("削除：確認の画面が出る", await page.locator("#shipEraseDialog").evaluate((d) => d.open));
  const eb = await text("#shipEraseBody");
  check("削除：対象と、元に戻せないことが書いてある", /2件/.test(eb) && /元に戻せません/.test(eb), eb);
  check("削除：チェックを入れるまで、削除できない", await page.locator("#shipEraseOk").isDisabled());
  await page.click("#shipEraseDialog button[value='cancel']");
  check("削除：やめると、何もしない", calls("admin_erase_shipping").length === 0);
  await page.check('input[data-pick="P-0001"]');
  await page.check('input[data-pick="P-0004"]');
  await page.click("#shipErase");
  await page.check("#shipEraseSure");
  check("削除：チェックを入れると、押せる", !(await page.locator("#shipEraseOk").isDisabled()));
  await page.click("#shipEraseOk");
  await page.waitForFunction(() => /2件の発送先（個人情報）を削除しました/.test(document.getElementById("shipNotice").textContent));
  const er = calls("admin_erase_shipping")[0];
  check("削除：引数", er && er.body.p_participant_ids.sort().join() === "P-0001,P-0004", JSON.stringify(er));
  check("削除：削除済みになり、個人情報が消える", /削除しました/.test(await page.locator("#shipRows tr:has-text('P-0004')").innerText()) && !/試験 P-0004/.test(await text("#shipRows")));
  check("削除：メニューの警告の元の数字（サーバー側の計算）が変わる", st.ships.length === 3);

  // 受け付け終了日・自動削除の設定
  check("設定：最初は、保存ボタンが押せない", await page.locator("#shipPolicySave").isDisabled());
  await page.fill("#shipEraseDeadline", "2027-01-31");
  await page.click("#shipPolicySave");
  check("設定：最終期限だけ決めても、止める（受け付け終了日が必要）", /受け付け終了日より後/.test(await text("#shipPolicyStatus")) && calls("admin_set_prize_policy").length === 0, await text("#shipPolicyStatus"));
  await page.fill("#shipEraseDeadline", "");
  await page.fill("#shipEndDate", "2026-12-31");
  await page.fill("#shipEraseDays", "45");
  check("設定：変えると、保存ボタンが押せる", !(await page.locator("#shipPolicySave").isDisabled()));
  check("設定：保存していない変更で、画面を離れる前に確認する", await main(() => AdminOps.dirty()));
  await page.click("#shipPolicySave");
  await page.waitForSelector("#policyEraseDialog[open]");
  const pe = await text("#policyEraseBody");
  check("設定：いますぐ削除されるときは、件数つきで確認する", /いますぐ、1件/.test(pe) && /元に戻せません/.test(pe), pe);
  check("設定：1回目は、確認なしの指定（false）", calls("admin_set_prize_policy")[0].body.p_confirm_erase === false);
  await page.click("#policyEraseDialog button[value='cancel']");
  check("設定：やめると、保存しない（呼び出しは1回だけ）", calls("admin_set_prize_policy").length === 1 && st.ships.some((s) => s.participant_id === "P-0003"));
  await page.click("#shipPolicySave");
  await page.waitForSelector("#policyEraseDialog[open]");
  await page.check("#policyEraseSure");
  await page.click("#policyEraseOk");
  await page.waitForFunction(() => /保存しました/.test(document.getElementById("shipPolicyStatus").textContent));
  const ps = calls("admin_set_prize_policy");
  check("設定：確認したあとは、確認ありの指定（true）で保存する", ps.length === 3 && ps[2].body.p_confirm_erase === true && ps[2].body.p_survey_end_date === "2026-12-31" && ps[2].body.p_pii_erase_days === 45, JSON.stringify(ps.map((x) => x.body)));
  check("設定：期限を過ぎていたものが、削除された", !st.ships.some((s) => s.participant_id === "P-0003"));
  const now1 = await text("#shipPolicyNow");
  check("設定：いまの設定の説明", /2026年12月31日の 23:59:59 までです/.test(now1) && /45日たった/.test(now1), now1);
  check("設定：保存後は、保存ボタンが、また押せない", await page.locator("#shipPolicySave").isDisabled());
  // CSV
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#shipCsv")]);
  const csv = fs.readFileSync(await dl.path(), "utf8");
  check("CSV：先頭の印（BOM）・見出し・規約の期限の列", csv.charCodeAt(0) === 0xFEFF && /削除の期限（規約・発送から60日）/.test(csv) && /状態/.test(csv), csv.slice(0, 120));
  check("CSV：履歴に残す", calls("admin_log_event").some((c) => c.body.p_event === "csv_shipping"));
  // 画面を離れると、個人情報は、また隠れる
  await go("#menu");
  await go("#shipping");
  await page.waitForSelector("#shipRows tr");
  check("発送：画面を離れて戻ると、個人情報は、また隠れている", (await text("#shipPiiToggle")) === "個人情報を表示する" && !/試験 P-0002/.test(await text("#shipRows")));

  // ===== お知らせ =====
  await go("#notices");
  await page.waitForSelector("#noticeRows tr");
  check("お知らせ：最初は、ない", /まだありません/.test(await text("#noticeRows")));
  await page.click("#noticeNew");
  check("お知らせ：作る画面が開く", await page.locator("#noticeDialog").evaluate((d) => d.open));
  await page.click("#ntSave");
  check("お知らせ：タイトルなしでは、保存できない", /タイトルを、1〜80文字/.test(await text("#ntError")) && calls("admin_notice_save").length === 0);
  await page.fill("#ntTitle", "<img src=x onerror=window.__xss=1>お知らせ");
  await page.fill("#ntBody", "本文の1行目\n2行目");
  const prev = await html("#ntPreview");
  check("お知らせ：見え方に、タグが、文字として出る（実行されない）", /&lt;img/.test(prev) && !/<img/.test(prev), prev);
  await page.fill("#ntLink", "javascript:alert(1)");
  await page.click("#ntSave");
  check("お知らせ：javascript: のリンクは、止める", /リンクの形が正しくありません/.test(await text("#ntError")) && calls("admin_notice_save").length === 0);
  await page.fill("#ntLink", "http://example.com/");
  await page.click("#ntSave");
  check("お知らせ：http:// のリンクも、止める（https だけ）", /リンクの形/.test(await text("#ntError")));
  await page.fill("#ntLink", "//evil.example/");
  await page.click("#ntSave");
  check("お知らせ：//で始まるリンクも、止める", /リンクの形/.test(await text("#ntError")));
  await page.fill("#ntLink", "/survey/");
  await page.uncheck('input[name="ntPage"][value="top"]');
  await page.uncheck('input[name="ntPage"][value="rally"]');
  await page.click("#ntSave");
  check("お知らせ：ページを選ばないと、止める", /出すページを/.test(await text("#ntError")));
  await page.check('input[name="ntPage"][value="survey"]');
  await page.check('input[name="ntPage"][value="gallery"]');
  await page.fill("#ntFrom", "2026-12-25T10:00");
  await page.fill("#ntUntil", "2026-12-24T10:00");
  await page.click("#ntSave");
  check("お知らせ：期間が逆だと、止める", /出し始める日時は/.test(await text("#ntError")));
  await page.fill("#ntFrom", "");
  await page.fill("#ntUntil", "");
  await page.selectOption("#ntStyle", "important");
  await page.fill("#ntLabel", "アンケートへ");
  await page.click("#ntSave");
  await page.waitForFunction(() => !document.getElementById("noticeDialog").open);
  const ns = calls("admin_notice_save")[0];
  check("お知らせ：保存の引数", ns && ns.body.p_id === null && ns.body.p_pages.join() === "survey,gallery" && ns.body.p_style === "important" && ns.body.p_link_url === "/survey/" && ns.body.p_link_label === "アンケートへ" && ns.body.p_show_from === null, JSON.stringify(ns && ns.body));
  let nrow = await text("#noticeRows");
  check("お知らせ：一覧に出る（出している・ページ・重要の札）", /出している/.test(nrow) && /アンケート・ギャラリー|ギャラリー・アンケート/.test(nrow) && /重要/.test(nrow), nrow);
  check("お知らせ：タグは、文字のまま表示（実行されない）", !(await main(() => window.__xss)) && /<img src=x/.test(nrow));
  // 編集・停止・期間
  await page.click("button[data-nt-edit='1']");
  check("お知らせ：編集の画面に、いまの内容が入る", (await page.inputValue("#ntLabel")) === "アンケートへ" && (await page.locator('input[name="ntPage"][value="survey"]').isChecked()));
  await page.uncheck("#ntEnabled");
  await page.click("#ntSave");
  await page.waitForFunction(() => !document.getElementById("noticeDialog").open);
  check("お知らせ：止めると、「止めている」", /止めている/.test(await text("#noticeRows")));
  check("お知らせ：編集は、同じid（1）で保存", calls("admin_notice_save")[1].body.p_id === 1);
  await page.click("button[data-nt-edit='1']");
  await page.check("#ntEnabled");
  await page.fill("#ntFrom", "2027-01-05T09:00");
  await page.click("#ntSave");
  await page.waitForFunction(() => !document.getElementById("noticeDialog").open);
  check("お知らせ：これから出る（期間の指定・日本時間→UTC）", /これから出る/.test(await text("#noticeRows")) && calls("admin_notice_save")[2].body.p_show_from === "2027-01-05T00:00:00.000Z", JSON.stringify(calls("admin_notice_save")[2].body.p_show_from));
  // ひな形
  await page.selectOption("#noticeTemplate", { index: 1 });
  check("お知らせ：ひな形から作ると、内容が入る", /景品の発送について/.test(await page.inputValue("#ntTitle")) && !(/、/.test(await page.inputValue("#ntBody"))));
  await page.click("#ntCancel");
  // 削除
  dialogs = [];
  await page.click("button[data-nt-del='1']");
  await page.waitForFunction(() => /削除しました/.test(document.getElementById("noticeNotice").textContent));
  check("お知らせ：削除は、確認してから", dialogs.length === 1 && /元に戻せません/.test(dialogs[0]) && calls("admin_notice_delete").length === 1);
  await page.waitForFunction(() => /まだありません/.test(document.getElementById("noticeRows").textContent), null, { timeout: 4000 }).catch(() => {});
  check("お知らせ：削除すると、一覧から消える", /まだありません/.test(await text("#noticeRows")), await text("#noticeRows"));
  await shot("notices");

  // ===== 開催結果のまとめ =====
  await go("#report");
  await page.waitForSelector("#reportBody:not([hidden])");
  const tiles = await text("#reportTiles");
  check("まとめ：数字のカード", /参加者 48人/.test(tiles) && /クリア（3個以上） 20人/.test(tiles) && /コンプリート（6個） 11人/.test(tiles), tiles);
  const rtext = await page.inputValue("#reportText");
  check("まとめ：報告用の文章", /参加者は48人/.test(rtext) && /6個すべて集めた人は11人/.test(rtext) && /のべ210回/.test(rtext), rtext);
  check("まとめ：期間（読み取りのあった日）", /2026年12月9日〜2026年12月23日/.test(await text("#reportPeriod")), await text("#reportPeriod"));
  check("まとめ：グラフ5つ（人・回・スタンプの数・掲示板・楽しかった度）", (await page.locator("figure.chart").count()) === 5, await page.locator("figure.chart").count());
  check("まとめ：日別のグラフは、抜けた日も0で埋める（15日分のバー領域）", (await page.locator("figure.chart").first().locator("rect.hit").count()) === 15, await page.locator("figure.chart").first().locator("rect.hit").count());
  const widths = await page.locator("figure.chart").first().locator("path").evaluateAll((els) => els.map((e) => e.getBBox().width));
  check("まとめ：棒の太さは、24px以下", widths.length > 0 && Math.max(...widths) <= 24.01, JSON.stringify(widths.slice(0, 3)));
  check("まとめ：グラフごとの表（表で見る）がある", (await page.locator("details.chart-table").count()) === 4);
  const meterRows = await page.locator(".meter-list li").count();
  check("まとめ：掲示板のランキングは、上位10", meterRows === 10, meterRows);
  await page.locator("figure.chart").first().locator("rect.hit").nth(3).hover();
  check("まとめ：マウスを重ねると、値が出る", await page.locator(".chart-tip").isVisible() && /\d+\/\d+：\d+人/.test(await text(".chart-tip")), await text(".chart-tip"));
  await page.locator(".meter-list li").first().focus();
  check("まとめ：キーボードで選んでも、値が出る", /No\.01/.test(await text(".chart-tip")));
  check("まとめ：ご意見は、最初は載せない", !(await page.locator("#reportCommentBox").isVisible()));
  await page.check("#reportComments");
  check("まとめ：「ご意見も載せる」で、載る（除外した人は載らない）", /感想 P-0001/.test(await text("#reportCommentList")) && !/感想 P-0005/.test(await text("#reportCommentList")), await text("#reportCommentList"));
  check("まとめ：発送先（個人情報）は、出てこない", !/試験|岩本町|0312345678|@example/.test(await text("#reportView")));
  await shot("report");
  await page.emulateMedia({ media: "print" });
  check("まとめ（印刷）：ほかの画面・ボタンは、隠れる", !(await page.locator("#adminMenu").isVisible()) && !(await page.locator("#reportRefresh").isVisible()) && (await page.locator("#reportBody").isVisible()));
  await page.screenshot({ path: `${OUT}/shot_report_print.png`, fullPage: true });
  await page.emulateMedia({ media: "screen" });
  const [zipDl] = await Promise.all([page.waitForEvent("download"), page.click("#reportCsv")]);
  const zn = zipNames(fs.readFileSync(await zipDl.path()));
  check("まとめ：集計表のZIP", ["daily.csv", "boards.csv", "stamps.csv", "satisfaction.csv", "workshop.csv", "survey_yes_no.csv"].every((n) => zn.includes(n)), zn.join());

  // ===== システムの状態 =====
  await go("#system");
  await page.waitForSelector("#systemMain:not([hidden])");
  const sys = await text("#systemRows");
  check("システム：機能の状態", /新しい管理機能/.test(sys) && /○ 使えます/.test(sys), sys.slice(0, 300));
  check("システム：同期・大きさ・件数・景品", /スプレッドシートの同期/.test(sys) && /31MB ／ 500MB/.test(sys) && /発送先 2件/.test(sys), sys.slice(sys.indexOf("データベースの大きさ")));
  check("システム：管理者の一覧（自分には、外すボタンがない）", (await page.locator("#adminRows tr").count()) === 2 && (await page.locator("#adminRows button[data-admin-remove]").count()) === 1);
  await page.fill("#adminAddEmail", "nobody@example.com");
  await page.click("#adminAddBtn");
  await page.waitForFunction(() => /足せませんでした/.test(document.getElementById("adminStatus").textContent));
  check("管理者：アカウントがないときの案内", /アカウントが、まだありません/.test(await text("#adminStatus")), await text("#adminStatus"));
  await page.fill("#adminAddEmail", "new@example.com");
  await page.click("#adminAddBtn");
  await page.waitForFunction(() => /管理者に足しました/.test(document.getElementById("adminStatus").textContent));
  check("管理者：足すと、一覧に出る", (await page.locator("#adminRows tr").count()) === 3);
  await page.click("button[data-admin-remove='new@example.com']");
  await page.waitForFunction(() => /管理者から外しました/.test(document.getElementById("adminStatus").textContent));
  check("管理者：外すと、一覧から消える", (await page.locator("#adminRows tr").count()) === 2);
  // パスワード
  await page.fill("#newPassword", "short");
  await page.fill("#newPassword2", "short");
  await page.evaluate(() => document.getElementById("passwordForm").noValidate = true);
  await page.click("#passwordBtn");
  check("パスワード：10文字未満は、止める", /10文字以上/.test(await text("#adminStatus")) && calls("auth.updateUser").length === 0);
  await page.fill("#newPassword", "long-enough-pass-1");
  await page.fill("#newPassword2", "different-pass-123");
  await page.click("#passwordBtn");
  check("パスワード：2つが違うと、止める", /合っていません/.test(await text("#adminStatus")) && calls("auth.updateUser").length === 0);
  st.passwordError = "weak_password";
  await page.fill("#newPassword2", "long-enough-pass-1");
  await page.click("#passwordBtn");
  await page.waitForFunction(() => /変えられませんでした/.test(document.getElementById("adminStatus").textContent));
  check("パスワード：簡単すぎるときの案内", /簡単すぎる/.test(await text("#adminStatus")));
  st.passwordError = null;
  await page.click("#passwordBtn");
  await page.waitForFunction(() => /パスワードを、変えました/.test(document.getElementById("adminStatus").textContent));
  check("パスワード：変えられた（履歴に残す・入力は消す）", calls("admin_log_event").some((c) => c.body.p_event === "password_change") && (await page.inputValue("#newPassword")) === "");
  check("パスワード：パスワードの中身を、履歴に送っていない", !JSON.stringify(calls("admin_log_event")).includes("long-enough"));
  // バックアップ
  const [d1] = await Promise.all([page.waitForEvent("download"), page.click("#backupNoPii")]);
  const n1 = zipNames(fs.readFileSync(await d1.path()));
  check("バックアップ（発送先なし）：発送先のCSVを入れない", !n1.includes("prize_shipping.csv") && n1.includes("survey_responses.csv") && n1.includes("prize_status.csv") && n1.includes("README.txt"), n1.join());
  check("バックアップ（発送先なし）：履歴に残す", calls("admin_log_event").some((c) => c.body.p_event === "backup_nopii"));
  const [d2] = await Promise.all([page.waitForEvent("download"), page.click("#backupWithPii")]);
  const n2 = zipNames(fs.readFileSync(await d2.path()));
  check("バックアップ（発送先あり）：発送先のCSVも入る", n2.includes("prize_shipping.csv") && n2.includes("site_notices.csv"), n2.join());
  check("バックアップ（発送先あり）：履歴に残す", calls("admin_log_event").some((c) => c.body.p_event === "backup"));
  await shot("system");

  // ===== 同期が止まっているとき（個人情報が残っているあいだは、止めない）=====
  const syncText = (t) => t.slice(t.indexOf("スプレッドシートの同期"), t.indexOf("スプレッドシートの同期") + 400);
  check("システム：個人情報が残っているあいだは、同期を止めない案内（動いているときも）", /止めないでください/.test(sys), syncText(sys));
  st.sheets = { polled_at: new Date(Date.now() - 3 * 86400000).toISOString(), exported_at: new Date(Date.now() - 3 * 86400000).toISOString() };
  st.policy = { ...st.policy, pii_erase_days: 45 };
  await go("#menu");
  await page.waitForSelector("#menuAlerts:not([hidden])");
  await page.waitForFunction(() => /同期が/.test(document.getElementById("menuAlertList").textContent), null, { timeout: 4000 }).catch(() => {});
  check("メニュー：同期が1日以上止まっていて、発送先が残っているとき、知らせる", /スプレッドシートの同期が、1日以上、止まっています/.test(await text("#menuAlertList")), await text("#menuAlertList"));
  await go("#system");
  await page.waitForSelector("#systemMain:not([hidden])");
  const stale1 = await text("#systemRows");
  check("システム：同期が止まっているとき、発送先が残っていれば、止めないよう案内", /30分以上、確認がありません/.test(stale1) && /止めないでください/.test(stale1), syncText(stale1));
  const keepShips = st.ships.splice(0);   // 発送先を、すべて削除した状態にする
  await go("#menu");
  await page.waitForSelector("#menuAlerts:not([hidden])");
  await page.waitForTimeout(400);
  check("メニュー：発送先が残っていなければ、同期の知らせは出ない", !/スプレッドシートの同期/.test(await text("#menuAlertList")), await text("#menuAlertList"));
  await go("#system");
  await page.waitForSelector("#systemMain:not([hidden])");
  const stale2 = await text("#systemRows");
  check("システム：発送先が残っていなければ、止まっていて、かまわない", /30分以上、確認がありません/.test(stale2) && /個人情報が残っていなければ/.test(stale2) && !/止めないでください/.test(stale2), syncText(stale2));
  st.ships.push(...keepShips);
  st.sheets = { polled_at: null, exported_at: null };
  await go("#menu");
  await go("#system");
  await page.waitForSelector("#systemMain:not([hidden])");
  const never = await text("#systemRows");
  check("システム：同期を使っていないとき、自動削除の動き方を案内", /まだ、同期されたことがありません/.test(never) && /スタンプラリー・アンケートの画面が開かれたときに動きます/.test(never), syncText(never));

  // ===== 履歴の言葉 =====
  const hist = await main(() => describeHistory({ kind: "change", detail: { shipped: { n: 2, ids: ["a", "b"] }, erased: { n: 1, ids: ["c"] }, shipping_edit: { n: 1, ids: ["d"] }, text_cleared: { n: 3, ids: ["e", "f", "g"] }, notices: { added: "お知らせ" }, settings: { survey_end_date: [null, "2026-12-31"], pii_erase_days: [null, 45], pii_erase_deadline: [null, "2027-01-31"] }, saved: { prize_policy: true } } }));
  const ht = hist.join(" | ");
  check("履歴：新しい出来事の言葉", /発送済みにした/.test(ht) && /発送先（個人情報）を削除した/.test(ht) && /修正した/.test(ht) && /自由記述/.test(ht) && /お知らせを追加した/.test(ht) && /受け付け終了日/.test(ht) && /自動削除の日数/.test(ht) && /最終期限/.test(ht), ht);
  const ev = await main(() => [HISTORY_EVENTS.backup_nopii, HISTORY_EVENTS.password_change]);
  check("履歴：出来事の名前", ev.every(Boolean), JSON.stringify(ev));

  // ===== SQL が未実行のとき =====
  const st2 = makeState();
  st2.features.operations = false;
  const keep = st.calls.length;
  await page.context().unroute("https://fpladaqrgrbpgwwvbier.supabase.co/**");
  // 未実行の状態：新しい RPC・表が、ない（404）
  await page.context().route("https://fpladaqrgrbpgwwvbier.supabase.co/**", async (route) => {
    const req = route.request(); const url = new URL(req.url());
    const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const fn = (url.pathname.match(/rpc\/(\w+)/) || [])[1];
    if (fn === "is_admin") return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: "true" });
    if (fn) return route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` }) });
    return route.fulfill({ status: 404, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify({ code: "PGRST205", message: "Could not find the table in the schema cache" }) });
  });
  await page.goto(BASE + "/admin/#menu");
  await page.waitForSelector("#menuAlerts:not([hidden])");
  check("SQL未実行：メニューに、実行の案内が出る", /update_2026-12-23\.sql を実行してください/.test(await text("#menuAlertList")), await text("#menuAlertList"));
  await go("#shipping");
  await page.waitForFunction(() => /読み込めませんでした/.test(document.getElementById("shipStatus").textContent));
  check("SQL未実行：発送の画面に、実行の案内が出る（落ちない）", /Run を押してください/.test(await text("#shipStatus")), await text("#shipStatus"));
  await go("#notices");
  await page.waitForFunction(() => /読み込めませんでした/.test(document.getElementById("noticeStatus").textContent));
  check("SQL未実行：お知らせの画面にも、案内が出る", /update_2026-12-23\.sql/.test(await text("#noticeStatus")));
  await go("#system");
  await page.waitForFunction(() => /読み込めませんでした/.test(document.getElementById("systemStatus").textContent));
  check("SQL未実行：システムの画面にも、案内が出る", /update_2026-12-23\.sql/.test(await text("#systemStatus")));

  check("ページのエラーがない", errors.length === 0, errors.join(" / "));
  check("読み込めないファイルがない", bad404.length === 0, bad404.join(" / "));
  return C.result();
}
