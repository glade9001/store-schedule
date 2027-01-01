// ===== 許願・回報（2027-01-01，前端 wish-page.js）=====
// 新的「東西壞了」→ 通知系統管理員（另外兩種不發，只列在首頁「要處理的事」）；管理員回覆 → 通知寫的人。
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { getFirestore } = require("firebase-admin/firestore");
const { VAPID_PRIVATE, sendOrQueuePush } = require("./common");

const STATUS = { doing: "會做", done: "做好了", skip: "先不做" };
const ms = (t) => (t && t.toMillis ? t.toMillis() : 0);

/** 這次寫入要通知誰、說什麼；不用通知回 null（純函式，測試用） */
function wishNotice(before, after) {
  if (!after) return null;
  if (!before) return after.kind === "bug" && after.status === "new"
    ? { to: "admin", payload: { title: "🔧 有人回報東西壞了", body: `${after.empName || ""}：${String(after.text || "").slice(0, 120)}`, url: "wish.html", tag: "wish-bug" } } : null;
  if (!STATUS[after.status] || !ms(after.repliedAt) || ms(after.repliedAt) === ms(before.repliedAt)) return null;
  return { to: after.uid, payload: { title: `💡 你的許願・回報：${STATUS[after.status]}`, body: String(after.reply || "").slice(0, 300), url: "wish.html?tab=mine", tag: "wish-reply" } };
}
exports.onWish = onDocumentWritten({ document: "wishes/{id}", region: "asia-east1", secrets: [VAPID_PRIVATE] }, async (event) => {
  const b = event.data.before, a = event.data.after;
  const n = wishNotice(b.exists ? b.data() : null, a.exists ? a.data() : null);
  if (!n) return;
  const db = getFirestore();
  const uids = n.to === "admin" ? (await db.collection("users").where("permission", "==", "admin").get()).docs.filter((d) => d.data().disabled !== true).map((d) => d.id) : [n.to];
  await sendOrQueuePush(db, uids, n.payload, VAPID_PRIVATE.value(), false);
});

/** 結案（做好了／先不做）90 天後刪掉截圖，文字保留 */
async function purgeWishShots(db, now) {
  const cut = (now || Date.now()) - 90 * 864e5;
  const snap = await db.collection("wishes").where("hasShot", "==", true).get();
  let n = 0;
  for (const d of snap.docs) {
    const x = d.data();
    if (!["done", "skip"].includes(x.status) || !ms(x.repliedAt) || ms(x.repliedAt) > cut) continue;
    await db.collection("wishShots").doc(d.id).delete();
    await d.ref.update({ hasShot: false });
    n++;
  }
  return n;
}
// 不可列舉：index.js 用 Object.assign 匯出，只讓雲端看到 onWish
Object.defineProperty(exports, "purgeWishShots", { value: purgeWishShots });
Object.defineProperty(exports, "wishNotice", { value: wishNotice });
