// 只有引用團購文的 +1 才成單與回覆：cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only firestore --project demo-gb "node test/gb-strict-plus.test.js"
process.env.GB_TEST_HOOKS = "1"; process.env.LINE_GB_ACCESS_TOKEN = "x"; process.env.LINE_GB_CHANNEL_SECRET = "x"; process.env.GCLOUD_PROJECT = "demo-gb";
const assert = require("assert");
require("firebase-admin/app").initializeApp({ projectId: "demo-gb" });
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const RealDate = Date, noon = new Date(); noon.setUTCHours(4, 0, 0, 0);   // 固定在台灣中午，避開安靜時段
global.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(noon.getTime()); } static now() { return noon.getTime(); } };
let replies = []; const real = global.fetch;
global.fetch = async (u, o) => { u = String(u); if (!u.includes("api.line.me")) return real(u, o);
  if (u.includes("/reply")) replies.push(JSON.parse(o.body).messages[0].text);
  return { ok: true, status: 200, text: async () => JSON.stringify(u.includes("/member/") ? { displayName: "客人" } : {}), json: async () => ({}) }; };
const { handleEvent, matchDraftsForCampaign } = require("../groupbuy").__purge, db = getFirestore(), G = "C" + "a".repeat(32);
let n = 0;
async function say(text, quoted, user) { replies = []; const id = "9000" + (++n);
  await handleEvent({ type: "message", replyToken: "r", timestamp: Date.now(), source: { type: "group", groupId: G, userId: user || "U" + n }, message: { type: "text", id, text, ...(quoted ? { quotedMessageId: quoted } : {}) } }, db);
  const o = await db.collection("gb_orders").where("source_message_id", "==", id).get(), p = await db.collection("gb_pending_plus").doc(id).get();
  return { id, order: o.empty ? null : o.docs[0].data().campaign_id, pend: p.exists ? p.data().status + "｜" + p.data().reason : null, reply: replies.length }; }
(async () => {
  const camp = (x) => ({ title: "蛋塔", base_title: "蛋塔", status: "open", price: 100, available_stores: ["meide"], per_user_limit: 10, min_qty: 0, success_rule: "guarantee", ordered_qty: 0, ordered_by_store: {}, end_time: Timestamp.fromMillis(Date.now() + 864e5), description: "", ...x });
  await db.doc("gb_bot_groups/" + G).set({ status: "approved", mode: "store_listen", store: "meide" });
  await db.doc("gb_campaigns/c1").set(camp({ short: "N6R8" })); await db.doc("gb_campaigns/old").set(camp({ title: "舊團", status: "closed" })); await db.doc("gb_campaigns/dr").set(camp({ status: "draft" }));
  const map = (id, cid, x) => db.doc("gb_post_map/" + id).set({ campaign_id: cid, store: "meide", ...x });
  await map("link", "c1"); await map("staff", "c1", { learned_by: "uid1" }); await map("img", "c1", { via: "media", media_dist: 0 }); await map("desc", "c1", { via: "desc" }); await map("auto", "c1", { learned_by: "auto:open_match" }); await map("closed", "old"); await map("draft", "dr");
  let r;
  for (const q of ["link", "staff"]) { r = await say("+1", q); assert.ok(r.order === "c1" && !r.pend && r.reply === 1, q + JSON.stringify(r)); }
  const first = r.id;
  for (const [t, q] of [["+1", null], ["+1 #N6R8 蛋塔", null], ["蛋塔+2", null], ["+1", "img"], ["+1", "desc"], ["+1", "auto"], ["+1", "unknown"], ["+1", first], ["+1", "draft"]]) {
    r = await say(t, q); assert.ok(!r.order && /^pending/.test(r.pend || "") && r.reply === 0, `${t} 引用 ${q}：` + JSON.stringify(r)); }
  r = await say("+1", "closed"); assert.ok(!r.order && !r.pend && r.reply === 1, "確定已截單要回" + JSON.stringify(r));
  r = await say("大家晚安", null); assert.ok(!r.order && !r.pend && !r.reply);
  assert.strictEqual((await db.collection("gb_orders").get()).size, 2);
  console.log("✅ 群組 +1 只認團購文 全部通過"); process.exit(0);
})().catch((e) => { console.error("❌", e); process.exit(1); });
