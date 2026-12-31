// 國定假日補休：發布時對齊＋發布後改班自動重新對齊（2026-12-06）
//   cd functions && JAVA_HOME=/opt/homebrew/opt/openjdk@21 firebase emulators:exec --only functions,firestore --project demo-promo "node test/holiday-resync.test.js"
const assert = require("assert");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
initializeApp({ projectId: "demo-promo" });
const db = getFirestore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = "2026-W52", D = "2026-12-25"; // 12/25 是週五
async function net(name) {
  const s = await db.doc(`employees/${name}/leaveLog/2026-12`).get();
  let v = 0; ((s.exists && s.data().records) || []).forEach((r) => { if (r.date === D && /國定假日/.test(r.note || "")) v += (r.type === "comp_earn" ? 1 : r.type === "comp_cancel" ? -1 : 0) * (+r.days || 1); });
  return v;
}
async function waitFor(fn, want, label) {
  for (let i = 0; i < 40; i++) { const got = await fn(); if (JSON.stringify(got) === JSON.stringify(want)) return; await sleep(500); }
  assert.deepStrictEqual(await fn(), want, label);
}
const all = async () => ({ A: await net("A"), B: await net("B"), C: await net("C") });
const rec = (name, shift, extra) => ({ week: W, day: "週五", name, shift, location: "本店", ...extra });
(async () => {
  await db.doc("settings/globalConfig").set({ stores: ["美德", "聯鑫"] });
  await db.doc("settings/holidays/years/2026").set({ dates: { [D]: "行憲紀念日" } });
  await db.doc("stores/美德/employees/A").set({ role: "正職", status: "在職" });
  await db.doc("stores/美德/employees/B").set({ role: "正職", status: "在職" });
  await db.doc("stores/美德/employees/C").set({ role: "工讀", status: "在職" });
  const wk = db.doc(`stores/美德/weeks/${W}`);
  await wk.set({ records: [rec("A", "7-15"), rec("B", "排休"), rec("C", "7-15")] });
  await sleep(1500);
  assert.deepStrictEqual(await all(), { A: 0, B: 0, C: 0 }, "發布前不發");
  await wk.set({ published: true, publishedBy: "店長" }, { merge: true });
  await waitFor(all, { A: 1, B: 0, C: 0 }, "發布時：A 有上班發 1、B 排休 0、工讀 C 不發");
  console.log("✓ 發布時依班表發放");
  await wk.set({ records: [rec("A", ""), rec("B", "排休"), rec("C", "7-15")] }, { merge: true });
  await waitFor(all, { A: 0, B: 0, C: 0 }, "清掉 A 的班 → 收回");
  console.log("✓ 發布後清掉班 → 自動收回");
  await wk.set({ records: [rec("A", "7-15"), rec("B", "排休"), rec("C", "7-15")] }, { merge: true });
  await waitFor(all, { A: 1, B: 0, C: 0 }, "A 的班填回來 → 再發（國慶日漏掉的情況）");
  console.log("✓ 班填回來 → 自動再發（國慶日那種情況不會再漏）");
  await db.doc(`stores/聯鑫/weeks/${W}`).set({ records: [{ week: W, day: "週五", name: "🆘待補1", shift: "15-23", supportEmp: "美德-B", approvalStatus: "approved" }] });
  await waitFor(all, { A: 1, B: 1, C: 0 }, "B 去聯鑫支援 → 發");
  console.log("✓ 去別店支援也算上班");
  const n0 = ((await db.doc(`employees/A/leaveLog/2026-12`).get()).data().records || []).length;
  await wk.set({ publishedBy: "加盟主" }, { merge: true });
  await sleep(4000);
  assert.strictEqual(((await db.doc(`employees/A/leaveLog/2026-12`).get()).data().records || []).length, n0, "班表沒變不該多寫紀錄");
  assert.deepStrictEqual(await all(), { A: 1, B: 1, C: 0 });
  console.log("✓ 班表內容沒變不做事");
  // 連續快速改班（自動存檔每格都會觸發）：清→填→清→填→填，交易保證淨額只會是 0 或 1，不會重複發放
  for (const sh of ["", "7-15", "", "8-16", "7-15"]) await wk.set({ records: [rec("A", sh), rec("B", "排休"), rec("C", "7-15")] }, { merge: true });
  await sleep(6000);
  assert.deepStrictEqual(await all(), { A: 1, B: 1, C: 0 }, "連續改班後 A 仍是 1");
  const aRecs = ((await db.doc(`employees/A/leaveLog/2026-12`).get()).data().records || []);
  let run = 0, min = 0, max = 0; aRecs.forEach((r) => { run += r.type === "comp_earn" ? 1 : -1; min = Math.min(min, run); max = Math.max(max, run); });
  assert.ok(min >= 0 && max <= 1, `過程中淨額超出 0～1（${min}～${max}）`);
  console.log("✓ 連續快速改班 5 次，淨額始終在 0～1");
  // 發布時同步失敗（沒有 holidayCompSync）、之後改班 → 補做第一次同步
  await db.doc("stores/美德/employees/E").set({ role: "正職", status: "在職" });
  await db.doc(`holidayCompSync/美德__${W}`).delete();
  await wk.set({ records: [rec("A", "7-15"), rec("B", "排休"), rec("C", "7-15"), rec("E", "15-23")] }, { merge: true });
  await waitFor(async () => net("E"), 1, "沒同步紀錄但已發布 → 改班時補做");
  assert.ok((await db.doc(`holidayCompSync/美德__${W}`).get()).exists, "補做後要有同步紀錄");
  console.log("✓ 發布時同步失敗，改班時會補做");
  const sync = (await db.doc(`holidayCompSync/美德__${W}`).get()).data();
  assert.ok(sync.granted.some((g) => g.name === "E"), "補做的同步紀錄要有 E");
  // 10/15 之前發布的週（沒有 holidayCompSync）改班不動
  await db.doc("settings/holidays/years/2026").set({ dates: { [D]: "行憲紀念日", "2026-10-10": "國慶日" } });
  const old = db.doc("stores/美德/weeks/2026-W41");
  await old.set({ published: true, records: [{ week: "2026-W41", day: "週六", name: "A", shift: "7-15" }] });
  await sleep(500);
  await db.doc("holidayCompSync/美德__2026-W41").delete();   // 假裝是舊週（剛剛發布那下會同步，刪掉當作沒同步過）
  await db.doc("employees/A/leaveLog/2026-10").delete();
  await old.set({ records: [{ week: "2026-W41", day: "週六", name: "A", shift: "15-23" }] }, { merge: true });
  await sleep(4000);
  assert.ok(!(await db.doc("employees/A/leaveLog/2026-10").get()).exists, "舊週改班不該自動補發");
  console.log("✓ 10/15 前的舊週不會被自動補發（照使用者決定）");
  // 工讀／正職交界：補休與加給擇一（2026-12-27）
  const X = "2026-W53", N = "2027-01-01"; // 週五
  await db.doc("settings/holidays/years/2027").set({ dates: { [N]: "元旦" } });
  const E = { P1: { role: "正職" }, P2: { role: "工讀" }, P3: { role: "正職" }, P4: { role: "正職", partTimeFrom: "2027-01-01" }, P5: { role: "工讀" }, P6: { role: "正職" }, P7: { role: "正職" }, P8: { role: "正職", partTimeFrom: "2026-06-01" } };
  for (const n in E) await db.doc(`stores/聯鑫/employees/${n}`).set({ status: "在職", ...E[n] });
  await db.doc("users/u2").set({ store: "聯鑫", empName: "P2", role: "工讀", pendingRole: "正職", roleChangeDate: "2027-01-01" });
  await db.doc("users/u3").set({ store: "聯鑫", empName: "P3", role: "正職", pendingRole: "工讀", roleChangeDate: "2027-01-01" });
  await db.doc("users/u7").set({ store: "聯鑫", empName: "P7", role: "正職", pendingRole: "工讀", roleChangeDate: "2027-02-01" });
  await db.doc("stores/聯鑫/salary/2027-01").set({ status: "draft", records: [{ empName: "P5", role: "正職" }, { empName: "P6", role: "工讀" }] });
  await db.doc(`stores/聯鑫/weeks/${X}`).set({ published: true, records: Object.keys(E).map((name) => ({ week: X, day: "週五", name, shift: "7-15", location: "本店" })) });
  const nx = async () => { const o = {}; for (const n in E) { const s = await db.doc(`employees/${n}/leaveLog/2027-01`).get(); o[n] = ((s.exists && s.data().records) || []).filter((r) => r.date === N).length; } return o; };
  // 2027-01 起：發布班表不發，送出薪資時（alignHolidayComp）才發
  await sleep(4000); assert.deepStrictEqual(await nx(), { P1: 0, P2: 0, P3: 0, P4: 0, P5: 0, P6: 0, P7: 0, P8: 0 }, "發布時不發");
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const align = async (uid, data) => { const now = Math.floor(Date.now() / 1000);
    const tk = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: uid, user_id: uid, aud: "demo-promo", iss: "https://securetoken.google.com/demo-promo", iat: now, exp: now + 3600, auth_time: now, firebase: { sign_in_provider: "custom" } })}.`;
    const r = await fetch(`http://${process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001"}/demo-promo/asia-east1/alignHolidayComp`, { method: "POST", headers: { "Content-Type": "application/json", ...(uid ? { Authorization: "Bearer " + tk } : {}) }, body: JSON.stringify({ data }) });
    const j = await r.json(); return j.error ? j.error.status : j.result; };
  await db.doc("users/m1").set({ store: "聯鑫", permission: "manager", displayName: "店長" });
  await db.doc("users/m2").set({ store: "美德", permission: "manager" });
  await db.doc("users/e1").set({ store: "聯鑫", permission: "employee" });
  const req = { store: "聯鑫", ym: "2027-01" };
  assert.strictEqual(await align("", req), "UNAUTHENTICATED"); assert.strictEqual(await align("e1", req), "PERMISSION_DENIED"); assert.strictEqual(await align("m2", req), "PERMISSION_DENIED");
  assert.strictEqual(await align("m1", { store: "聯鑫", ym: "2027-13" }), "INVALID_ARGUMENT"); assert.deepStrictEqual(await align("m1", { store: "聯鑫", ym: "2026-12" }), { ok: true, granted: 0, revoked: 0 });
  await db.doc("stores/聯鑫/salary/2027-02").set({ status: "published", records: [] });
  assert.strictEqual(await align("m1", { store: "聯鑫", ym: "2027-02" }), "FAILED_PRECONDITION");
  assert.deepStrictEqual(await align("m1", req), { ok: true, granted: 5, revoked: 0 });
  assert.deepStrictEqual(await align("m1", req), { ok: true, granted: 0, revoked: 0 }, "重送不重複發");
  console.log("✓ 2027 起：發布不發、送出薪資才發、重送不重複；沒登入／員工／別店店長／已發布都擋");
  const want = { P1: 1, P2: 1, P3: 0, P4: 0, P5: 1, P6: 0, P7: 1, P8: 1 };
  await waitFor(nx, want, "交界判斷"); await sleep(1500); assert.deepStrictEqual(await nx(), want);
  console.log("✓ 1/1 才轉正職→發、1/1 轉工讀→不發、2/1 才轉→照發、當月薪資領工讀→不發、以前轉過工讀又回任→照發");
  // 國調（2027-01 起）：1/1 調到 1/6（別週）→ 1/1 上班不發補休；取消就恢復
  const w1 = db.doc("stores/聯鑫/weeks/2027-W01"), sup = db.doc("stores/美德/weeks/2027-W01"), day = (name, d, shift, x) => ({ week: "2027-W01", day: d, name, shift, location: "本店", ...x });
  const nj = async (n) => { let v = 0; const s = await db.doc(`employees/${n}/leaveLog/2027-01`).get(); ((s.exists && s.data().records) || []).forEach((r) => { if (r.date === N) v += r.type === "comp_earn" ? 1 : -1; }); return v; };
  const P1 = () => nj("P1");
  const salRef = db.doc("stores/聯鑫/salary/2027-01"), cnt = async () => ((await db.doc("employees/P1/leaveLog/2027-01").get()).data().records || []).length;
  // 收回修改中（草稿）：改班、國調都不動帳本；沒改就重送 → 一筆都不多
  const c0 = await cnt(); assert.strictEqual((await align("m1", req)).granted, 0); assert.strictEqual(await cnt(), c0, "沒改重送不多寫");
  await w1.set({ records: [day("P1", "週三", "排休", { holSwap: N })] }); await w1.set({ records: [] }); await w1.set({ records: [day("P1", "週三", "排休", { holSwap: N })] });
  await sleep(4000); assert.strictEqual(await cnt(), c0, "草稿改班不動帳本");
  assert.deepStrictEqual(await align("m1", req), { ok: true, granted: 0, revoked: 1 }); assert.strictEqual(await cnt(), c0 + 1, "重送只補一筆差額");
  await w1.set({ records: [] }); await align("m1", req); assert.strictEqual(await P1(), 1);
  await salRef.set({ status: "submitted" }, { merge: true });   // 已送出 → 改班即時對齊
  console.log("✓ 收回修改中不動帳本，沒改重送不多寫，有改只補差額");
  await w1.set({ records: [day("P1", "週三", "排休", { holSwap: N })] });
  await waitFor(P1, 0, "調走 → 收回"); assert.strictEqual(await nj("P2"), 1, "別人不受影響");
  const wx = db.doc(`stores/聯鑫/weeks/${X}`), rx = (await wx.get()).data().records;
  await wx.set({ records: rx.map((r) => r.name === "P1" ? { ...r, shift: "8-16" } : r) }, { merge: true });
  await sleep(3000); assert.strictEqual(await P1(), 0, "調走後再改 1/1 的班，仍不發");
  await w1.set({ records: [day("P1", "週三", "7-15", { holSwap: N })] });
  await waitFor(P1, 1, "那天改成上班（殘留 holSwap）→ 恢復");
  await w1.set({ records: [day("P1", "週三", "排休", { holSwap: N })] });
  await waitFor(P1, 0, "再調一次");
  await sup.set({ records: [{ week: "2027-W01", day: "週三", name: "🆘待補1", shift: "15-23", supportEmp: "聯鑫-P1", approvalStatus: "approved" }] });
  await waitFor(P1, 1, "調過去那天又去支援 → 沒放到假，恢復補休");
  await sup.set({ records: [] });
  await waitFor(P1, 0, "支援取消 → 又算調走");
  await w1.set({ records: [day("P1", "週三", "排休")] });
  await waitFor(P1, 1, "取消國調 → 恢復");
  await db.doc("stores/美德/weeks/2026-W53").set({ records: [{ week: "2026-W53", day: "週三", name: "A", shift: "排休", location: "本店", holSwap: D }] });
  await sleep(3000); assert.strictEqual(await net("A"), 1, "2026-12 不適用");
  console.log("✓ 國調：調走不發、取消恢復、去支援恢復、2026 年不適用");
  console.log("✅ 國定假日補休自動對齊全部通過");
  // 聯鑫 2027 元旦單次特例：12/31 晚班、夜班與 1/1 早班補休；1/1 晚班不算；美德照一般規則（1/1 有上班）
  {
    const N = { 早: ["排休", "8-16"], 晚: ["16-02", "排休"], 只晚: ["排休", "16-01"], 夜: ["22-06", "排休"], 白: ["8-16", "排休"], 連: ["16-04", "16-01"] };
    await db.doc("settings/holidays/years/2027").set({ dates: { "2027-01-01": "元旦" } });
    for (const n of Object.keys(N)) await db.doc(`stores/聯鑫/employees/X${n}`).set({ role: "正職", status: "在職" });
    for (const n of ["M1", "M2"]) await db.doc(`stores/美德/employees/${n}`).set({ role: "正職", status: "在職" });
    for (const st of ["聯鑫", "美德"]) await db.doc(`stores/${st}/salary/2027-01`).set({ status: "submitted", records: [] });
    const r3 = (name, day, shift) => ({ week: "2026-W53", day, name, shift, location: "本店" });
    await db.doc("stores/美德/weeks/2026-W53").set({ published: true, records: [r3("M1", "週四", "23-7"), r3("M1", "週五", "排休"), r3("M2", "週四", "排休"), r3("M2", "週五", "15-23")] });
    await db.doc("stores/聯鑫/weeks/2026-W53").set({ published: true, records: Object.keys(N).flatMap((n) => [r3("X" + n, "週四", N[n][0]), r3("X" + n, "週五", N[n][1])]) });
    await db.doc("stores/聯鑫/weeks/2026-W53").set({ publishedBy: "店長", records: Object.keys(N).flatMap((n) => [r3("X" + n, "週四", N[n][0]), r3("X" + n, "週五", N[n][1])]).concat(r3("X早", "週六", "8-16")) }, { merge: true });
    const net27 = async (n) => { const x = await db.doc(`employees/${n}/leaveLog/2027-01`).get(); return ((x.exists && x.data().records) || []).reduce((t, r) => t + (r.type === "comp_earn" ? r.days : r.type === "comp_cancel" ? -r.days : 0), 0); };
    const all27 = async () => { const o = {}; for (const n of ["X早", "X晚", "X只晚", "X夜", "X白", "X連", "M1", "M2"]) o[n] = await net27(n); return o; };
    await waitFor(all27, { X早: 1, X晚: 1, X只晚: 0, X夜: 1, X白: 0, X連: 1, M1: 0, M2: 1 }, "聯鑫元旦特例");
    { const x = (await db.doc("employees/X夜/leaveLog/2027-01").get()).data().records.pop(); assert.ok(/國定假日/.test(x.note) && /元旦特例：12\/31 22-06/.test(x.note), x.note); }
    { const x = (await db.doc("employees/M2/leaveLog/2027-01").get()).data().records.pop(); assert.ok(!/特例/.test(x.note), x.note); }
    console.log("✓ 聯鑫 2027 元旦特例：12/31 晚夜班、1/1 早班補休；美德照一般規則");
  }
  process.exit(0);
})().catch((e) => { console.error("❌", e.message); process.exit(1); });
