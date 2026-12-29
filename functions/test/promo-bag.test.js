// cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only functions,firestore --project demo-promo "node test/promo-bag.test.js"
const assert = require("assert");
const P = "demo-promo", FN = `http://127.0.0.1:5001/${P}/asia-east1/`;
const FS = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${P}/databases/(default)/documents`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (u) => b64({ alg: "none", typ: "JWT" }) + "." + b64({ iss: "https://securetoken.google.com/" + P, aud: P, sub: u, user_id: u, iat: 1, exp: 9999999999, auth_time: 1 }) + ".";
async function call(name, data, uid) {
  const r = await fetch(FN + name, { method: "POST", headers: { "Content-Type": "application/json", ...(uid ? { Authorization: "Bearer " + jwt(uid) } : {}) }, body: JSON.stringify({ data }) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
}
const put = (p, o) => fetch(FS + "/" + p, { method: "PATCH", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "boolean" ? { booleanValue: v } : { stringValue: v }])) }) });
const bad = async (p, re) => { let e; try { await p; } catch (x) { e = x; } assert.ok(e && re.test(e.message), "應該失敗 " + re + "，實際：" + (e && e.message)); };
const C = (u, action, x) => call("promoBag", { action, idToken: `TEST:USER${u}:客${u}`, ...x });
const A = (action, x, u = "emp") => call("promoBagAdmin", { action, ...x }, u);
const data = () => A("data");
async function check(m) {
  const d = await data();
  d.items.forEach((i) => { const l = d.orders.filter((o) => o.sku === i.sku), n = (s) => l.filter((o) => s.includes(o.status)).length;
    assert.strictEqual(i.reservedCount, n(["reserved", "paid"]), m + " 預訂數 " + i.sku); assert.strictEqual(i.waitlistCount, n(["waitlist"]), m + " 候補數 " + i.sku);
    assert.ok(i.reservedCount <= i.stock, m + " 超賣 " + i.sku); assert.ok(!(i.waitlistCount && i.reservedCount < i.stock), m + " 有空位卻有人候補 " + i.sku); });
  return d;
}
(async () => {
  await put("users/own", { permission: "owner", empName: "主" }); await put("users/mgr", { permission: "manager", store: "美德", empName: "長" });
  await put("users/emp", { permission: "employee", store: "美德", empName: "員" }); await put("users/oth", { permission: "manager", store: "聯鑫", empName: "別" });
  await put("users/off", { permission: "employee", store: "美德", empName: "停", disabled: true });
  const camp = { campaignId: "bag1", name: "福袋", storeId: "meide", saleDate: "2099-01-06", bookUntil: "2099-01-06T23:59:59+08:00", current: true, promos: [{ threshold: 1111, title: "x" }] };
  await bad(A("saveCamp", camp, "mgr"), /加盟主/); await A("saveCamp", camp, "own");
  await A("importItems", { items: [{ sku: "a", name: "A", price: 799, stock: 2 }, { sku: "b", name: "B", price: 499 }, { sku: "c", name: "C", price: 999 }] }, "own");
  // 到職前不能用；到職日過了自動開放
  const ts = (uid, ms) => fetch(FS + "/users/" + uid, { method: "PATCH", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ fields: { permission: { stringValue: "employee" }, store: { stringValue: "美德" }, empName: { stringValue: "新" }, preStartUntil: { timestampValue: new Date(ms).toISOString() } } }) });
  await ts("pre", Date.now() + 86400000); await bad(A("data", {}, "pre"), /到職後/); await ts("pre", Date.now() - 1000); await A("data", {}, "pre");
  await bad(A("data", {}, "oth"), /活動門市/); await bad(A("data", {}, "off"), /停用/); await bad(call("promoBagAdmin", { action: "data" }), /登入/);
  await bad(C(1, "book", { sku: "a" }), /加入群組/); await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((u) => C(u, "join")));
  await bad(C(1, "book", { sku: "a" }), /截止/); await bad(A("setStatus", { status: "open" }), /店長/); await A("setStatus", { status: "open" }, "mgr");
  // 8 人同時搶 2 個
  const r = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((u) => C(u, "book", { sku: "a" })));
  assert.strictEqual(r.filter((x) => x.result === "reserved").length, 2); assert.strictEqual(r.filter((x) => x.result === "soldout").length, 6); await check("搶購");
  const win = [1, 2, 3, 4, 5, 6, 7, 8].filter((u, k) => r[k].result === "reserved"), lose = [1, 2, 3, 4, 5, 6, 7, 8].filter((u) => !win.includes(u));
  assert.strictEqual((await C(lose[0], "wait", { sku: "a" })).mine[0].pos, 1); assert.strictEqual((await C(lose[1], "wait", { sku: "a" })).mine[0].pos, 2);
  // 別人不能取消；標註後客人看得到；取消遞補第一位並出現在兩份清單
  const o1 = (await C(win[0], "state")).mine[0]; assert.strictEqual(o1.tagged, false);
  await bad(C(lose[0], "cancel", { orderId: o1.id }), /不是你/);
  await A("tag", { orderId: o1.id }); assert.strictEqual((await C(win[0], "state")).mine[0].tagged, true);
  // 留貨與貼標是兩件事：各自打勾、可改回，客人端看不到貼標
  let two = (await data()).orders.find((o) => o.id === o1.id); assert.ok(two.tagged && !two.labeled);
  await A("tag", { orderId: o1.id, on: false }); await A("label", { orderId: o1.id }); two = (await data()).orders.find((o) => o.id === o1.id); assert.ok(!two.tagged && two.labeled);
  assert.ok(!/labeled/.test(JSON.stringify(await C(win[0], "state")))); assert.strictEqual((await C(win[0], "state")).mine[0].tagged, false); await A("tag", { orderId: o1.id });
  await Promise.allSettled([C(win[0], "cancel", { orderId: o1.id }), C(win[0], "cancel", { orderId: o1.id })]);
  let d = await check("取消"); let x = d.orders.find((o) => o.id === o1.id); assert.ok(x.status === "cancelled" && x.needUntag && x.wasTagged && x.wasLabeled && !x.labeled);
  await A("untag", { orderId: o1.id }); await bad(A("untag", { orderId: o1.id }), /處理過/);
  const up = (await C(lose[0], "state")).mine[0]; assert.ok(up.status === "reserved" && up.promoted && !up.tagged); assert.strictEqual((await C(lose[1], "state")).mine[0].pos, 1);
  // 放棄 → 給下一位
  await A("notified", { orderId: up.id }); await A("forfeit", { orderId: up.id }); d = await check("放棄"); assert.strictEqual((await C(lose[1], "state")).mine[0].status, "reserved");
  // 現場售出：沒標註的讓出、標註的不能賣
  await C(1, "book", { sku: "b" }); let s = await A("soldOnsite", { sku: "b" }); assert.strictEqual(s.lost, "客1");
  d = await check("現場售出"); x = d.orders.find((o) => o.sku === "b"); assert.ok(x.status === "unavailable" && x.notify === "unavailable"); assert.strictEqual(d.items.find((i) => i.sku === "b").onsiteSold, 1); await bad(C(2, "wait", { sku: "b" }), /沒有了/);
  await A("setStock", { sku: "b", stock: 1 }, "mgr"); await C(2, "book", { sku: "b" }); d = await data(); x = d.orders.find((o) => o.sku === "b" && o.status === "reserved");
  await A("tag", { orderId: x.id }); await bad(A("soldOnsite", { sku: "b" }), /留貨或貼標/);
  // 到貨：店員可點、可改回，客人端拿不到這個欄位，也不影響庫存
  await A("setArrived", { sku: "a", arrived: true }); d = await check("到貨"); assert.strictEqual(d.items.find((i) => i.sku === "a").arrived, true);
  assert.ok(!/arrived/.test(JSON.stringify(await C(1, "state")))); await A("setArrived", { sku: "a", arrived: false }); assert.strictEqual((await data()).items.find((i) => i.sku === "a").arrived, false);
  await bad(A("setArrived", { sku: "zzz", arrived: true }), /找不到/);
  // 結帳後不能取消、可還原；到貨數不能低於已結帳
  await A("pay", { orderId: x.id }); await bad(C(2, "cancel", { orderId: x.id }), /不能取消/); await bad(A("setStock", { sku: "b", stock: 0 }, "mgr"), /已結帳/); await A("unpay", { orderId: x.id }); await A("pay", { orderId: x.id });
  // 手動登記、到貨變多自動遞補
  assert.strictEqual((await A("manual", { sku: "c", name: "阿嬤" })).result, "reserved"); assert.strictEqual((await A("manual", { sku: "c", name: "阿公" })).result, "waitlist");
  await A("setStock", { sku: "c", stock: 2 }, "mgr"); d = await check("到貨變多"); assert.strictEqual(d.orders.filter((o) => o.sku === "c" && o.status === "reserved").length, 2);
  await C(5, "wait", { sku: "c" });
  // 釋出：已結帳不動、候補遞補、再按一次擋下、釋出後不能預訂但能取消
  await bad(A("release"), /店長/); s = await A("release", {}, "mgr"); assert.deepStrictEqual([s.released, s.promoted], [4, 1]); await bad(A("release", {}, "mgr"), /釋出過/);
  d = await check("釋出"); assert.strictEqual(d.orders.find((o) => o.id === x.id).status, "paid"); await bad(C(6, "book", { sku: "a" }), /截止/);
  const m5 = (await C(5, "state")).mine.find((o) => o.sku === "c"); assert.strictEqual(m5.status, "reserved"); await C(5, "cancel", { orderId: m5.id }); await check("釋出後取消");
  // 不帶身分的更新只能拿到品項
  const pub = await call("promoBag", { action: "items" }); assert.deepStrictEqual(Object.keys(pub).sort(), ["canBook", "items"]); assert.ok(!/客\d|lineUserId/.test(JSON.stringify(pub)));
  console.log("✅ 福袋預訂 全部通過");
})().catch((e) => { console.error("❌", e); process.exit(1); });
