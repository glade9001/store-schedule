// 用模擬器跑聖誕歡樂抽雲端函式：
//   （立即獎）cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only functions,firestore --project demo-promo "node test/promo-instant.test.js"
const assert = require("assert");
const P = "demo-promo", FN = `http://127.0.0.1:5001/${P}/asia-east1/`;
const FS = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${P}/databases/(default)/documents`;
const jwt = (uid) => { const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"); return b({ alg: "none", typ: "JWT" }) + "." + b({ iss: "https://securetoken.google.com/" + P, aud: P, sub: uid, user_id: uid, iat: 1, exp: 9999999999, auth_time: 1 }) + "."; };
async function call(name, data, uid) {
  const h = { "Content-Type": "application/json" }; if (uid) h.Authorization = "Bearer " + jwt(uid);
  const r = await fetch(FN + name, { method: "POST", headers: h, body: JSON.stringify({ data }) });
  const j = await r.json(); if (j.error) { const e = new Error(j.error.message); e.status = j.error.status; throw e; } return j.result;
}
const tv = (v) => typeof v === "string" ? { stringValue: v } : typeof v === "number" ? { integerValue: String(v) } : { booleanValue: v };
const put = (p, o) => fetch(FS + "/" + p, { method: "PATCH", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, tv(v)])) }) });
async function list(coll) { const r = await fetch(FS + "/" + coll + "?pageSize=1000", { headers: { Authorization: "Bearer owner" } }); return ((await r.json()).documents || []).map((d) => ({ id: d.name.split("/").pop(), ...Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, v.stringValue ?? (v.integerValue != null ? Number(v.integerValue) : v.booleanValue)])) })); }
const expectErr = async (p, re) => { try { await p; assert.fail("應該失敗"); } catch (e) { assert.ok(re.test(e.message), e.message); } };
const iso = (ms) => new Date(ms).toISOString();

(async () => {
  await put("users/own1", { permission: "owner", store: "美德", empName: "加盟主" });
  const now = Date.now();
  const camp = { campaignId: "i1", name: "立即獎測試", storeId: "meide", startAt: iso(now - 60000), endAt: iso(now + 3600000), claimDeadline: iso(now + 86400000), prizePlan: [{ name: "好禮", count: 30 }], status: "active" };
  await call("promoSaveCampaign", camp, "own1");
  const tok = (u) => `TEST:${u}:客人${u}`;
  assert.strictEqual((await call("promoInstantDraw", { idToken: tok("A1"), campaignId: "i1" })).result, "closed", "還沒開放");
  await call("promoSaveInstant", { campaignId: "i1", enabled: true, levels: [{ name: "一獎", count: 1 }, { name: "二獎", count: 2 }], claimMinutes: 1, cooldownMinutes: 1 }, "own1");
  let r = await call("promoInstantDraw", { idToken: tok("A1"), campaignId: "i1" });
  assert.strictEqual(r.result, "ok"); const d1 = r;
  r = await call("promoInstantDraw", { idToken: tok("A1"), campaignId: "i1" });
  assert.deepStrictEqual([r.result, r.drawId], ["pending", d1.drawId], "有沒領的 → 回同一筆，不會再拿一張籤");
  let st = await call("promoInstantStatus", { idToken: tok("A1"), campaignId: "i1" });
  assert.strictEqual(st.last.drawId, d1.drawId, "重新整理找得回結果");
  assert.strictEqual((await call("promoInstantClaim", { idToken: tok("B1"), drawId: d1.drawId })).result, "notfound", "別人不能確認");
  assert.strictEqual((await call("promoInstantClaim", { idToken: tok("A1"), drawId: d1.drawId })).result, "ok");
  assert.strictEqual((await call("promoInstantClaim", { idToken: tok("A1"), drawId: d1.drawId })).result, "claimed", "重複確認");
  assert.strictEqual((await call("promoInstantDraw", { idToken: tok("A1"), campaignId: "i1" })).result, "cooldown", "冷卻 1 分鐘時，領完也要等");
  const d2 = await call("promoInstantDraw", { idToken: tok("A2"), campaignId: "i1" });
  const d3 = await call("promoInstantDraw", { idToken: tok("A3"), campaignId: "i1" });
  assert.ok(d2.result === "ok" && d3.result === "ok");
  assert.strictEqual((await call("promoInstantDraw", { idToken: tok("A4"), campaignId: "i1" })).result, "soldout", "3 份抽完");
  const names = [d1.prizeName, d2.prizeName, d3.prizeName].sort();
  assert.deepStrictEqual(names, ["一獎", "二獎", "二獎"], "籤池：剛好 1 個一獎 2 個二獎 " + names);
  await expectErr(call("promoSaveInstant", { campaignId: "i1", enabled: true, levels: [{ name: "一獎", count: 0 }, { name: "二獎", count: 2 }] }, "own1"), /不能少於/);
  await call("promoInstantClaim", { idToken: tok("A2"), drawId: d2.drawId });
  // 等 A3 那筆過期（1 分鐘）→ 放回籤池 → A4 抽得到
  await new Promise((s) => setTimeout(s, 62000));
  assert.strictEqual((await call("promoInstantClaim", { idToken: tok("A3"), drawId: d3.drawId })).result, "expired", "過期不能確認");
  r = await call("promoInstantDraw", { idToken: tok("A4"), campaignId: "i1" });
  assert.strictEqual(r.result, "ok", "過期的放回後可以再抽"); assert.strictEqual(r.prizeName, d3.prizeName);
  const all = await list("promo_instant_draws");
  assert.deepStrictEqual(all.map((x) => x.status).sort(), ["claimed", "claimed", "expired", "pending"]);
  // 追加份數
  await call("promoSaveInstant", { campaignId: "i1", enabled: true, levels: [{ name: "一獎", count: 1 }, { name: "二獎", count: 5 }], claimMinutes: 1, cooldownMinutes: 1 }, "own1");
  await call("promoSaveInstant", { campaignId: "i1", enabled: true, levels: [{ name: "一獎", count: 1 }, { name: "二獎", count: 5 }], claimMinutes: 1, cooldownMinutes: 0 }, "own1");
  r = await call("promoInstantDraw", { idToken: tok("A5"), campaignId: "i1" });
  assert.strictEqual(r.prizeName, "二獎", "追加後只剩二獎");
  await call("promoInstantClaim", { idToken: tok("A5"), drawId: r.drawId });
  assert.strictEqual((await call("promoInstantDraw", { idToken: tok("A5"), campaignId: "i1" })).result, "ok", "冷卻 0：領完馬上可以再抽");
  const st5 = await call("promoInstantStatus", { idToken: tok("A5"), campaignId: "i1" });
  assert.ok(st5.last && st5.last.status === "pending", "重新整理只帶回沒領的那筆");
  console.log("✅ 立即獎雲端函式全部通過");
})().catch((e) => { console.error("❌", e.message, e.stack); process.exit(1); });
