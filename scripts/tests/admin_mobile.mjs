// 管理画面の新しい画面を、スマホの幅（390px）で開いて、はみ出し・重なりがないかを確かめる。
import { BASE, makeState, install, makeChecker } from "./mock.mjs";
import os from "node:os";
const OUT = process.env.TEST_OUT || os.tmpdir();   // スクリーンショットの保存先（初期：一時フォルダ）

export default async function run(page, ui) {
  const st = makeState(), C = makeChecker("admin_mobile"), { check } = C;
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  let dialogs = []; page.on("dialog", async (d) => { dialogs.push(d.message()); await d.accept(); });
  await install(page, st);
  await page.setViewportSize({ width: 390, height: 844 });
  const go = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(250); };
  const shot = async (name) => page.screenshot({ path: `${OUT}/m_${name}.png`, fullPage: true });
  // ページ全体が、横にはみ出していないか（表の中だけが横に動くのは、かまわない）
  const overflow = async () => page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  const wide = async (name) => { const o = await overflow(); check(`${name}：ページが横にはみ出さない`, o.sw <= o.iw + 1, JSON.stringify(o)); };
  // どの要素が、はみ出しているか
  const culprits = async () => page.evaluate(() => {
    const iw = window.innerWidth, out = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > iw + 1 && !el.closest(".table-wrap") && !el.closest("dialog:not([open])") && getComputedStyle(el).position !== "fixed") out.push((el.id ? "#" + el.id : el.tagName.toLowerCase() + "." + String(el.className).split(" ")[0]) + ":" + Math.round(r.right));
    }
    return out.slice(0, 8);
  });

  await page.goto(BASE + "/admin/#menu");
  await page.waitForSelector("#adminMenu:not([hidden])");
  await page.waitForSelector("#menuAlerts:not([hidden])");
  await wide("メニュー"); await shot("menu");

  await go("#shipping");
  await page.waitForSelector("#shipMain:not([hidden])");
  await page.waitForSelector("#shipRows tr");
  await wide("発送"); if ((await overflow()).sw > 391) console.log("shipping culprits", await culprits());
  await shot("shipping");
  // 発送先の編集ダイアログ
  await page.click("#shipPiiToggle");
  await page.locator("#shipRows tr").first().locator("button").first().click().catch(() => {});
  await page.waitForTimeout(250);
  const dlgOpen = await page.evaluate(() => { const d = document.getElementById("shipEditDialog"); return d && d.open; });
  if (dlgOpen) {
    const box = await page.evaluate(() => { const r = document.getElementById("shipEditDialog").getBoundingClientRect(); return { l: r.left, r: r.right, w: window.innerWidth }; });
    check("発送：編集ダイアログが、画面に収まる", box.l >= 0 && box.r <= box.w + 1, JSON.stringify(box));
    await page.screenshot({ path: `${OUT}/m_shipedit.png` });
    await page.evaluate(() => document.getElementById("shipEditDialog").close());
  } else { check("発送：編集ダイアログが開く", false, "closed"); }

  await go("#notices");
  await page.waitForSelector("#noticeRows tr");
  await wide("お知らせ"); if ((await overflow()).sw > 391) console.log("notices culprits", await culprits());
  await shot("notices");
  await page.click("#noticeNew");
  await page.waitForTimeout(250);
  const nb = await page.evaluate(() => { const d = document.getElementById("noticeDialog"); const r = d.getBoundingClientRect(); return { open: d.open, l: r.left, r: r.right, w: window.innerWidth, h: r.height, vh: window.innerHeight }; });
  check("お知らせ：作成ダイアログが、画面の幅に収まる", nb.open && nb.l >= 0 && nb.r <= nb.w + 1, JSON.stringify(nb));
  await page.screenshot({ path: `${OUT}/m_noticedlg.png` });
  await page.evaluate(() => document.getElementById("noticeDialog").close());

  await go("#report");
  await page.waitForSelector("#reportBody:not([hidden])");
  await wide("まとめ"); if ((await overflow()).sw > 391) console.log("report culprits", await culprits());
  await shot("report");

  await go("#system");
  await page.waitForSelector("#systemMain:not([hidden])");
  await wide("システム"); if ((await overflow()).sw > 391) console.log("system culprits", await culprits());
  await shot("system");

  check("ページのエラーがない", errors.length === 0, errors.join(" | "));
  return C.result();
}
