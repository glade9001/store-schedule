// 用模擬器跑聖誕歡樂抽雲端函式：
//   cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only functions,firestore --project demo-promo "node test/promo-emu.test.js"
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
  await put("users/mgr1", { permission: "manager", store: "美德", empName: "店長" });
  await put("users/emp1", { permission: "employee", store: "美德", empName: "員工" });
  const now = Date.now();
  const plan = [{ name: "頭獎", count: 1 }, { name: "二獎", count: 3 }, { name: "三獎", count: 26 }];
  const camp = { campaignId: "t1", name: "聖誕歡樂抽", storeId: "meide", startAt: iso(now - 60000), endAt: iso(now + 25000), claimDeadline: iso(now + 86400000 * 14), drawDateText: "12/25", prizePlan: plan, groupInviteUrl: "https://line.me/R/ti/g/xxx" };
  await expectErr(call("promoSaveCampaign", camp, "mgr1"), /權限不足/);
  await expectErr(call("promoSaveCampaign", { ...camp, prizePlan: [{ name: "a", count: 29 }] }, "own1"), /至少 30/);
  await call("promoSaveCampaign", camp, "own1");
  const b = await call("promoCreateBatch", { campaignId: "t1", count: 6 }, "own1");
  const cards = (await list("promo_cards")).sort((x, y) => x.shortCode.localeCompare(y.shortCode));
  assert.strictEqual(cards.length, 6); assert.ok(cards.every((c) => /^[A-HJ-NP-Z2-9]{16}$/.test(c.id))); assert.strictEqual(cards[0].shortCode, "B01-001");
  const tok = (u, n) => `TEST:${u}:${n}`;
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards[0].id })).result, "unusable", "草稿活動（批次也還沒啟用）");
  await call("promoSaveCampaign", { ...camp, status: "active" }, "own1");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards[0].id })).result, "unusable", "批次未啟用");
  await call("promoSetBatchStatus", { batchId: b.batchId, action: "activate" }, "own1");
  let r = await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards[0].id.toLowerCase() });
  assert.deepStrictEqual([r.result, r.ticketNo, r.myCount], ["ok", 1, 1], "第一張（小寫也可）");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards[0].id })).result, "mine");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U2", "Andy"), code: cards[0].id })).result, "used");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U2", "Andy"), code: "ZZZZZZZZZZZZZZZZ" })).result, "unusable");
  // 兩支手機同時掃同一張卡：只有一個成功
  const both = await Promise.all([call("promoScanCard", { idToken: tok("U2", "Andy"), code: cards[1].id }), call("promoScanCard", { idToken: tok("U3", "陳美"), code: cards[1].id })]);
  assert.strictEqual(both.filter((x) => x.result === "ok").length, 1, "同時掃只成功一個：" + both.map((x) => x.result));
  const winner1 = both.find((x) => x.result === "ok");
  r = await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards[2].id }); assert.deepStrictEqual([r.ticketNo, r.myCount], [3, 2]);
  r = await call("promoScanCard", { idToken: tok("U4", "員工阿弟"), code: cards[3].id }); assert.strictEqual(r.ticketNo, 4);
  // 作廢：剩下的卡不能用
  await call("promoSetBatchStatus", { batchId: b.batchId, action: "void" }, "own1");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U5", "測試五號"), code: cards[4].id })).result, "unusable", "作廢後");
  await expectErr(call("promoSetBatchStatus", { batchId: b.batchId, action: "activate" }, "own1"), /作廢/);
  const b2 = await call("promoCreateBatch", { campaignId: "t1", count: 3 }, "own1");
  await call("promoSetBatchStatus", { batchId: b2.batchId, action: "activate" }, "own1");
  const cards2 = (await list("promo_cards")).filter((c) => c.batchId === b2.batchId);
  r = await call("promoScanCard", { idToken: tok("U3", "陳美"), code: cards2[0].id }); assert.strictEqual(r.ticketNo, 5);
  // 黑名單
  await call("promoSetBlacklist", { campaignId: "t1", userId: "U4", on: true }, "own1");
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U4", "員工阿弟"), code: cards2[1].id })).result, "blacklisted");
  // 中獎電話通知（2026-12-06）：登錄後才能留、格式要對、回傳遮罩、可取消；開獎前後台拿不到
  await expectErr(call("promoSetPhone", { idToken: tok("U9", "沒登錄"), campaignId: "t1", phone: "0912345678" }), /登錄摸彩券後/);
  await expectErr(call("promoSetPhone", { idToken: tok("U1", "王小明"), campaignId: "t1", phone: "12345" }), /09 開頭/);
  assert.strictEqual((await call("promoSetPhone", { idToken: tok("U1", "王小明"), campaignId: "t1", phone: "0912-345-678" })).phoneMasked, "0912-***-678");
  assert.strictEqual((await call("promoMyStatus", { idToken: tok("U1", "王小明"), campaignId: "t1" })).phoneMasked, "0912-***-678");
  await call("promoSetPhone", { idToken: tok("U2", "Andy"), campaignId: "t1", phone: "0987654321" });
  assert.strictEqual((await call("promoSetPhone", { idToken: tok("U2", "Andy"), campaignId: "t1", phone: "" })).phoneMasked, "", "取消");
  await call("promoSetPhone", { idToken: tok("U3", "陳美"), campaignId: "t1", phone: "0911222333" });
  await expectErr(call("promoWinnerPhones", { campaignId: "t1" }, "own1"), /開獎後/);
  let my = await call("promoMyStatus", { idToken: tok("U4", "員工阿弟") });
  assert.ok(my.blacklisted && my.tickets[0].valid === false);
  // 鎖定前可以減少、改名（2026-11-29 改），但總數仍要 ≥ 30
  await call("promoSaveCampaign", { ...camp, status: "active", prizePlan: [{ name: "好禮A", count: 2 }, { name: "好禮B", count: 28 }] }, "own1");
  await expectErr(call("promoSaveCampaign", { ...camp, status: "active", prizePlan: [{ name: "好禮A", count: 2 }, { name: "好禮B", count: 27 }] }, "own1"), /至少 30/);
  await call("promoSaveCampaign", { ...camp, status: "active", prizePlan: [...plan, { name: "加碼獎", count: 2 }] }, "own1");
  // 截止前不能鎖
  await expectErr(call("promoLockDraw", { campaignId: "t1" }, "own1"), /截止後/);
  await expectErr(call("promoRunDraw", { campaignId: "t1", seedText: "今彩539 1 2 3 4 5" }, "own1"), /先鎖定/);
  my = await call("promoMyStatus", { idToken: tok("U1", "王小明") });
  assert.deepStrictEqual(my.tickets.map((t) => t.ticketNo), [1, 3]); assert.strictEqual(my.wins, null);
  // 等到截止
  const wait = Math.max(0, now + 26000 - Date.now()); await new Promise((s) => setTimeout(s, wait));
  assert.strictEqual((await call("promoScanCard", { idToken: tok("U1", "王小明"), code: cards2[2].id })).result, "ended", "截止後");
  await expectErr(call("promoLockDraw", { campaignId: "t1" }, "mgr1"), /權限不足/);
  const lk = await call("promoLockDraw", { campaignId: "t1" }, "own1");
  assert.deepStrictEqual([lk.totalTickets, lk.participants], [4, 3], "排除黑名單後 4 張 3 人");
  await expectErr(call("promoSetTicketValid", { campaignId: "t1", ticketNos: [1], valid: false, reason: "x" }, "own1"), /鎖定/);
  await expectErr(call("promoSaveCampaign", { ...camp, status: "active", prizePlan: [...plan, { name: "加碼獎", count: 3 }] }, "own1"), /鎖定/);
  await expectErr(call("promoRunDraw", { campaignId: "t1", seedText: "12" }, "own1"), /完整的公開號碼/);
  const dr = await call("promoRunDraw", { campaignId: "t1", seedText: "今彩539 115000307 03 12 25 31 38" }, "own1");
  assert.deepStrictEqual([dr.winnerCount, dr.undrawn], [4, 28], "4 張券開 4 份、未開出 28");
  await expectErr(call("promoRunDraw", { campaignId: "t1", seedText: "今彩539 115000307 03 12 25 31 38" }, "own1"), /不能重抽/);
  const wins = (await list("promo_wins")).sort((x, y) => x.i - y.i);
  assert.strictEqual(new Set(wins.slice(0, 3).map((w) => w.userId)).size, 3, "前 3 份給 3 個不同的人");
  assert.ok(!wins.some((w) => w.userId === "U4"), "黑名單不會中");
  my = await call("promoMyStatus", { idToken: tok("U1", "王小明") });
  assert.ok(my.wins.length >= 1 && my.totalTickets === 4);
  // 開獎後：店長以上拿得到「中獎者」電話；員工拿不到；沒中獎的、取消的不會出現
  await expectErr(call("promoWinnerPhones", { campaignId: "t1" }, "emp1"), /權限不足/);
  const ph = await call("promoWinnerPhones", { campaignId: "t1" }, "mgr1");
  const winUids = new Set(wins.map((w) => w.userId));
  const expectPh = [["U1", "0912345678"], ["U3", "0911222333"]].filter(([u]) => winUids.has(u)).map(([, p]) => p).sort();
  assert.deepStrictEqual([...new Set(ph.phones.map((x) => x.phone))].sort(), expectPh, "只有中獎且有留電話的人");
  assert.ok(!ph.phones.some((x) => x.phone === "0987654321"), "取消的不出現");
  // 電話通知打勾：店長可勾／取消，員工不行
  await expectErr(call("promoMarkNotified", { campaignId: "t1", i: 0, done: true }, "emp1"), /權限不足/);
  await call("promoMarkNotified", { campaignId: "t1", i: 0, done: true }, "mgr1");
  let w0 = (await list("promo_wins")).find((w) => w.i === 0);
  assert.ok(w0.notifiedBy === "mgr1" && w0.notifiedByName === "店長", "勾了有記錄（list 不解析時間戳，看 notifiedBy）");
  await call("promoMarkNotified", { campaignId: "t1", i: 0, done: false }, "mgr1");
  w0 = (await list("promo_wins")).find((w) => w.i === 0);
  assert.ok(!("notifiedAt" in w0) && !w0.notifiedBy, "取消後清掉");
  await expectErr(call("promoMarkNotified", { campaignId: "t1", i: 999, done: true }, "mgr1"), /找不到/);
  console.log("✓ 電話通知打勾：店長可勾／取消、員工不行、記錄誰勾");
  // 到期清除
  const pp = require("../promo");
  const { initializeApp, getApps } = require("firebase-admin/app"); if (!getApps().length) initializeApp({ projectId: P });
  const { getFirestore, Timestamp } = require("firebase-admin/firestore");
  const fdb = getFirestore();
  let pr = await pp.purgePromoPersonal(fdb);
  assert.deepStrictEqual([pr.phones, pr.campaigns.length], [0, 0], "還沒到期不刪");
  const phs = await fdb.collection("promo_phones").get();
  await fdb.doc("promo_campaigns/t1").update({ claimDeadline: Timestamp.fromMillis(Date.now() - 31 * 86400000) });   // 領獎期限改成 31 天前
  pr = await pp.purgePromoPersonal(fdb);
  assert.strictEqual(pr.phones, phs.size, "電話全刪");
  assert.strictEqual((await fdb.collection("promo_phones").get()).size, 0);
  assert.strictEqual((await fdb.collection("promo_users").where("campaignId", "==", "t1").get()).size, 0, "參加者名單刪除");
  const tk = await fdb.collection("promo_tickets").where("campaignId", "==", "t1").get();
  assert.ok(tk.size > 0 && tk.docs.every((x) => x.data().userId === undefined && x.data().ticketNo > 0), "摸彩券留券號、拿掉 LINE 帳號");
  assert.ok((await fdb.collection("promo_cards").where("campaignId", "==", "t1").get()).docs.every((x) => x.data().usedBy === undefined), "卡片拿掉使用者");
  const wn = await fdb.collection("promo_wins").where("campaignId", "==", "t1").get();
  assert.ok(wn.size > 0 && wn.docs.every((x) => !x.data().userId && !x.data().displayName && !x.data().masked && x.data().prizeName), "得獎留獎項、拿掉名稱");
  assert.ok(!(await fdb.doc("promo_draws/t1").get()).data().pmap && (await fdb.doc("promo_draws/t1").get()).data().listHash, "開獎對應表刪除、雜湊保留");
  assert.ok((await fdb.doc("promo_campaigns/t1").get()).data().personalPurgedAt, "標記已清");
  assert.strictEqual((await call("promoMyStatus", { idToken: tok("U1", "王小明"), campaignId: "t1" })).campaign.purged, true, "客人頁顯示已刪除");
  pr = await pp.purgePromoPersonal(fdb);
  assert.strictEqual(pr.campaigns.length, 0, "不重跑");
  console.log("✓ 中獎電話：留／改／取消、開獎後只給中獎者、員工拿不到");
  console.log("✓ 領獎期限後 30 天：電話、參加者刪除，摸彩券／卡片／得獎／開獎對應表去識別，只做一次");
  // 群組查中獎（直接呼叫模組，不經 LINE）
  console.log("✅ 聖誕歡樂抽雲端函式全部通過", JSON.stringify(wins.map((w) => [w.prizeName, w.ticketNo, w.masked])));
})().catch((e) => { console.error("❌", e.message, e.stack); process.exit(1); });
