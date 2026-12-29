// cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only firestore --project demo-push "node test/push-status.test.js"
const assert = require("assert");
process.env.GCLOUD_PROJECT = "demo-push";
const fns = require("../index.js");
const db = require("firebase-admin/firestore").getFirestore();
const run = (uid, data) => fns.pushStatus.run({ auth: uid ? { uid } : null, data });
const bad = async (p) => { let e; try { await p; } catch (x) { e = x; } assert.ok(e, "應該被擋"); return e.code; };
(async () => {
  const U = { mgr: ["manager", "美德", "長"], emp: ["employee", "美德", "員"], old: ["employee", "美德", "雙"], neu: ["employee", "美德", "雙"], off: ["employee", "美德", "停"], own: ["owner", "", "主"], oth: ["manager", "聯鑫", "別"] };
  for (const k in U) await db.doc("users/" + k).set({ permission: U[k][0], store: U[k][1], empName: U[k][2], disabled: k === "off" });
  await db.doc("pushSubs/a").set({ uid: "mgr", empName: "長" }); await db.doc("pushSubs/b").set({ uid: "neu", empName: "雙" });
  assert.deepStrictEqual(await run("mgr", {}), { mine: true }); assert.deepStrictEqual(await run("emp", {}), { mine: false });
  assert.deepStrictEqual(await run("mgr", { store: "美德" }), { off: ["員"] });   // 兩份登入資料有一份開＝算有；停用的不列
  assert.deepStrictEqual(await run("own", { store: "聯鑫" }), { off: ["別"] });
  assert.strictEqual(await bad(run("emp", { store: "美德" })), "permission-denied"); assert.strictEqual(await bad(run("oth", { store: "美德" })), "permission-denied");
  assert.strictEqual(await bad(run(null, {})), "unauthenticated");
  console.log("✅ pushStatus 全部通過"); process.exit(0);
})().catch((e) => { console.error("❌", e); process.exit(1); });
