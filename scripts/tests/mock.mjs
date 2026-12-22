// テスト用の偽のサーバー（Supabase）。本物には、何も送らない。Playwright（または、互換のブラウザ操作の道具）の page から使う。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BASE = process.env.TEST_BASE || "http://127.0.0.1:8792";   // テスト用に、サイトを配信しているアドレス（run_browser.mjs が決める）
export const SUPA = "https://fpladaqrgrbpgwwvbier.supabase.co";
const STUB = fs.readFileSync(path.join(HERE, "supabase-stub.js"), "utf8");
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "content-range" };
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

export function fakeSession() {
  const now = Math.floor(Date.now() / 1000);
  const jwt = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "00000000-0000-0000-0000-0000000000aa", role: "authenticated", aud: "authenticated", exp: now + 3600 })}.sig`;
  return { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: "r", user: { id: "00000000-0000-0000-0000-0000000000aa", aud: "authenticated", role: "authenticated", email: "owner@example.com" } };
}

export function makeState() {
  const now = Date.now();
  const ship = (id, ago, extra = {}) => ({ participant_id: id, created_at: iso(now - ago * DAY), recipient_name: `試験 ${id}`, postal_code: "101-0032", address: `東京都千代田区岩本町${id}`, phone: "0312345678", email: `${id.toLowerCase()}@example.com`.replace("-", ""), consent: true, privacy_version: "v2026-12-03", admin_note: null, ...extra });
  const st = {
    calls: [], failNext: null, downloads: 0,
    ships: [ship("P-0001", 3), ship("P-0002", 8), ship("P-0003", 60), ship("P-0004", 70), ship("P-0005", 4)],
    status: {
      "P-0002": { participant_id: "P-0002", shipped_at: iso(now - 5 * DAY), erased_at: null, updated_at: iso(now), updated_by: null },
      "P-0003": { participant_id: "P-0003", shipped_at: iso(now - 52 * DAY), erased_at: null, updated_at: iso(now), updated_by: null },
      "P-0004": { participant_id: "P-0004", shipped_at: iso(now - 63 * DAY), erased_at: null, updated_at: iso(now), updated_by: null },
      "P-0009": { participant_id: "P-0009", shipped_at: iso(now - 20 * DAY), erased_at: iso(now - 2 * DAY), updated_at: iso(now), updated_by: null }
    },
    surveys: [],
    excluded: new Set(["P-0005"]),
    policy: { survey_end_date: null, survey_close_at: null, pii_erase_days: null, pii_erase_deadline: null, updated_at: null },
    notices: [], nextNotice: 1,
    admins: [{ email: "owner@example.com", created_at: iso(now - 90 * DAY), last_seen_at: iso(now - 60000), is_me: true }, { email: "staff@example.com", created_at: iso(now - 30 * DAY), last_seen_at: null, is_me: false }],
    backup: { last_at: null, last_nopii_at: null },
    features: { audit_log: true, public_counts: true, party: true, operations: true },
    sheets: { polled_at: iso(now - 4 * 60000), exported_at: iso(now - 3600000) },
    passwordError: null
  };
  for (const id of ["P-0001", "P-0002", "P-0003", "P-0004", "P-0005", "P-0009"]) {
    st.surveys.push({ id: st.surveys.length + 1, participant_id: id, submitted_at: iso(now - 4 * DAY), satisfaction: 5, comment: `感想 ${id}`, motivation: null, prize_requested: true, prize_sets: id === "P-0002" ? 2 : 1 });
  }
  return st;
}

export const statsFixture = () => {
  const daily = [];
  for (let d = 9; d <= 23; d++) daily.push({ date: `2026-12-${String(d).padStart(2, "0")}`, new_participants: (d * 3) % 9 + 1, scans: (d * 7) % 23 + 5, completers: d % 4, surveys: d % 3 });
  daily.splice(4, 1); // 抜けた日（0件の日）
  return {
    summary: { participants: 48, completers: 20, required: 3, total_scans: 210, rescans: 33, surveys: 14, prize_requests: 12, avg_satisfaction: 4.5, excluded_participants: 2 },
    funnel: [1, 2, 3, 4, 5, 6].map((n, i) => ({ stamps: n, exact: [14, 9, 6, 5, 3, 11][i], at_least: [48, 34, 25, 19, 14, 11][i], ratio: [1, .71, .52, .4, .29, .23][i] })),
    workshop: [{ label: "参加した", responses: 8, avg_satisfaction: 4.6, prize_requests: 7 }, { label: "参加していない", responses: 5, avg_satisfaction: 4.2, prize_requests: 4 }, { label: "わからない／覚えていない", responses: 1, avg_satisfaction: 5, prize_requests: 1 }],
    spots: Array.from({ length: 14 }, (_, i) => ({ board_no: i + 1, stamp_name: `No.${String(i + 1).padStart(2, "0")} 長い名前の掲示板の場所 ${i + 1}`, total_scans: 40 - i * 2, unique_participants: 30 - i, rescans: i, claimed_participants: 28 - i * 2, acquisition_rate: (28 - i * 2) / 48 })),
    daily: daily.reverse(),
    satisfaction: [{ score: 5, count: 9 }, { score: 4, count: 4 }, { score: 3, count: 1 }],
    survey_yesno: [{ label: "普段行かない場所に足を運んだ", yes: 10, no: 3, unanswered: 1 }]
  };
};

// 偽のサーバーの、関数（RPC）。本物の SQL（sql/update_2026-12-23.sql）と、同じ名前・同じ引数・同じ戻り値・同じエラーにしてある
export function rpcTable(st) {
  const now = () => Date.now();
  const rows = () => st.ships.filter((s) => !st.status[s.participant_id]?.erased_at);
  const dueRows = (days, deadline) => rows().filter((s) => {
    const p = st.status[s.participant_id];
    if (days && p?.shipped_at && new Date(p.shipped_at).getTime() + days * DAY <= now()) return true;
    if (deadline && new Date(`${deadline}T00:00:00+09:00`).getTime() <= now()) return true;
    return false;
  });
  const err = (message, extra = {}) => ({ __status: 400, body: { message, code: "P0001", details: null, hint: null, ...extra } });
  const erase = (ids) => { let n = 0; for (const id of ids) { const i = st.ships.findIndex((s) => s.participant_id === id); if (i >= 0) { st.ships.splice(i, 1); st.status[id] = { ...(st.status[id] || { participant_id: id, shipped_at: null }), erased_at: iso(now()), updated_at: iso(now()) }; n++; } } return n; };
  const prizeNums = () => {
    const live = rows();
    const shipped = live.filter((s) => st.status[s.participant_id]?.shipped_at);
    return {
      requested: 6, with_address: live.length, unshipped: live.length - shipped.length, shipped_with_address: shipped.length,
      erased: Object.values(st.status).filter((x) => x.erased_at).length,
      due_soon: shipped.filter((s) => now() - new Date(st.status[s.participant_id].shipped_at).getTime() >= 50 * DAY).length,
      overdue: shipped.filter((s) => now() - new Date(st.status[s.participant_id].shipped_at).getTime() >= 60 * DAY).length,
      policy: st.policy
    };
  };
  return {
    is_admin: () => true,
    admin_log_event: (b) => null,
    admin_stats: () => statsFixture(),
    admin_prize_policy: () => st.policy,
    admin_set_prize_policy: (b) => {
      if (b.p_pii_erase_days != null && (b.p_pii_erase_days < 1 || b.p_pii_erase_days > 365)) return err("invalid erase days");
      if (b.p_pii_erase_deadline && (!b.p_survey_end_date || b.p_survey_end_date >= b.p_pii_erase_deadline)) return err("invalid policy order");
      const due = dueRows(b.p_pii_erase_days, b.p_pii_erase_deadline);
      if (due.length && !b.p_confirm_erase) return err("erase would run", { details: JSON.stringify({ n: due.length, unshipped: due.filter((s) => !st.status[s.participant_id]?.shipped_at).length }) });
      st.policy = { survey_end_date: b.p_survey_end_date, survey_close_at: b.p_survey_end_date ? new Date(`${b.p_survey_end_date}T00:00:00+09:00`).getTime() + DAY && iso(new Date(`${b.p_survey_end_date}T00:00:00+09:00`).getTime() + DAY) : null, pii_erase_days: b.p_pii_erase_days, pii_erase_deadline: b.p_pii_erase_deadline, updated_at: iso(now()) };
      if (due.length) erase(due.map((s) => s.participant_id));
      return st.policy;
    },
    admin_set_shipped: (b) => {
      let n = 0;
      for (const id of b.p_participant_ids) {
        if (!st.ships.some((s) => s.participant_id === id) || st.status[id]?.erased_at) continue;
        const cur = st.status[id]?.shipped_at || null;
        const at = b.p_shipped ? iso(b.p_date ? new Date(`${b.p_date}T12:00:00+09:00`).getTime() : now()) : null;
        if ((cur === null) !== (at === null) || (cur && at && cur !== at)) { st.status[id] = { participant_id: id, shipped_at: at, erased_at: null, updated_at: iso(now()) }; n++; }
      }
      return { changed: n };
    },
    admin_erase_shipping: (b) => ({ erased: erase(b.p_participant_ids) }),
    admin_update_shipping: (b) => {
      const s = st.ships.find((x) => x.participant_id === b.p_participant_id);
      if (!s) return err("no shipping");
      if (!/^[0-9]{3}-?[0-9]{4}$/.test(b.p_postal_code || "")) return err("invalid postal");
      if (!/^[0-9]{10,11}$/.test(b.p_phone || "")) return err("invalid phone");
      Object.assign(s, { recipient_name: b.p_recipient_name, postal_code: b.p_postal_code, address: b.p_address, phone: b.p_phone, email: b.p_email, admin_note: b.p_admin_note });
      return { participant_id: s.participant_id };
    },
    admin_clear_survey_text: (b) => { let n = 0; for (const id of b.p_participant_ids) { const r = st.surveys.find((x) => x.participant_id === id); if (r && (r.comment || r.motivation)) { r.comment = null; r.motivation = null; n++; } } return { cleared: n }; },
    admin_notice_save: (b) => {
      if (!b.p_title || b.p_title.length > 80) return err("invalid title");
      if (!b.p_pages || !b.p_pages.length) return err("invalid pages");
      if (b.p_id == null) {
        const n = { id: st.nextNotice++, title: b.p_title, body: b.p_body || "", link_url: b.p_link_url, link_label: b.p_link_url ? (b.p_link_label || "詳しく見る") : null, pages: [...b.p_pages].sort(), show_from: b.p_show_from, show_until: b.p_show_until, enabled: b.p_enabled !== false, style: b.p_style || "info", sort_order: b.p_sort_order ?? 0, created_at: iso(now()), updated_at: iso(now()) };
        st.notices.push(n); return n.id;
      }
      const n = st.notices.find((x) => x.id === b.p_id); if (!n) return err("no such notice");
      Object.assign(n, { title: b.p_title, body: b.p_body || "", link_url: b.p_link_url, link_label: b.p_link_url ? (b.p_link_label || "詳しく見る") : null, pages: [...b.p_pages].sort(), show_from: b.p_show_from, show_until: b.p_show_until, enabled: b.p_enabled !== false, style: b.p_style || "info", sort_order: b.p_sort_order ?? 0 });
      return n.id;
    },
    admin_notice_delete: (b) => { const i = st.notices.findIndex((x) => x.id === b.p_id); if (i >= 0) st.notices.splice(i, 1); return i >= 0; },
    admin_system_status: () => ({
      now: iso(now()), db_bytes: 31 * 1048576, features: st.features, sheets: st.sheets, admins: st.admins, backup: st.backup,
      counts: { scan_events: 210, stamp_claims: 120, survey_responses: st.surveys.length, prize_shipping: st.ships.length, boards: 60 }, prize: prizeNums()
    }),
    admin_add_admin: (b) => {
      if (!/^[^@\s]+@[^@\s]+\.[a-z]+$/i.test(b.p_email || "")) return err("invalid email");
      if (b.p_email === "nobody@example.com") return err("no such user");
      if (st.admins.some((a) => a.email === b.p_email)) return "exists";
      st.admins.push({ email: b.p_email, created_at: iso(now()), last_seen_at: null, is_me: false }); return "added";
    },
    admin_remove_admin: (b) => {
      const a = st.admins.find((x) => x.email === b.p_email);
      if (!a) return err("no such user");
      if (a.is_me) return err("cannot remove self");
      st.admins = st.admins.filter((x) => x !== a); return "removed";
    },
    admin_audit_list: () => ({ rows: [], has_more: false, emails: [] }),
    rally_config: () => ({ phase: "open", open_at: "2026-12-08T15:00:00+00:00", close_at: "2026-12-31T15:00:00+00:00", required: 3, fish_order: ["namazu", "koi", "medaka", "funa", "dojo", "haze"] }),
    admin_rally_schedule: () => ({ now: iso(now()), scan_phase: "open", time_phase: "open", override: null, open_at: "2026-12-08T15:00:00+00:00", close_at: "2026-12-31T15:00:00+00:00", purge_at: "2026-12-08T14:59:59+00:00", purged_at: null, pending: {}, archives: [] })
  };
}

// GET /rest/v1/<table>：表の中身（Range ヘッダーで、範囲を切る）
export function tableRows(st, table) {
  const lowerIds = (a) => a;
  switch (table) {
    case "prize_shipping": return st.ships;
    case "prize_status": return Object.values(st.status);
    case "survey_responses": return st.surveys;
    case "excluded_participants": return [...st.excluded].map((id) => ({ participant_id: id, reason: "test", created_at: iso(Date.now()) }));
    case "site_notices": return [...st.notices].sort((a, b) => a.sort_order - b.sort_order || b.id - a.id);
    case "scan_events": case "stamp_claims": case "v_admin_participants": case "v_admin_scans": return lowerIds([]);
    default: return null;
  }
}

// 偽のサーバーを、ブラウザ（page の context）に取り付ける。状態 st は、テストから、読み書きできる
export async function install(page, st, { session = true, cdn = true } = {}) {
  const ctx = page.context();
  if (cdn) await ctx.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/javascript" }, body: STUB }));
  await ctx.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/, (r) => r.fulfill({ status: 200, headers: { "content-type": "text/css" }, body: "" }));
  const handlers = rpcTable(st);
  await ctx.route(SUPA + "/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const json = (data, status = 200, extra = {}) => route.fulfill({ status, headers: { ...CORS, "content-type": "application/json", ...extra }, body: data === undefined ? "" : JSON.stringify(data) });
    if (url.pathname.startsWith("/auth/v1/user")) {
      let body = {}; try { body = JSON.parse(req.postData() || "{}"); } catch (e) {}
      st.calls.push({ fn: "auth.updateUser", body: { ...body, password: body.password ? "***" : undefined } });
      if (st.passwordError) return json({ code: st.passwordError, msg: "mock " + st.passwordError }, 422);
      return json({ id: "u", email: "owner@example.com" });
    }
    const rpc = url.pathname.match(/\/rest\/v1\/rpc\/(\w+)/);
    if (rpc) {
      const fn = rpc[1]; let body = {}; try { body = JSON.parse(req.postData() || "{}"); } catch (e) {}
      st.calls.push({ fn, body });
      if (st.failNext === fn) { st.failNext = null; return json({ message: "mock error: " + fn, code: "P0001" }, 400); }
      if (!handlers[fn]) return json({ code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` }, 404);
      const r = await handlers[fn](body);
      if (r && r.__status) return json(r.body, r.__status);
      return json(r === undefined ? null : r);
    }
    const table = url.pathname.split("/").pop();
    const all = tableRows(st, table);
    if (!all) return json({ code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` }, 404);
    st.calls.push({ fn: "GET " + table, body: {} });
    const range = req.headers()["range"]; let out = all;
    if (range) { const [a, b] = range.split("-").map(Number); out = all.slice(a, b + 1); }
    return json(out);
  });
  if (session) await ctx.addInitScript((s) => { try { localStorage.setItem("sb-fpladaqrgrbpgwwvbier-auth-token", JSON.stringify(s)); } catch (e) {} }, fakeSession());
}

export function makeChecker(label) {
  let ok = 0, ng = 0; const fails = [];
  return {
    check(name, cond, detail = "") { if (cond) ok++; else { ng++; fails.push(name + (detail ? " :: " + String(detail).slice(0, 200) : "")); } },
    result() { return { label, ok, ng, fails }; }
  };
}
