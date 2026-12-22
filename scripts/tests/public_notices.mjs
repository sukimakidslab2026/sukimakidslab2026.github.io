// 参加者が見る画面（トップ・スタンプラリー・アンケート・ギャラリー）の「お知らせ」と、アンケートの受け付け終了を、偽のサーバーにつないで確かめる。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BASE, makeChecker } from "./mock.mjs";
import os from "node:os";
const OUT = process.env.TEST_OUT || os.tmpdir();   // スクリーンショットの保存先（初期：一時フォルダ）
const SUPA = "https://fpladaqrgrbpgwwvbier.supabase.co";
const STUB = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "supabase-stub.js"), "utf8");
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "content-range" };
const ALL = ["top", "rally", "survey", "gallery"];

export default async function run(page, ui) {
  const C = makeChecker("public"), { check } = C;
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push("console: " + m.text().slice(0, 200)); });
  const st = {
    calls: [], noticeMode: "ok", configMode: "ok", completed: true, submit: "ok",
    config: { phase: "open", required: 3, fish_order: ["namazu", "koi", "medaka", "funa", "dojo", "haze"], survey_open: true, survey_close_at: "2026-12-31T15:00:00+00:00" },
    list: []
  };
  const ctx = page.context();
  await ctx.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/javascript" }, body: STUB }));
  await ctx.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/, (r) => r.fulfill({ status: 200, headers: { "content-type": "text/css" }, body: "" }));
  await ctx.route(SUPA + "/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const json = (data, status = 200) => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(data) });
    const m = url.pathname.match(/\/rest\/v1\/rpc\/(\w+)/);
    if (!m) return json({ message: "not found" }, 404);
    const fn = m[1]; let body = {}; try { body = JSON.parse(req.postData() || "{}"); } catch (e) {}
    st.calls.push({ fn, body, headers: req.headers() });
    const missing = () => json({ code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` }, 404);
    switch (fn) {
      case "site_notices_for":
        if (st.noticeMode === "404") return missing();
        if (st.noticeMode === "500") return json({ message: "boom" }, 500);
        if (st.noticeMode === "object") return json({ not: "an array" });
        if (st.noticeMode === "hang") return; // 返事をしない
        return json(st.list.filter((n) => n.pages.includes(body.p_page)));
      case "rally_config":
        if (st.configMode === "404") return missing();
        if (st.configMode === "500") return json({ message: "boom" }, 500);
        return json(st.config);
      case "is_completed": return json(st.completed);
      case "survey_party_max": return json(1);
      case "rally_reset_state": return json({ survey_submitted: true });
      case "submit_survey": case "submit_survey_group": return json(st.submit);
      default: return missing();
    }
  });
  const main = async (fn) => {
    const id = "r" + Math.random().toString(36).slice(2);
    await page.addScriptTag({ content: `(async()=>{try{const r=await (${fn.toString()})();document.documentElement.setAttribute("data-${id}",JSON.stringify({v:r===undefined?null:r}));}catch(e){document.documentElement.setAttribute("data-${id}",JSON.stringify({e:String(e)}));}})()` });
    await page.waitForFunction((i) => document.documentElement.hasAttribute("data-" + i), id);
    const out = JSON.parse(await page.evaluate((i) => document.documentElement.getAttribute("data-" + i), id));
    if (out.e) throw new Error(out.e);
    return out.v;
  };
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ");
  const open = async (path, noticeWait = true) => {
    st.calls.length = 0;
    await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
    if (noticeWait) await page.waitForFunction(() => window.__noticeDone !== undefined || true);
    await page.waitForTimeout(700);
  };

  const mk = (id, over = {}) => ({ id, title: `お知らせ${id}`, body: "", link_url: null, link_label: null, style: "normal", pages: ALL, ...over });
  st.list = [
    mk(1, { title: "<img src=x onerror=window.__xss=1>重要なお知らせ", body: "本文 <script>window.__xss=2</script>\n2行目です", link_url: "/survey/", link_label: "アンケートへ", style: "important" }),
    mk(2, { title: "外部のリンク", link_url: "https://example.com/path?x=1&y=2", link_label: null }),
    mk(3, { title: "危険なリンク", body: "本文あり", link_url: "javascript:alert(1)", link_label: "押さないで" }),
    mk(4, { title: "//で始まるリンク", link_url: "//evil.example/x", link_label: "x" }),
    mk(5, { title: "httpのリンク", link_url: "http://example.com/", link_label: "http" }),
    mk(6, { title: "6つ目（出さない）" }),
    mk(7, { title: "7つ目（出さない）" })
  ];

  // ===== トップ =====
  await open("/index.html");
  let hidden = await page.locator("#siteNotices").evaluate((e) => e.hidden);
  check("トップ：お知らせが出る", hidden === false);
  check("トップ：サーバーに、ページ名（top）を送る", st.calls.some((c) => c.fn === "site_notices_for" && c.body.p_page === "top"));
  check("トップ：最大5件まで", (await page.locator("#siteNotices .site-notice").count()) === 5, await page.locator("#siteNotices .site-notice").count());
  check("トップ：重要の札", (await page.locator("#siteNotices .site-notice.is-important .site-notice-badge").count()) === 1 && /重要/.test(await text(".site-notice-badge")));
  const t1 = await text("#siteNotices .site-notice-title");
  check("トップ：タグは、文字のまま出る", /<img src=x onerror=window.__xss=1>重要なお知らせ/.test(t1) && (await page.locator("#siteNotices img").count()) === 0 && (await page.locator("#siteNotices script").count()) === 0, t1);
  check("トップ：タグは、実行されない", (await main(() => String(window.__xss))) === "undefined");
  const body1 = await page.locator("#siteNotices .site-notice-body").first().innerText();
  check("トップ：本文の改行は、そのまま（2行）", /本文 <script>window.__xss=2<\/script>\n2行目です/.test(body1), JSON.stringify(body1));
  const links = await page.locator("#siteNotices a.site-notice-link").evaluateAll((as) => as.map((a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel, text: a.textContent })));
  check("トップ：リンクは、2つだけ（安全な形のものだけ）", links.length === 2, JSON.stringify(links));
  check("トップ：サイト内のリンクは、同じタブで開く", links[0] && links[0].href === "/survey/" && links[0].target === "" && links[0].text === "アンケートへ", JSON.stringify(links[0]));
  check("トップ：外のリンクは、別のタブ・noopener、文字は初期値", links[1] && links[1].target === "_blank" && /noopener/.test(links[1].rel) && /noreferrer/.test(links[1].rel) && links[1].text === "詳しく見る", JSON.stringify(links[1]));
  const sent = st.calls.find((c) => c.fn === "site_notices_for");
  check("トップ：鍵（anon）だけを送る（ログインの情報は送らない）", sent && sent.headers["apikey"] && /^Bearer /.test(sent.headers["authorization"] || "") && sent.headers["authorization"].slice(7) === sent.headers["apikey"], JSON.stringify(sent && sent.headers["authorization"] && sent.headers["authorization"].slice(0, 20)));
  const place = await page.evaluate(() => { const b = document.getElementById("siteNotices").getBoundingClientRect(), h = document.querySelector("main, .hero, header"); return { top: b.top, h: h ? h.getBoundingClientRect().top : null }; });
  check("トップ：お知らせの位置が、画面の上のほう", place.top < 900, JSON.stringify(place));
  await page.screenshot({ path: `${OUT}/p_top.png`, fullPage: false });

  // ===== ギャラリー・スタンプラリー =====
  for (const [path, key] of [["/gallery/index.html", "gallery"], ["/rally/index.html", "rally"]]) {
    await open(path);
    const shown = await page.locator("#siteNotices").evaluate((e) => !e.hidden);
    check(`${key}：お知らせが出る`, shown && (await page.locator("#siteNotices .site-notice").count()) === 5);
    check(`${key}：サーバーに、ページ名（${key}）を送る`, st.calls.some((c) => c.fn === "site_notices_for" && c.body.p_page === key), JSON.stringify(st.calls.map((c) => c.fn + ":" + (c.body.p_page || ""))));
  }
  // ページごとに、出し分ける
  st.list = [mk(1, { title: "トップだけ", pages: ["top"] }), mk(2, { title: "ギャラリーとアンケート", pages: ["gallery", "survey"] })];
  await open("/index.html");
  check("出し分け：トップには、トップ用だけ", (await page.locator("#siteNotices .site-notice").count()) === 1 && /トップだけ/.test(await text("#siteNotices")));
  await open("/gallery/index.html");
  check("出し分け：ギャラリーには、ギャラリー用だけ", (await page.locator("#siteNotices .site-notice").count()) === 1 && /ギャラリーとアンケート/.test(await text("#siteNotices")));
  await open("/rally/index.html");
  check("出し分け：対象のないページには、出ない", await page.locator("#siteNotices").evaluate((e) => e.hidden));

  // ===== 取得できないとき =====
  for (const mode of ["404", "500", "object"]) {
    st.noticeMode = mode; st.list = [mk(1)];
    await open("/index.html");
    check(`お知らせが取れないとき（${mode}）：何も出ない・ページは動く`, (await page.locator("#siteNotices").evaluate((e) => e.hidden)) && (await page.locator("h1").count()) > 0);
  }
  st.noticeMode = "hang";
  await open("/index.html");
  check("お知らせの返事がないとき：何も出ない・ページは動く", (await page.locator("#siteNotices").evaluate((e) => e.hidden)) && (await page.locator("h1").count()) > 0);
  st.noticeMode = "ok"; st.list = [];
  await open("/index.html");
  check("お知らせが0件：何も出ない", await page.locator("#siteNotices").evaluate((e) => e.hidden));

  // ===== スマホの幅（長いタイトル・本文・リンク）=====
  st.list = [mk(1, { title: "あ".repeat(80), body: "長い本文です。".repeat(200), link_url: "https://example.com/" + "a".repeat(300), link_label: "い".repeat(40), style: "important" }), mk(2, { title: "Averyveryverylongasciititlewithoutanyspacesatall".repeat(2), body: "x".repeat(120) })];
  await page.setViewportSize({ width: 360, height: 740 });
  for (const p of ["/index.html", "/gallery/index.html", "/survey/index.html?participant_id=P-0001", "/rally/index.html"]) {
    await open(p);
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    check(`スマホ幅：${p.split("?")[0]} は、横にはみ出さない`, o.sw <= o.iw + 1, JSON.stringify(o));
  }
  await open("/index.html");
  await page.locator("#siteNotices").scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${OUT}/p_top_mobile.png`, fullPage: false });
  await page.setViewportSize({ width: 1100, height: 900 });

  // ===== アンケートの受け付け終了 =====
  st.list = [mk(1, { title: "アンケートのお知らせ", body: "本文", link_url: null })];
  const lead = async () => text("#lead");
  const formShown = async () => !(await page.locator("#surveyForm").evaluate((e) => e.hidden));
  const note = async () => page.locator("#surveyDeadline").evaluate((e) => ({ hidden: e.hidden, text: e.textContent }));
  // 受け付け中・終了日あり
  st.config = { ...st.config, survey_open: true, survey_close_at: "2026-12-31T15:00:00+00:00" };
  await open("/survey/index.html?participant_id=P-0001");
  let n = await note();
  check("アンケート：受け付け中は、フォームが出る", await formShown());
  check("アンケート：終了日の案内（12月31日まで）", !n.hidden && /12月31日まで受け付けています/.test(n.text), JSON.stringify(n));
  check("アンケート：お知らせも出る（survey）", (await page.locator("#siteNotices .site-notice").count()) === 1 && st.calls.some((c) => c.fn === "site_notices_for" && c.body.p_page === "survey"));
  // 終了日の翌日0時（日本時間）ちょうど＝1月1日0:00 → 受け付けは、12月31日の23:59:59まで
  st.config = { ...st.config, survey_close_at: "2026-12-24T15:00:00+00:00" };
  await open("/survey/index.html?participant_id=P-0001");
  n = await note();
  check("アンケート：終了日が12月24日なら、「12月24日まで」", !n.hidden && /12月24日まで/.test(n.text), JSON.stringify(n));
  // 終了
  st.config = { ...st.config, survey_open: false, survey_close_at: "2026-12-20T15:00:00+00:00" };
  await open("/survey/index.html?participant_id=P-0001");
  check("アンケート：受け付け終了のときは、フォームが出ない", !(await formShown()));
  check("アンケート：受け付け終了の文言", /アンケートの受け付けは終了しました。ご参加ありがとうございました。/.test(await lead()), await lead());
  n = await note();
  check("アンケート：受け付け終了のときは、終了日の案内を出さない", n.hidden);
  // 終了していて、しかも、まだ達成していない人にも、終了のお知らせ
  st.completed = false;
  await open("/survey/index.html?participant_id=P-0001");
  check("アンケート：終了＋未達成でも、終了の文言", /受け付けは終了しました/.test(await lead()), await lead());
  st.completed = true;
  // SQLが古い（終了日の項目がない）・取得できない
  st.config = { phase: "open", required: 3 };
  await open("/survey/index.html?participant_id=P-0001");
  n = await note();
  check("アンケート：古いSQL（項目なし）では、これまでどおり、受け付ける", (await formShown()) && n.hidden);
  st.config = { ...st.config, survey_open: true, survey_close_at: "2026-12-31T15:00:00+00:00" };
  for (const mode of ["404", "500"]) {
    st.configMode = mode;
    await open("/survey/index.html?participant_id=P-0001");
    n = await note();
    check(`アンケート：rally_config が取れない（${mode}）ときも、受け付ける`, (await formShown()) && n.hidden);
  }
  st.configMode = "ok";
  // 期限が過ぎているのに、受け付け中と返ってきたとき（時計のずれ）：案内は出さない
  st.config = { ...st.config, survey_open: true, survey_close_at: "2026-12-01T15:00:00+00:00" };
  await open("/survey/index.html?participant_id=P-0001");
  n = await note();
  check("アンケート：過去の日付の案内は、出さない", (await formShown()) && n.hidden, JSON.stringify(n));
  // 入力している間に、終わった（送信したら survey_closed）
  st.config = { ...st.config, survey_open: true, survey_close_at: "2026-12-31T15:00:00+00:00" };
  st.submit = "survey_closed";
  await open("/survey/index.html?participant_id=P-0001");
  await page.check('input[name="workshop"][value="attended"]');
  await page.selectOption("#satisfaction", "5");
  for (const name of ["visitedNewPlace", "checksBoards", "sawOtherNotices"]) await page.check(`input[name="${name}"][value="yes"]`);
  await page.click("#submitBtn");
  await page.waitForFunction(() => /受け付けは終了しました/.test(document.getElementById("lead").textContent), null, { timeout: 5000 }).catch(() => {});
  check("アンケート：送信したとき終了していたら、終了の文言", /アンケートの受け付けは終了しました/.test(await lead()) && !(await formShown()), await lead());
  const sub = st.calls.find((c) => c.fn === "submit_survey" || c.fn === "submit_survey_group");
  check("アンケート：送信の引数に、参加者IDが入る", sub && sub.body.p_participant_id === "P-0001" && sub.body.p_satisfaction === 5, JSON.stringify(sub && sub.body).slice(0, 200));
  // 通常の送信（ok）
  st.submit = "ok";
  await open("/survey/index.html?participant_id=P-0002");
  await page.check('input[name="workshop"][value="attended"]');
  await page.selectOption("#satisfaction", "4");
  for (const name of ["visitedNewPlace", "checksBoards", "sawOtherNotices"]) await page.check(`input[name="${name}"][value="no"]`);
  await page.click("#submitBtn");
  await page.waitForFunction(() => /送信ありがとうございました/.test(document.getElementById("lead").textContent), null, { timeout: 5000 }).catch(() => {});
  check("アンケート：通常の送信は、これまでどおり、完了する", /送信ありがとうございました/.test(await lead()), await lead());

  check("ページのエラーがない", errors.length === 0, errors.join(" | "));
  return C.result();
}
