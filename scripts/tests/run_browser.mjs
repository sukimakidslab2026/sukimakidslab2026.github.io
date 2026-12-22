// ブラウザのテストを動かす道具。サイトのフォルダを、自分で配信して（本物の Supabase には、つながない）、
// 偽の Supabase（mock.mjs）を付けた Chromium で、テストを実行します。
//
// 使い方（くわしくは README.md）：
//   node scripts/tests/run_browser.mjs                      すべてのテストを動かす
//   node scripts/tests/run_browser.mjs admin_ops            指定したテストだけ（admin_ops / admin_mobile / public_notices）
//   node scripts/tests/run_browser.mjs --serve-only         サイトを配信するだけ（Ctrl+C で止める。ブラウザで、手で確かめたいとき）
//
// 必要なもの：Node.js 18以上と、playwright（`npm install --no-save playwright` と `npx playwright install chromium`）。
// 環境変数：TEST_OUT＝スクリーンショットの保存先（初期：一時フォルダ）、PLAYWRIGHT_MODULE＝playwright の場所（初期：自動で探す）、
//           TEST_PORT＝--serve-only のときの、ポート番号（初期：8792）
//
// ※ このファイル（run_browser.mjs）は、作った環境では、Playwright では動かして確かめられていません（配信の部分だけ確認済み）。
//    テストの中身（admin_ops.mjs など）は、同じ API（Playwright の互換版）で、動かして確かめてあります。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const ALL = ["admin_ops", "admin_mobile", "public_notices"];
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2"
};

function serve(port = 0) {
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, "http://localhost").pathname); } catch (e) { res.writeHead(400); return res.end("bad request"); }
    if (p.endsWith("/")) p += "index.html";
    const file = path.join(ROOT, p);
    // サイトのフォルダの外・隠しファイル・非公開のフォルダは、配信しない
    const rel = path.relative(ROOT, file);
    const blocked = rel.startsWith("..") || rel.split(path.sep).some((s) => s.startsWith(".")) || /^(qr[\\/]boards|private)([\\/]|$)/.test(rel);
    if (blocked || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); return res.end("File not found"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright", "playwright-core"].filter(Boolean);
  for (const c of candidates) {
    try { const m = await import(c.startsWith("/") ? pathToFileURL(c).href : c); if (m.chromium) return m; } catch (e) { /* 次の候補へ */ }
  }
  console.error("playwright が見つかりません。次を実行してください：\n  cd scripts/tests && npm install --no-save playwright && npx playwright install chromium");
  process.exit(2);
}

const args = process.argv.slice(2);
const serveOnly = args.includes("--serve-only");
const names = args.filter((a) => !a.startsWith("--"));
for (const n of names) if (!ALL.includes(n)) { console.error(`テストの名前が、分かりません：${n}（${ALL.join(" / ")}）`); process.exit(2); }

const { server, base } = await serve(serveOnly ? Number(process.env.TEST_PORT || 8792) : 0);
process.env.TEST_BASE = base;   // mock.mjs が、読み込まれる前に決める
if (serveOnly) { console.log(`サイトを配信しています：${base}/（Ctrl+C で止めます）`); }
else {
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  let ng = 0;
  for (const name of names.length ? names : ALL) {
    const context = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo" });
    const page = await context.newPage();
    console.log(`\n=== ${name} ===`);
    try {
      const mod = await import(pathToFileURL(path.join(HERE, `${name}.mjs`)).href);
      const r = await mod.default(page, {});
      console.log(`${r.label}：成功 ${r.ok} 件・失敗 ${r.ng} 件`);
      for (const f of r.fails) console.log(`  × ${f}`);
      ng += r.ng;
    } catch (e) { console.log(`  × 実行できませんでした：${e && e.stack || e}`); ng += 1; }
    await context.close();
  }
  await browser.close();
  server.close();
  console.log(ng ? `\n失敗があります（${ng}）` : "\nすべて成功しました");
  process.exit(ng ? 1 : 0);
}
