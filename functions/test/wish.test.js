// cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only firestore --project demo-wish "node test/wish.test.js"
const assert = require("assert");
process.env.GCLOUD_PROJECT = "demo-wish"; process.env.WEB_PUSH_VAPID_PRIVATE = require("web-push").generateVAPIDKeys().privateKey;
const fns = require("../index.js"), { wishNotice, purgeWishShots } = require("../wish");
const { Timestamp, getFirestore } = require("firebase-admin/firestore"), db = getFirestore();
const T = (d) => Timestamp.fromMillis(Date.now() - d * 864e5), snap = (x) => ({ exists: !!x, data: () => x });
const all = async (uid) => [...(await db.collection(`users/${uid}/notifications`).get()).docs, ...(await db.collection("pushQueue").where("uids", "array-contains", uid).get()).docs].length;
(async () => {
  assert.ok(fns.onWish && !Object.keys(fns).some((k) => /purgeWish|wishNotice/.test(k)), "只匯出 onWish");
  const w = { uid: "e1", empName: "甲", kind: "bug", text: "打卡轉圈", status: "new", createdAt: T(0) };
  assert.strictEqual(wishNotice(null, w).to, "admin"); assert.strictEqual(wishNotice(null, { ...w, kind: "idea" }), null);
  const r = { ...w, status: "done", reply: "修好了", repliedAt: T(0) };
  assert.strictEqual(wishNotice(w, r).to, "e1"); assert.ok(wishNotice(w, r).payload.title.includes("做好了"));
  assert.strictEqual(wishNotice(r, { ...r, hasShot: false }), null);   // 清截圖不會再通知一次
  assert.strictEqual(wishNotice(r, null), null);
  for (const [u, p, d] of [["a1", "admin"], ["a2", "admin", true], ["o1", "owner"], ["e1", "employee"]]) await db.doc("users/" + u).set({ permission: p, disabled: !!d });
  await fns.onWish.run({ data: { before: snap(null), after: snap(w) } });
  assert.deepStrictEqual(await Promise.all(["a1", "a2", "o1", "e1"].map(all)), [1, 0, 0, 0]);
  await fns.onWish.run({ data: { before: snap(w), after: snap(r) } });
  assert.deepStrictEqual(await Promise.all(["a1", "e1"].map(all)), [1, 1]);
  for (const [id, x] of Object.entries({ old: { status: "done", repliedAt: T(91) }, recent: { status: "done", repliedAt: T(80) }, doing: { status: "doing", repliedAt: T(200) }, fresh: { status: "new" } })) {
    await db.doc("wishes/" + id).set({ hasShot: true, text: id, ...x }); await db.doc("wishShots/" + id).set({ img: "x" });
  }
  assert.strictEqual(await purgeWishShots(db), 1);
  assert.deepStrictEqual((await db.collection("wishShots").get()).docs.map((d) => d.id).sort(), ["doing", "fresh", "recent"]);
  assert.strictEqual((await db.doc("wishes/old").get()).data().text, "old"); assert.strictEqual(await purgeWishShots(db), 0);
  console.log("✅ 許願・回報 通知與清截圖全部通過"); process.exit(0);
})().catch((e) => { console.error("❌", e); process.exit(1); });
