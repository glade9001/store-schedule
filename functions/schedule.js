// ===== schedule.js（2026-10-16 從 index.js 拆出來；程式原文照搬、只加 require／exports 接線）=====
const R = require("./runners"); // 排程工作登記處（2026-12-04 排程合併）
// 拆法：只有這個功能用到的放這裡，兩個以上功能用到的放 common.js。新增共用小函式請放 common.js。
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const { onDocumentWritten, onDocumentCreated, onDocumentWrittenWithAuthContext } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { empGone, ALLOWED_PERMS, LINE_TOKEN, VAPID_PRIVATE, WEEK_DAYS, addDaysStr, fixStoreName, getAllStores, inQuietHours, maintenanceOn, monthWorkedByEmp, notifyEmployees, notifyStoreManagers, sendPushToUids, week1MondayUTC, weekMondayDate, weekStrOfTp } = require("./common");
async function flushPushQueue(db, vapid) {
  if (!vapid || inQuietHours()) return;
  const snap = await db.collection("pushQueue").orderBy("createdAt").limit(200).get().catch(() => null);
  if (!snap) return;
  for (const d of snap.docs) {
    const q = d.data();
    await sendPushToUids(db, q.uids || [], q.payload || {}, vapid).catch((e) => console.warn("[pushQueue]", e.message));
    await d.ref.delete().catch(() => {});
  }
}
const WEEK_LABELS = ["一", "二", "三", "四", "五", "六", "日"];
// 某人某週的班表 map：day → 顯示字串（休 或 時段）；supportOut：{day:{store,shift}} 去他店支援的日子
function weekShiftMap(records, empName, supportOut) {
  const map = {}; const so = supportOut || {};
  const noteOf = (nt) => nt ? `　📝${String(nt).replace(/\s+/g, " ").trim()}` : "";
  for (const dn of WEEK_DAYS) {
    const r = (records || []).find((x) => x && x.name === empName && x.day === dn && x.shift && String(x.shift).trim() && !x.requestOff);
    if (r) map[dn] = String(r.shift).replace(/,/g, "、") + (r.location && r.location !== "本店" ? `（${r.location}）` : "") + noteOf(r.note);
    else if (so[dn]) map[dn] = `支援${so[dn].store} ${so[dn].shift}` + noteOf(so[dn].note); // 去他店支援(本店無班)→顯示支援，不再誤標「休」
    else map[dn] = "休";
  }
  return map;
}
// 掃其他門市當週待補格，找「本店員工去他店支援(approved)」→ {empName:{day:{store,shift}}}
async function supportOutByEmp(db, homeStore, weekStr) {
  const out = {};
  const cfg = await db.collection("settings").doc("globalConfig").get().catch(() => null);
  const stores = ((cfg && cfg.exists ? cfg.data().stores : []) || []).filter((s) => s && s !== homeStore && s !== "人力支援");
  const pre = `${homeStore}-`;
  for (const st of stores) {
    const wd = await db.collection("stores").doc(st).collection("weeks").doc(weekStr).get().catch(() => null);
    if (!wd || !wd.exists) continue;
    (wd.data().records || []).forEach((r) => {
      if (r && r.approvalStatus === "approved" && typeof r.supportEmp === "string" && r.supportEmp.startsWith(pre) && r.shift) {
        const emp = r.supportEmp.slice(pre.length);
        (out[emp] = out[emp] || {})[r.day] = { store: st, shift: r.shift, note: r.note || "" };
      }
    });
  }
  return out;
}
function weekScheduleText(records, empName, wStr, supportOut) {
  const mon = weekMondayDate(wStr);
  const map = weekShiftMap(records, empName, supportOut);
  return WEEK_DAYS.map((dn, i) => {
    const x = new Date(mon); x.setDate(mon.getDate() + i);
    return `${WEEK_LABELS[i]} ${x.getMonth() + 1}/${x.getDate()}　${map[dn]}`;
  }).join("\n");
}

// 取某店在職員工短名（employees doc id）
async function getActiveEmpNames(db, store) {
  const empsSnap = await db.collection("stores").doc(store).collection("employees").get();
  const out = [];
  empsSnap.forEach((d) => {
    const e = d.data();
    if (!empGone(e)) out.push(d.id);
  });
  return out;
}
// 註：「劃休開放時通知」已改為「截止前2天提醒未劃休者」的排程（見 scheduledLeaveReminder）。

// 排班發布（步驟5）→ 通知全店在職員工
// weekStr 格式 YYYY-Www，複刻前端 weekStringToDate 求週一，組 MM/DD～MM/DD
function weekRangeLabel(wStr) {
  try {
    const [y, w] = String(wStr).split("-W");
    const yr = parseInt(y), wk = parseInt(w);
    const d = new Date(yr, 0, 1);
    const day = d.getDay();
    d.setDate(d.getDate() + (wk - 1) * 7);
    d.setDate(d.getDate() + (day <= 4 ? 1 - day : 8 - day)); // 週一
    const sun = new Date(d); sun.setDate(d.getDate() + 6);
    const md = (x) => `${x.getMonth() + 1}/${x.getDate()}`;
    return `${md(d)}～${md(sun)}`;
  } catch (e) { return wStr; }
}

// ✂️ onSchedulePublished 已整支移除（2026-09-02 額度預算化）。
//    班表「發布」8 月約吃掉 77 則，是額度第二大宗，但它是每週固定時間的常規、完全可預期，
//    不符合「非預期且有期限」的推播門檻。改用 home.html 的首頁橫幅（homeNextWeekBanner）——
//    那裡本來就即時訂閱下週的 published，只是過去沒有主動講出來。
//    ⚠️「已發布之後又被改」才是非預期事件，那條保留（onScheduleChanged → 靜置 10 分鐘後彙整）。
//    ⚠️ deploy 時 Firebase 會問是否刪除這支雲端函式，答 yes。

// 已發布班表被異動（published→published 且 records 變動）→ 不即時發送，改「延遲通知」：
// 進 scheduleNotifyQueue 佇列，靜置滿 10 分鐘無新異動才由 scheduledScheduleNotifyFlush 彙整發送；
// 店長亦可用班表頁「立即通知」按鈕（flushScheduleNotify）即時送出。避免一改就發、通知過於頻繁。
exports.onScheduleChanged = onDocumentWritten(
  { document: "stores/{store}/weeks/{weekStr}", region: "asia-east1" },
  async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : {};
    const after = event.data.after.exists ? event.data.after.data() : {};
    if (!(before.published === true && after.published === true)) return; // 僅已發布週的後續異動
    if (await maintenanceOn(getFirestore())) return; // 維護模式：不排入通知佇列
    const beforeRecs = before.records || [];
    const afterRecs = after.records || [];
    if (JSON.stringify(beforeRecs) === JSON.stringify(afterRecs)) return; // records 沒變（純 metadata 寫入）→ 略過
    const store = fixStoreName(event.params.store);
    const weekStr = event.params.weekStr;
    const db = getFirestore();
    const qref = db.collection("scheduleNotifyQueue").doc(`${store}__${weekStr}`);
    const qs = await qref.get().catch(() => null);
    const nowTs = FieldValue.serverTimestamp();
    if (qs && qs.exists) {
      await qref.update({ lastChangeAt: nowTs }); // 每次新異動 → 重置 10 分鐘靜置計時
    } else {
      // 首次進佇列：baseRecs＝本批異動前的班表，作為「淨變動」比對基準（連改多次只比首尾）
      await qref.set({ store, weekStr, baseRecs: JSON.stringify(beforeRecs), lastChangeAt: nowTs, createdAt: nowTs });
    }
  }
);

// ===== 班表分享連結（2026-10-11）=====
// 管理員在設定頁產生 scheduleShares/{token}，拿連結的人（加盟主／總部）免登入看三店「本週＋下週」班表。
// ・班表要登入才讀得到，所以分享頁不直接讀 Firestore，一律經 getScheduleShare 驗代碼後由後端交資料；
//   只交畫圖用得到的欄位（班別／備註／地點／支援），工號、時薪、員工檔其他欄位一律不出去。
// ・週次以「打開當下」計算，同一條連結每週自動換成新的本週＋下週。
// ・未發布（且未過週五 18:00 自動發布）的週只回「尚未發布」，不露草稿。
// ・連結永久有效，管理員撤銷（revoked=true）後立即失效（使用者 2026-10-11 定案）。
// 規則：scheduleShares 只有 admin 能讀寫；scheduleChanges 前端完全不能碰（catch-all 已排除兩者）。

// 一格的「顯示內容」指紋：只看產圖會畫出來的欄位。劃休申請(requestOff)等不影響畫面的不算異動。
function shareCellSig(r) {
  if (!r) return "";
  const sup = r.approvalStatus === "approved" ? (r.supportEmp || "") : "";
  return [r.shift || "", r.note || "", r.location || "", r.isOT === true ? 1 : 0, sup].join("|");
}
function shareCellMap(records) {
  const m = new Map(); // `${name}|${day}` → 第一筆（與產圖 records.find 相同取法）
  for (const r of (records || [])) {
    if (!r || !r.name || !r.day || r.name === "門市備註") continue;
    const k = `${r.name}|${r.day}`;
    if (!m.has(k)) m.set(k, r);
  }
  return m;
}
function shareCellText(r) {
  if (!r || !r.shift) return "空白";
  const sh = ["排休", "指休"].includes(r.shift) ? "休" : r.shift;
  return sh + (r.location && r.location !== "本店" ? `（${r.location}）` : "");
}
// 週一（UTC 午夜＝台北該日）——與 weekStrOfTp 同一套週次定義
function shareWeekMondayUTC(wStr) {
  const [y, w] = String(wStr).split("-W");
  const d = week1MondayUTC(parseInt(y));
  d.setUTCDate(d.getUTCDate() + (parseInt(w) - 1) * 7);
  return d;
}
// 前端 isAutoPublished：該週週一往前推到上週五 18:00（台北）之後視為已發布
function shareAutoPublished(wStr, nowMs) {
  return nowMs >= shareWeekMondayUTC(wStr).getTime() - 3 * 86400000 + 10 * 3600000;
}

// 發布後的班表被改 → 逐格記下「誰、哪一天、原本→改成、什麼時間、誰改的」
// ⚠️ 用 WithAuthContext 才拿得到修改者；Cloud Functions 自己寫的（Admin SDK）記成「系統」。
// ⚠️ 店名從 event.params 來會是 latin1 亂碼，一定要 fixStoreName（見 reference_cjk_encoding_traps）。
// ⚠️ arrayUnion 會吃掉完全相同的元素 → 每筆帶 at（毫秒）＋序號。
exports.onScheduleCellLog = onDocumentWrittenWithAuthContext(
  { document: "stores/{store}/weeks/{weekStr}", region: "asia-east1" },
  async (event) => {
    if (!event.data.before.exists || !event.data.after.exists) return;
    const before = event.data.before.data() || {};
    const after = event.data.after.data() || {};
    const weekStr = event.params.weekStr;
    const now = Date.now();
    const auto = shareAutoPublished(weekStr, now);
    // 改之前、改之後都已經是「看得到的班表」才算異動（發布那一下本身不算）
    if (!((before.published === true || auto) && (after.published === true || auto))) return;
    if (after.autoFillOffAt && after.autoFillOffAt !== before.autoFillOffAt) return; // 自動發布那一刻的填休，不算發布後異動
    const bm = shareCellMap(before.records), am = shareCellMap(after.records);
    const keys = new Set([...bm.keys(), ...am.keys()]);
    const changed = [];
    for (const k of keys) {
      if (shareCellSig(bm.get(k)) === shareCellSig(am.get(k))) continue;
      const [name, day] = k.split("|");
      changed.push({ name, day, from: shareCellSig(bm.get(k)), to: shareCellSig(am.get(k)),
        fromText: shareCellText(bm.get(k)), toText: shareCellText(am.get(k)) });
    }
    if (!changed.length) return;
    const db = getFirestore();
    let by = "系統";
    // ⚠️ 2026-12-07 修：同薪資修改紀錄，原本 authType 判斷不成立 → 全部記成「系統」，而且沒存 uid（以前的查不回來）
    if (event.authId) {
      const u = await db.collection("users").doc(event.authId).get().catch(() => null);
      if (u && u.exists) { const ud = u.data() || {}; by = ud.displayName || ud.empName || "未知使用者"; }
    }
    const store = fixStoreName(event.params.store);
    const items = changed.map((c, i) => ({ ...c, at: now, seq: i, by, byUid: event.authId || "" }));
    await db.collection("scheduleChanges").doc(`${store}__${weekStr}`).set({
      store, weekStr, updatedAt: now,
      items: FieldValue.arrayUnion(...items),
    }, { merge: true });
  }
);

// 每店「淨異動」：同一格取最早的 from 與最後一次的時間／修改者；最後結果與原本相同（改回去）就不算
// 待補格被認領／取消時，被派去支援的人在「他自己店」的那一格也要標（crossMarks，最後套上）
// 分享頁（getScheduleShare）與查看班表（getScheduleChangeMarks）共用，兩邊黃底才會一致。
// 回傳 [ { '姓名|週一': { at, by } }, ... ]，順序同 stores
function netScheduleChanges(stores, wkData, chSnaps) {
  const crossMarks = [];
  const netByStore = stores.map((s, si) => {
    const out = {};
    const items = (chSnaps[si] && chSnaps[si].exists ? chSnaps[si].data().items : []) || [];
    const cur = shareCellMap(wkData[si].records);
    const byKey = {};
    items.slice().sort((a, b) => (a.at - b.at) || (a.seq - b.seq)).forEach((it) => {
      const k = `${it.name}|${it.day}`;
      if (!byKey[k]) byKey[k] = { day: it.day, from: it.from, at: it.at, by: it.by };
      else { byKey[k].at = it.at; byKey[k].by = it.by; }
    });
    for (const k in byKey) {
      const c = byKey[k];
      const curRec = cur.get(k);
      if (c.from === shareCellSig(curRec)) continue;
      out[k] = { at: c.at, by: c.by };
      const oldSup = String(c.from).split("|")[4] || "";
      const newSup = curRec && curRec.approvalStatus === "approved" ? (curRec.supportEmp || "") : "";
      if (oldSup === newSup) continue;
      for (const sup of [oldSup, newSup]) {
        const dash = sup.indexOf("-");
        const hi = dash > 0 ? stores.indexOf(sup.slice(0, dash)) : -1;
        if (hi >= 0) crossMarks.push({ hi, key: `${sup.slice(dash + 1)}|${c.day}`, at: c.at, by: c.by });
      }
    }
    return out;
  });
  crossMarks.forEach(({ hi, key, at, by }) => {
    const prev = netByStore[hi][key];
    if (!prev || prev.at < at) netByStore[hi][key] = { at, by };
  });
  return netByStore;
}

// 查看班表（員工視角）：發布後有異動的格子黃底。只回傳「哪幾格」，不給時間、修改者、改前內容（scheduleChanges 前端仍不可讀）。
// 那週過完（台北時間過了週日）就不再標。
exports.getScheduleChangeMarks = onCall({ region: "asia-east1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const store = fixStoreName((request.data && request.data.store) || "");
  const wk = String((request.data && request.data.weekStr) || "");
  if (!store || !/^\d{4}-W\d{2}$/.test(wk)) throw new HttpsError("invalid-argument", "缺少 store / weekStr");
  const db = getFirestore();
  const now = Date.now();
  const sunEnd = shareWeekMondayUTC(wk).getTime() + 7 * 86400000 - 8 * 3600000; // 台北週一 00:00 起算 7 天
  if (now >= sunEnd) return { marks: [] };
  const cfg = await db.collection("settings").doc("globalConfig").get().catch(() => null);
  const stores = ((cfg && cfg.exists ? cfg.data().stores : []) || []).filter((s) => s && s !== "人力支援");
  const si = stores.indexOf(store);
  if (si < 0) return { marks: [] };
  const [wkSnaps, chSnaps] = await Promise.all([
    Promise.all(stores.map((s) => db.collection("stores").doc(s).collection("weeks").doc(wk).get().catch(() => null))),
    Promise.all(stores.map((s) => db.collection("scheduleChanges").doc(`${s}__${wk}`).get().catch(() => null))),
  ]);
  const wkData = wkSnaps.map((x) => (x && x.exists ? x.data() : {}));
  if (!(wkData[si].published === true || shareAutoPublished(wk, now))) return { marks: [] };
  return { marks: Object.keys(netScheduleChanges(stores, wkData, chSnaps)[si]) };
});

// 分享頁讀資料：GET ?t=<token>
exports.getScheduleShare = onRequest({ region: "asia-east1" }, async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Cache-Control", "no-store");
  if (req.method === "OPTIONS") { res.set("Access-Control-Allow-Methods", "GET"); res.status(204).send(""); return; }
  if (req.method !== "GET") { res.status(405).json({ error: "method" }); return; }
  const token = String(req.query.t || "");
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) { res.status(404).json({ error: "invalid" }); return; }
  const db = getFirestore();
  const shareRef = db.collection("scheduleShares").doc(token);
  const share = await shareRef.get();
  if (!share.exists || share.data().revoked === true) { res.status(404).json({ error: "invalid" }); return; }
  shareRef.update({ lastViewedAt: Date.now(), views: FieldValue.increment(1) }).catch(() => {});

  const cfg = await db.collection("settings").doc("globalConfig").get().catch(() => null);
  const stores = ((cfg && cfg.exists ? cfg.data().stores : []) || []).filter((s) => s && s !== "人力支援");
  const now = Date.now();
  const tpNow = new Date(now + 8 * 3600000);
  const weekStrs = [weekStrOfTp(tpNow), weekStrOfTp(new Date(tpNow.getTime() + 7 * 86400000))];

  // 顯示名（account.displayName）：所有門市一次讀
  const accSnap = await db.collection("account").get().catch(() => null);
  const nameMapAll = {};
  if (accSnap) accSnap.forEach((d) => { const a = d.data(); if (a.empName && a.displayName) nameMapAll[a.empName] = a.displayName; });
  const empSnaps = await Promise.all(stores.map((s) => db.collection("stores").doc(s).collection("employees").get().catch(() => null)));
  const usedNames = new Set();

  const pick = (r) => ({
    name: r.name, day: r.day, shift: r.shift || "", note: r.note || "", location: r.location || "",
    supportEmp: r.supportEmp || "", approvalStatus: r.approvalStatus || "",
    actualHours: r.actualHours || 0, isOT: r.isOT === true,
  });

  const weeks = [];
  for (const wk of weekStrs) {
    const mon = shareWeekMondayUTC(wk);
    const dates = [], iso = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon.getTime() + i * 86400000);
      dates.push(`${d.getUTCMonth() + 1}/${d.getUTCDate()}`);
      iso.push(d.toISOString().slice(0, 10));
    }
    const monStr = iso[0], sunStr = iso[6];
    const [wkSnaps, chSnaps] = await Promise.all([
      Promise.all(stores.map((s) => db.collection("stores").doc(s).collection("weeks").doc(wk).get().catch(() => null))),
      Promise.all(stores.map((s) => db.collection("scheduleChanges").doc(`${s}__${wk}`).get().catch(() => null))),
    ]);
    const wkData = wkSnaps.map((s) => (s && s.exists ? s.data() : {}));
    const visible = wkData.map((d) => d.published === true || shareAutoPublished(wk, now));

    const netByStore = netScheduleChanges(stores, wkData, chSnaps);

    const storeOut = stores.map((s, si) => {
      const d = wkData[si];
      if (!visible[si]) return { store: s, visible: false };
      const records = (d.records || []).filter((r) => r && r.name && r.day).map(pick);
      // 他店記錄只留「派本店員工去支援且已核准」的格子——產圖只用它判斷 supportOut
      const cross = [];
      stores.forEach((os, oi) => {
        if (oi === si) return;
        (wkData[oi].records || []).forEach((r) => {
          if (r && r.approvalStatus === "approved" && typeof r.supportEmp === "string" && r.supportEmp.startsWith(`${s}-`)) {
            cross.push({ ...pick(r), _store: os, week: wk });
          }
        });
      });
      // 員工列：與排班頁「查閱班表」(loadEmpView) 同一套在職／調職判斷
      const emps = [];
      const published = d.published === true;
      if (empSnaps[si]) empSnaps[si].forEach((doc) => {
        const e = doc.data();
        const row = { name: doc.id, sortKey: e.sortKey || 0 };
        const status = e.status;
        if (!["離職", "調走"].includes(status)) {
          const dep = e.departDate, st = e.startDate;
          if (dep && st && dep < st) {
            if (monStr >= st || sunStr < dep || (dep >= monStr && dep <= sunStr)) emps.push(row);
            return;
          }
          if (st && sunStr < st) return;
          emps.push(row); return;
        }
        // 離職：離職日當週（含）以前仍顯示，離職日起的格子由畫圖端畫空白（同排班頁）
        if (status === "離職") {
          if (e.retireDate && monStr < e.retireDate) { row.retireDate = e.retireDate; emps.push(row); }
          return;
        }
        const eff = e.transferDate;
        if (!eff) return;
        if ((published && eff >= monStr) || eff > sunStr || (eff >= monStr && eff <= sunStr)) emps.push(row);
      });
      emps.sort((a, b) => a.sortKey - b.sortKey);
      records.forEach((r) => usedNames.add(r.name));
      cross.forEach((r) => { if (r.supportEmp) usedNames.add(r.supportEmp.split("-")[1] || ""); });
      emps.forEach((e) => usedNames.add(e.name));
      const changes = netByStore[si];
      const lastChangeAt = Object.values(changes).reduce((m, c) => Math.max(m, c.at), 0) || null;
      return {
        store: s, visible: true, published, publishedAt: d.publishedAt || null, publishedBy: d.publishedBy || "",
        records, cross, emps: emps.map((e) => (e.retireDate ? { name: e.name, retireDate: e.retireDate } : { name: e.name })), changes, lastChangeAt,
      };
    });
    weeks.push({ weekStr: wk, dates, stores: storeOut });
  }
  const names = {};
  usedNames.forEach((n) => { if (nameMapAll[n]) names[n] = nameMapAll[n]; });
  res.json({ title: share.data().label || "", now, weeks, names });
});

// 彙整某週佇列 → 比對 baseRecs vs 目前班表，只通知「班次有淨變動」的在職員工
// force=true 是店長在班表頁按「立即通知」＝明示要發，不受每日上限限制。
async function flushScheduleQueueEntry(db, store, weekStr, baseRecs, token, force) {
  const wkSnap = await db.collection("stores").doc(store).collection("weeks").doc(weekStr).get();
  if (!wkSnap.exists || wkSnap.data().published !== true) return { sent: 0 };
  // 每店每天最多一輪自動異動通知（2026-09-02 額度預算化）：
  // 排班常常是同一天分好幾次修，每修一輪就整店發一次，8 月光班表就吃掉約 138 則。
  // 超過上限的異動不會消失——留在佇列外由隔天第一輪一起帶出（比對基準是「上次發送時的班表」）。
  const dayKey = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const capRef = db.collection("scheduleNotifyDaily").doc(`${store}__${dayKey}`);
  if (!force) {
    const cap = await capRef.get().catch(() => null);
    if (cap && cap.exists) return { sent: 0, skipped: "daily-cap" };
  }
  const curRecs = wkSnap.data().records || [];
  const label = weekRangeLabel(weekStr);
  const active = new Set(await getActiveEmpNames(db, store));
  const changed = [];
  for (const emp of active) {
    if (JSON.stringify(weekShiftMap(baseRecs, emp)) !== JSON.stringify(weekShiftMap(curRecs, emp))) changed.push(emp);
  }
  if (!changed.length) return { sent: 0 };
  const so = await supportOutByEmp(db, store, weekStr);
  await notifyEmployees(
    db, changed, store,
    (name, emp) => `🔔 ${name}，${store} ${label} 班表有異動\n\n${weekScheduleText(curRecs, emp, weekStr, so[emp])}\n\n請至 App 確認最新班表`,
    token,
    { urgent: !!force, push: (name, emp) => ({ title: `🔔 ${label} 班表有異動`, body: weekScheduleText(curRecs, emp, weekStr, so[emp]), url: "schedule-V2.html", tag: `sched-${store}-${weekStr}` }) }
  );
  // 真的送出去才記上限（changed 為 0 時不佔用今天的名額）
  await capRef.set({ store, weekStr, at: new Date().toISOString(), sent: changed.length, force: !!force },
    { merge: true }).catch(() => {});
  return { sent: changed.length };
}
async function monthOtByEmp(db, store, ym) {
  const w = await monthWorkedByEmp(db, store, ym);
  const out = {};
  for (const e in w) out[e] = w[e].ot;
  return out;
}

// 班表變動 → 計算當月加班累計，跨越門檻(黃/紅/嚴重)且「等級升高」時，LINE 通知該店店長
exports.onScheduleOtWarning = onDocumentWritten(
  { document: "stores/{store}/weeks/{weekStr}", region: "asia-east1", secrets: [LINE_TOKEN, VAPID_PRIVATE] },
  async (event) => {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return; // 刪除不處理
    const before = event.data.before.exists ? event.data.before.data() : {};
    if (JSON.stringify(before.records || []) === JSON.stringify(after.records || [])) return; // records 沒變
    if (await maintenanceOn(getFirestore())) return; // 維護模式不發加班預警
    const store = fixStoreName(event.params.store);
    const weekStr = event.params.weekStr;
    const db = getFirestore();
    const token = { line: LINE_TOKEN.value(), vapid: VAPID_PRIVATE.value() };
    // 門檻（可在 settings/globalConfig.otThresholds 調整）
    const cfg = await db.collection("settings").doc("globalConfig").get().catch(() => null);
    const th = (cfg && cfg.exists && cfg.data().otThresholds) || {};
    const YELLOW = th.yellow || 40, RED = th.red || 46, SEVERE = th.severe || 54;
    const rank = { none: 0, yellow: 1, red: 2, severe: 3 };
    const levelOf = (h) => h >= SEVERE ? "severe" : h >= RED ? "red" : h >= YELLOW ? "yellow" : "none";
    const label = { yellow: `接近上限(黃，≥${YELLOW}h)`, red: `超過月上限(紅，≥${RED}h)`, severe: `嚴重(≥${SEVERE}h)` };
    // app 顯示名對照（account.empName → displayName）
    const accSnap = await db.collection("account").where("store", "==", store).get().catch(() => null);
    const dispMap = {};
    if (accSnap) accSnap.forEach((d) => { const a = d.data(); if (a.empName && a.displayName) dispMap[a.empName] = a.displayName; });
    const disp = (nm) => dispMap[nm] || nm;
    // 這週觸及的月份
    const mon = weekMondayDate(weekStr);
    const months = new Set();
    for (let i = 0; i < 7; i++) { const d = new Date(mon); d.setDate(mon.getDate() + i); months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); }
    for (const ym of months) {
      const otMap = await monthOtByEmp(db, store, ym);
      const alertRef = db.collection("stores").doc(store).collection("otAlerts").doc(ym);
      const prevSnap = await alertRef.get().catch(() => null);
      const prevLevels = (prevSnap && prevSnap.exists) ? (prevSnap.data().levels || {}) : {};
      const newLevels = {};
      const notify = [];
      for (const emp in otMap) {
        const lv = levelOf(otMap[emp]);
        newLevels[emp] = lv;
        if (lv !== "none" && rank[lv] > rank[prevLevels[emp] || "none"]) {
          notify.push({ emp, lv, h: Math.round(otMap[emp] * 10) / 10 });
        }
      }
      for (const t of notify) {
        await notifyStoreManagers(db, store, `⚠️ ${store} ${parseInt(ym.split("-")[1])}月加班預警：${disp(t.emp)} 本月加班已達 ${t.h}h（${label[t.lv]}，勞基法 §32 每月上限 46h），請留意排班。`, token,
          { push: { title: `⚠️ ${disp(t.emp)} 本月加班 ${t.h}h`, body: `${store} ${parseInt(ym.split("-")[1])}月・${label[t.lv]}（勞基法每月上限 46h），請留意排班`, url: "schedule-V2.html?mode=admin", tag: `ot-${store}-${ym}-${t.emp}` } });
      }
      await alertRef.set({ levels: newLevels, updatedAt: new Date().toISOString() });
    }
  }
);

// ===== 班表異動「延遲通知」排程：每 5 分鐘檢查佇列，靜置滿 10 分鐘無新異動才彙整發送 =====
R.scheduledScheduleNotifyFlush = ( // 2026-12-04 排程合併：由 schedules.js 依時間呼叫（原設定 { schedule: "*/5 * * * *", timeZone: "Asia/Taipei", region: "asia-east1", secrets: [LINE_TOKEN, VAPID_PRIVATE] }）
  async () => {
    const db = getFirestore();
    if (await maintenanceOn(db)) return; // 維護模式不彙整發送班表異動
    const token = { line: LINE_TOKEN.value(), vapid: VAPID_PRIVATE.value() };
    await flushPushQueue(db, token.vapid); // 夜間排隊的推播，08:00 後送出
    // 22:00–08:00 不自動發班表異動（LINE 與推播都一樣）：佇列留著，早上第一輪再發；店長按「立即通知」不受限
    if (inQuietHours()) return;
    const QUIET_MS = 10 * 60 * 1000;
    const now = Date.now();
    const qsnap = await db.collection("scheduleNotifyQueue").get().catch(() => null);
    if (!qsnap) return;
    for (const d of qsnap.docs) {
      const q = d.data();
      const last = q.lastChangeAt && q.lastChangeAt.toMillis ? q.lastChangeAt.toMillis() : 0;
      if (now - last < QUIET_MS) continue; // 尚未靜置滿 10 分鐘 → 等下輪
      const r = await flushScheduleQueueEntry(db, q.store, q.weekStr, JSON.parse(q.baseRecs || "[]"), token).catch(() => null);
      // 撞到每日上限 → 佇列**不刪**，baseRecs 原封不動留著，隔天第一輪再把「累積的淨變動」一起發。
      // 若這裡照刪，今天被擋下的異動就永遠不會有人被通知（隔天的基準會變成已改後的班表）。
      if (r && r.skipped === "daily-cap") continue;
      await d.ref.delete().catch(() => {});
    }
  }
);

// ===== 班表異動「立即通知」：店長於班表頁按下按鈕 → 馬上彙整發送並清空佇列（僅店長以上）=====
exports.flushScheduleNotify = onCall(
  { region: "asia-east1", secrets: [LINE_TOKEN, VAPID_PRIVATE] },
  async (request) => {
    const auth = request.auth;
    if (!auth) throw new HttpsError("unauthenticated", "請先登入");
    const db = getFirestore();
    const callerSnap = await db.collection("users").doc(auth.uid).get();
    const caller = callerSnap.data();
    if (!caller || !ALLOWED_PERMS.includes(caller.permission)) throw new HttpsError("permission-denied", "僅店長以上可用");
    const store = fixStoreName((request.data && request.data.store) || "");
    const weekStr = (request.data && request.data.weekStr) || "";
    if (!store || !weekStr) throw new HttpsError("invalid-argument", "缺少 store / weekStr");
    const token = { line: LINE_TOKEN.value(), vapid: VAPID_PRIVATE.value() };
    const qref = db.collection("scheduleNotifyQueue").doc(`${store}__${weekStr}`);
    const qs = await qref.get().catch(() => null);
    if (qs && qs.exists) {
      // 有待發異動 → 依 baseRecs 淨變動只通知有異動者
      // force=true：店長明示要發，不受「每店每天一輪」上限限制
      const res = await flushScheduleQueueEntry(db, store, weekStr, JSON.parse(qs.data().baseRecs || "[]"), token, true);
      await qref.delete().catch(() => {});
      return { ok: true, sent: res.sent || 0 };
    }
    // 無待發異動 → 直接把目前已發布班表推給全店在職員工
    const wkSnap = await db.collection("stores").doc(store).collection("weeks").doc(weekStr).get();
    if (!wkSnap.exists || wkSnap.data().published !== true) throw new HttpsError("failed-precondition", "此週尚未發布，無法通知");
    const curRecs = wkSnap.data().records || [];
    const label = weekRangeLabel(weekStr);
    const empNames = await getActiveEmpNames(db, store);
    const so = await supportOutByEmp(db, store, weekStr); // 跨店支援：顯示支援而非「休」
    await notifyEmployees(
      db, empNames, store,
      (name, emp) => `🔔 ${name}，${store} ${label} 班表有異動\n\n${weekScheduleText(curRecs, emp, weekStr, so[emp])}\n\n請至 App 確認最新班表`,
      token,
      { urgent: true, push: (name, emp) => ({ title: `🔔 ${label} 班表有異動`, body: weekScheduleText(curRecs, emp, weekStr, so[emp]), url: "schedule-V2.html", tag: `sched-${store}-${weekStr}` }) }
    );
    return { ok: true, sent: empNames.length };
  }
);

// ============ 推播第一批：恢復當初為省 LINE 額度砍掉的通知（2026-09-15，只發推播）============

// ── 班表已發布（手動發布當下；夜間排隊到 08:00）──
// 取代 2026-09-02 移除的 onSchedulePublished（LINE 版）。pushPublishSent 防止「取消發布→再發布」重複通知。
async function pushSchedulePublished(db, store, weekStr, records, vapid) {
  const sentRef = db.collection("pushPublishSent").doc(`${store}__${weekStr}`);
  const sent = await sentRef.get().catch(() => null);
  if (sent && sent.exists) return { skipped: "already" };
  const label = weekRangeLabel(weekStr);
  const empNames = await getActiveEmpNames(db, store);
  const so = await supportOutByEmp(db, store, weekStr);
  const r = await notifyEmployees(db, empNames, store, () => "", { vapid }, {
    pushOnly: true,
    push: (name, emp) => ({ title: `🗓️ ${store} ${label} 班表已發布`, body: weekScheduleText(records, emp, weekStr, so[emp]), url: "schedule-V2.html", tag: `sched-${store}-${weekStr}` }),
  });
  await sentRef.set({ store, weekStr, at: new Date().toISOString(), push: r.push }).catch(() => {});
  return r;
}

// ── 國定假日補休：班表「發布」時依班表發放／撤銷（使用者 2026-10-15 定案）──
// 原本是排班時每改一格就跳「是否發放」：草稿階段來回改，發放→撤銷→再發放時被「已發放過」擋掉
// （只看有沒有 comp_earn、沒扣 comp_cancel），2026 年有 16 班正職國定假日上班、補休淨額卻是 0。
// 改成：發布前不發；發布當下（手動發布 onSchedulePublishedPush／週五 18:00 自動發布 scheduledAutoPublishPush）
// 依班表把每位正職每個國定假日的補休淨額對齊成「有上班＝1、沒上班＝0」。
// 2026-12-06 起：同步過的週（holidayCompSync 有文件）發布後再改班，後端也自動重新對齊（resyncHolidayCompOnEdit），
// 不再靠前端逐格詢問——美德國慶日 3 位正職有上班、補休卻被撤銷（清格→撤銷→填回沒發），按錯一次就沒人發現。
// 10/15 之前發布的週沒有 holidayCompSync，不會被重新對齊（使用者 10/15 決定已過週次不補發）。
// 補休的真相＝leaveLog 的 comp_earn − comp_cancel（comp-avail.js、leave-page 都這樣算）；每筆帶 ts，避免 arrayUnion 吃掉相同紀錄。
const HOL_OFF = ["排休", "指休", "特休", "補休", "清空", ""];
function weekMonStrOf(wStr) {
  const [y, w] = String(wStr).split("-W").map(Number);
  const d = week1MondayUTC(y);
  d.setUTCDate(d.getUTCDate() + (w - 1) * 7);
  return d.toISOString().slice(0, 10);
}
/**
 * 那一天要算工讀（領加給、不發補休）還是正職（發補休）。補休與加給只能擇一，所以要跟「那個月怎麼領薪水」一致。
 * 只看目前職稱會錯：某人 10 月領工讀薪水（國定假日加給已發）、11 月轉正職，10/25 又多發了一天補休（2026-12-27 查到）。
 * 順序：① 已設定、那天之前生效的職稱異動（班表提前一週發布，1/1 生效的在 12/25 還沒套用）② 轉工讀生效日 ③ 當月薪資紀錄的身分 ④ 目前主檔
 */
const twDateStr = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
function holIsPartTime(date, e, acc, rec) {
  const pt = (role, flag) => !!flag || String(role || "").includes("工讀");
  const eff = acc && (acc.pendingStore ? acc.transferDate : acc.roleChangeDate);
  if (acc && acc.pendingRole && eff && eff <= date) return pt(acc.pendingRole, e.payAsPartTime);
  // 回任正職後 partTimeFrom 可能還留著 → 要目前真的是工讀，或轉換日還沒到，才採用（Codex 12/27）
  if (e.partTimeFrom && e.partTimeFrom <= date && (pt(e.role, e.payAsPartTime) || e.partTimeFrom > twDateStr())) return true;
  if (rec && rec.role) return pt(rec.role, rec.payAsPartTime);
  return pt(e.role, e.payAsPartTime);
}
/**
 * 國調（國定假日調移，2026-12-28）：這家店這個月已調走的國定假日 → Set「姓名|原本的國定假日」，這些不發補休。
 * 班表格子＝排休＋holSwap。限同月、一個假日只調一次、調過去那天沒有去別店支援才算。規則同 salary-calc.js empHolidays。
 */
const HOLSWAP_FROM = "2027-01";
async function holSwapsOf(db, store, ym, hol) {
  const out = new Set(); if (ym < HOLSWAP_FROM) return out;
  const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate(), weeks = [];
  for (let d = 1; d <= last; d++) { const w = weekStrOfTp(new Date(`${ym}-${String(d).padStart(2, "0")}T00:00:00Z`)); if (!weeks.includes(w)) weeks.push(w); }
  const stores = (await getAllStores(db)).filter((x) => x !== "人力支援" && x !== store);
  for (const w of weeks) {
    const s = await db.collection("stores").doc(store).collection("weeks").doc(w).get(); // 讀不到就丟錯，不可當成沒調（會多發）
    const list = ((s.exists && s.data().records) || []).filter((r) => r && r.holSwap && ["排休", "指休"].includes(r.shift));
    if (!list.length) continue;
    const mon = weekMonStrOf(w), away = new Set();
    for (const st of stores) {
      const o = await db.collection("stores").doc(st).collection("weeks").doc(w).get();
      ((o.exists && o.data().records) || []).forEach((r) => { if (r && r.approvalStatus === "approved" && String(r.supportEmp || "").startsWith(store + "-") && !HOL_OFF.includes(String(r.shift || "").trim())) away.add(`${r.supportEmp.slice(store.length + 1)}|${r.day}`); });
    }
    for (const r of list) {
      const di = WEEK_DAYS.indexOf(r.day); if (di < 0) continue;
      const to = addDaysStr(mon, di);
      if (to.slice(0, 7) === ym && String(r.holSwap).slice(0, 7) === ym && hol[r.holSwap] && !hol[to] && !away.has(`${r.name}|${r.day}`)) out.add(`${r.name}|${r.holSwap}`);
    }
  }
  return out;
}
// 2027-01 起（使用者 2026-12-28）：國定假日補休改成「送出薪資時」才發，不再隨班表發布發放。
//   opts.payroll＝'YYYY-MM'：只處理那個月的國定假日（alignHolidayComp 呼叫）；沒帶＝班表發布／改班，只處理 2027 年以前的國定假日。
const HOL_PAY_FROM = "2027-01";
// 國定假日單次特例與「這個班算不算那個國定假日」：同前端 shift-utils.js holShiftException／holShiftCounts，兩份要一致
function holShiftException(date) {
  return date === "2027-01-01" ? { store: "聯鑫", prev: "2026-12-31", splitH: 15 } : null;
}
function holShiftCounts(holDate, store, workDate, shift) {
  const x = holShiftException(holDate);
  if (!x || x.store !== store) return workDate === holDate;
  const m = String(shift || "").trim().match(/^(\d{1,2}(?:\.\d+)?)-/);
  if (!m) return workDate === holDate;
  const startH = parseFloat(m[1]);
  return (workDate === x.prev && startH >= x.splitH) || (workDate === holDate && startH < x.splitH);
}
async function syncHolidayCompForWeek(db, store, weekStr, by, dryRun, opts) {
  const mon = weekMonStrOf(weekStr), dates = WEEK_DAYS.map((_, i) => addDaysStr(mon, i));
  const years = [...new Set(dates.map((d) => d.slice(0, 4)))], hol = {};
  for (const y of years) {
    const hs = await db.collection("settings").doc("holidays").collection("years").doc(y).get().catch(() => null);
    Object.assign(hol, (hs && hs.exists && hs.data().dates) || {});
  }
  const holDays = dates.map((d, i) => ({ d, day: WEEK_DAYS[i], name: hol[d] })).filter((x) => x.name)
    .filter((x) => (opts && opts.payroll) ? x.d.startsWith(opts.payroll) : x.d.slice(0, 7) < HOL_PAY_FROM);
  if (!holDays.length) return null;
  const wk = await db.collection("stores").doc(store).collection("weeks").doc(weekStr).get().catch(() => null);
  if (!wk || !wk.exists) return null;
  // 「那天有沒有上班」看所有門市的班表：調店的人那週的班在舊店、跨店支援的班在對方店（🆘 列 supportEmp＝「本店-姓名」）。
  // 只看本店會把「在別店上班」誤判成沒上班而撤銷（2026-10-15 試跑抓到：調走的正職 9/25 在錦花上班，美德這邊被判撤銷）。
  const working = new Set(), excBy = {}; // excBy：單次特例算到哪一班，寫進補休紀錄的備註
  for (const st of (await getAllStores(db)).filter((x) => x !== "人力支援")) {
    const sw = st === store ? wk : await db.collection("stores").doc(st).collection("weeks").doc(weekStr).get().catch(() => null);
    ((sw && sw.exists && sw.data().records) || []).forEach((r) => {
      if (!r || HOL_OFF.includes(String(r.shift || "").trim())) return;
      const di = WEEK_DAYS.indexOf(r.day); if (di < 0) return;
      for (const h of holDays) {
        if (!holShiftCounts(h.d, st, dates[di], r.shift)) continue; // 平常＝同一天；含單次特例
        const x = holShiftException(h.d), by = x && x.store === st ? `・元旦特例：${+dates[di].slice(5, 7)}/${+dates[di].slice(8)} ${r.shift}` : "";
        const add = (n) => { working.add(`${n}|${h.day}`); if (by) excBy[`${n}|${h.day}`] = by; };
        if (r.name && !String(r.name).startsWith("🆘")) add(r.name);
        if (r.approvalStatus === "approved" && typeof r.supportEmp === "string" && r.supportEmp.includes("-")) add(r.supportEmp.slice(r.supportEmp.indexOf("-") + 1));
      }
    });
  }
  const recs = wk.data().records || [];
  const empSnap = await db.collection("stores").doc(store).collection("employees").get();
  const emps = {}; empSnap.forEach((d) => { emps[d.id] = d.data(); });
  // 判斷身分要用的：帳號上未生效的職稱異動、當月薪資紀錄。讀不到就丟錯（不可當成沒有 → 會多發），發布後改班時會補做
  const accs = {}, recsOf = {};
  (await db.collection("users").where("store", "==", store).get()).forEach((d) => { const u = d.data(); if (u.empName) accs[u.empName] = u; });
  for (const m of [...new Set(holDays.map((h) => h.d.slice(0, 7)))]) {
    const s = await db.collection("stores").doc(store).collection("salary").doc(m).get();
    recsOf[m] = {}; ((s.exists && s.data().records) || []).forEach((r) => { if (r && r.empName) recsOf[m][r.empName] = r; });
  }
  const swapped = new Set();
  for (const m of [...new Set(holDays.map((h) => h.d.slice(0, 7)))]) (await holSwapsOf(db, store, m, hol)).forEach((k) => swapped.add(k));
  const out = { granted: [], revoked: [] }, now = new Date().toISOString();
  for (const name of Object.keys(emps)) {
    const e = emps[name];
    for (const h of holDays) {
      if (holIsPartTime(h.d, e, accs[name], recsOf[h.d.slice(0, 7)][name])) continue; // 工讀不發補休；加盟主照發（使用者 2026-10-15 確認）
      const r = recs.find((x) => x && x.name === name && x.day === h.day);
      const isWorking = working.has(`${name}|${h.day}`);
      const ym = h.d.slice(0, 7), yr = h.d.slice(0, 4);
      const empRef = db.collection("employees").doc(name), logRef = empRef.collection("leaveLog").doc(ym);
      const netOf = (snap) => {
        let net = 0;
        ((snap && snap.exists && snap.data().records) || []).forEach((x) => {
          if (!x || x.date !== h.d || !(x.source === "holiday" || String(x.note || "").includes("國定假日"))) return;
          const n = parseFloat(x.days) || 1;
          if (x.type === "comp_earn") net += n; else if (x.type === "comp_cancel") net -= n;
        });
        return net;
      };
      const target = isWorking && !swapped.has(`${name}|${h.d}`) ? 1 : 0; // 已國調到別天 → 那天是一般上班，不發補休
      // 讀淨額→寫差額放在同一個交易：連續改班觸發的多次對齊同時跑時，Firestore 會讓後到的重讀重算，不會重複發放／收回（Codex 12/6 審查）
      const plan = (net) => {
        if (net === target || (net > 1 && target)) return null;
        const diff = target - net; // +1 發放、−1 撤銷（net 異常時一次補齊到 target）
        return { diff, rec: { date: h.d, type: diff > 0 ? "comp_earn" : "comp_cancel", days: Math.abs(diff), source: "holiday", savedBy: by, ts: Date.now(),
          note: `${h.d} ${h.name} 國定假日補休${diff > 0 ? "" : "撤銷"}（${opts && opts.payroll ? "薪資送出" : "班表" + (opts && opts.resync ? "修改" : "發布")}時依班表${diff > 0 ? "發放" : "撤銷"}${diff > 0 ? excBy[`${name}|${h.day}`] || "" : ""}）` } };
      };
      let done;
      if (dryRun) done = plan(netOf(await logRef.get().catch(() => null)));
      else {
        done = await db.runTransaction(async (t) => {
          const p = plan(netOf(await t.get(logRef)));
          if (p) t.set(logRef, { records: FieldValue.arrayUnion(p.rec) }, { merge: true });
          return p;
        });
      }
      if (!done) continue;
      const diff = done.diff;
      (diff > 0 ? out.granted : out.revoked).push({ name, date: h.d, holiday: h.name, shift: r ? r.shift : "" });
      if (dryRun) continue;
      // 舊統計欄（會漂、計算不讀，只為跟前端逐格發放一致）
      const inc = FieldValue.increment(diff);
      await empRef.collection("comp").doc(yr).set({ earned: inc }, { merge: true }).catch(() => {});
      await empRef.collection("leaves").doc(yr).set({ earnedComp: inc, updatedAt: now }, { merge: true }).catch(() => {});
    }
  }
  if (dryRun) return out;
  const syncRef = db.collection("holidayCompSync").doc(`${store}__${weekStr}`);
  if (opts && opts.payroll) {
    if (out.granted.length || out.revoked.length) console.log("[holidayCompPay]", store, opts.payroll, JSON.stringify(out));
    return out;
  }
  if (opts && opts.resync) {   // 發布後改班重新對齊：保留第一次發布的紀錄，有變動才追加
    if (out.granted.length || out.revoked.length) await syncRef.set({ resyncs: FieldValue.arrayUnion({ at: now, by, ...out }) }, { merge: true });
  } else await syncRef.set({ store, weekStr, at: now, by, ...out });
  if (out.granted.length || out.revoked.length) console.log("[holidayCompSync]", store, weekStr, JSON.stringify(out));
  return out;
}

// 發布後改班 → 國定假日補休自動重新對齊（2026-12-06）。只處理「已同步過」的週；改到的人可能是別店支援，所以三店都重對。
// 班表內容沒變（只改了發布旗標、備註以外的欄位）或這週沒有國定假日就不做事。
const HOL_RESYNC_FROM_WEEK = "2026-W42"; // 發布時同步（10/15 34dee87）從這週起；同 schedule-v2-leave.js
function holRecKey(r) { return r ? [r.name, r.day, String(r.shift || "").trim(), r.supportEmp || "", r.approvalStatus || "", r.holSwap || ""].join("|") : ""; }
async function resyncHolidayCompOnEdit(db, weekStr, before, after, by) {
  const a = (after.records || []).map(holRecKey).sort().join("\n"), b = (before.records || []).map(holRecKey).sort().join("\n");
  if (a === b) return;
  // 國調新增、取消、或那天改成去支援：原本的國定假日可能在別週 → 那一週也要重新對齊
  const swapWeeks = new Set();
  const recsA = after.records || [], recsB = before.records || [];
  const collect = (rs) => rs.forEach((r) => { if (r && /^\d{4}-\d{2}-\d{2}$/.test(r.holSwap || "")) swapWeeks.add(weekStrOfTp(new Date(`${r.holSwap}T00:00:00Z`))); });
  collect(recsA); collect(recsB);
  const supKey = (rs) => rs.filter((r) => r && r.supportEmp).map(holRecKey).sort().join("\n");
  if (supKey(recsA) !== supKey(recsB)) for (const st of (await getAllStores(db)).filter((x) => x !== "人力支援")) {
    const s = await db.collection("stores").doc(st).collection("weeks").doc(weekStr).get(); collect((s.exists && s.data().records) || []);
  }
  swapWeeks.delete(weekStr);
  for (const w of [...swapWeeks, weekStr]) await resyncHolidayWeek(db, w, by);
}
async function resyncHolidayWeek(db, weekStr, by) {
  const mon = weekMonStrOf(weekStr), dates = WEEK_DAYS.map((_, i) => addDaysStr(mon, i)), hol = {};
  for (const y of [...new Set(dates.map((d) => d.slice(0, 4)))]) {
    const hs = await db.collection("settings").doc("holidays").collection("years").doc(y).get().catch(() => null);
    Object.assign(hol, (hs && hs.exists && hs.data().dates) || {});
  }
  if (!dates.some((d) => hol[d])) return;
  // 2027-01 起的國定假日：那個月薪資已送出（待審／已審／已發布）才跟著改班重新對齊。
  // 草稿、收回修改中都不動帳本，等（重新）送出時只補差額，免得收回一次就多一串「發了又收」（使用者 2026-12-28）
  const payMonths = [...new Set(dates.filter((d) => hol[d] && d.slice(0, 7) >= HOL_PAY_FROM).map((d) => d.slice(0, 7)))];
  for (const ym of payMonths) for (const st of (await getAllStores(db)).filter((x) => x !== "人力支援")) {
    const sal = await db.collection("stores").doc(st).collection("salary").doc(ym).get();
    if (sal.exists && ["submitted", "approved", "published"].includes(sal.data().status)) await syncHolidayCompForWeek(db, st, weekStr, by ? `班表修改（${by}）` : "班表修改", false, { payroll: ym });
  }
  if (!dates.some((d) => hol[d] && d.slice(0, 7) < HOL_PAY_FROM)) return;
  for (const st of (await getAllStores(db)).filter((x) => x !== "人力支援")) {
    // 同步過、或已手動發布的週才對齊（發布時同步失敗也能在改班時補上；Codex 12/6）。發布前的草稿不動。
    // 10/15 前發布的舊週只靠 published 也會進來 → 用 HOL_RESYNC_FROM_WEEK 擋（使用者 10/15：已過週次不補發）
    if (weekStr < HOL_RESYNC_FROM_WEEK) continue;
    const synced = await db.collection("holidayCompSync").doc(`${st}__${weekStr}`).get().catch(() => null);
    if (!synced || !synced.exists) {
      const sw = await db.collection("stores").doc(st).collection("weeks").doc(weekStr).get().catch(() => null);
      if (!(sw && sw.exists && sw.data().published === true)) continue;
      await syncHolidayCompForWeek(db, st, weekStr, by ? `班表修改（${by}）` : "班表修改");   // 第一次：寫完整同步紀錄
      continue;
    }
    await syncHolidayCompForWeek(db, st, weekStr, by ? `班表修改（${by}）` : "班表修改", false, { resync: true });
  }
}

// 某店某月的國定假日補休依目前班表對齊（送出薪資、離職或年底結算前呼叫；重跑安全，淨額已對就不寫）
async function alignHolidayCompMonth(db, store, ym, by) {
  const last = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate(), weeks = [], res = { granted: [], revoked: [] };
  for (let d = 1; d <= last; d++) { const w = weekStrOfTp(new Date(`${ym}-${String(d).padStart(2, "0")}T00:00:00Z`)); if (!weeks.includes(w)) weeks.push(w); }
  for (const w of weeks) {
    const o = await syncHolidayCompForWeek(db, store, w, by, false, { payroll: ym });
    if (o) { res.granted.push(...o.granted); res.revoked.push(...o.revoked); }
  }
  return res;
}
exports.alignHolidayComp = onCall({ region: "asia-east1" }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const db = getFirestore(), caller = (await db.collection("users").doc(request.auth.uid).get()).data();
  if (!caller || !ALLOWED_PERMS.includes(caller.permission)) throw new HttpsError("permission-denied", "僅店長以上可用");
  const store = String((request.data && request.data.store) || ""), ym = String((request.data && request.data.ym) || "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || !(await getAllStores(db)).includes(store)) throw new HttpsError("invalid-argument", "門市或月份不對");
  if (caller.permission === "manager" && caller.store !== store) throw new HttpsError("permission-denied", "只能處理自己門市");
  if (ym < HOL_PAY_FROM) return { ok: true, granted: 0, revoked: 0 };
  const sal = await db.collection("stores").doc(store).collection("salary").doc(ym).get();
  if (sal.exists && sal.data().status === "published") throw new HttpsError("failed-precondition", "這個月薪資已發布");
  const r = await alignHolidayCompMonth(db, store, ym, `薪資送出（${caller.displayName || caller.empName || ""}）`);
  return { ok: true, granted: r.granted.length, revoked: r.revoked.length };
});

exports.onSchedulePublishedPush = onDocumentWritten(
  { document: "stores/{store}/weeks/{weekStr}", region: "asia-east1", secrets: [VAPID_PRIVATE] },
  async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : {};
    const after = event.data.after.exists ? event.data.after.data() : {};
    if (before.published === true || after.published !== true) { // 不是「剛發布」
      await resyncHolidayCompOnEdit(getFirestore(), event.params.weekStr, before, after, after.updatedBy || after.publishedBy || "")
        .catch((e) => console.error("[holidayCompResync]", event.params.store, event.params.weekStr, e));
      return;
    }
    const db = getFirestore();
    // 國定假日補休依班表同步（維護中也要做：這是員工權益，不是通知）；失敗不擋推播，週五自動發布時會補做
    await syncHolidayCompForWeek(db, fixStoreName(event.params.store), event.params.weekStr, after.publishedBy ? `班表發布（${after.publishedBy}）` : "班表發布")
      .catch((e) => console.error("[holidayCompSync]", event.params.weekStr, e));
    if (await maintenanceOn(db)) return;
    await pushSchedulePublished(db, fixStoreName(event.params.store), event.params.weekStr, after.records || [], VAPID_PRIVATE.value());
  }
);

// ── 週五 18:00 自動發布：店長沒手動發布的下週班表，前端此時起視為已發布（isAutoPublishedHome）→ 補推 ──
// ── 自動發布填休（使用者 2026-11-28）：週五 18:00 自動發布時，跟手動發布一樣把空白格填「排休」 ──
// ・人員與日子照排班頁 schedule-v2-save.js 的週人員規則：尚未到職、離職日（含）以後、調走生效日（含）以後、
//   離開到回任之間的日子不填；🆘 待補列不填。
// ・只有備註、沒有班別的格子：保留備註等原有欄位，只填班別（備註不能清掉）。
// ・支援日在本店本來就記「休」（派出去支援的人在本店是休假，畫面顯示支援班），所以不用排除。
// ・用交易讀寫，避免蓋掉店長同一刻存的班表；寫入帶 autoFillOffAt，onScheduleCellLog 看到就不記成「發布後異動」。
function offFillDayOk(e, date) {
  const status = e.status;
  if (status === "離職") return !!e.retireDate && date < e.retireDate;
  if (status === "調走") return !!e.transferDate && date < e.transferDate;
  const dep = e.departDate, st = e.startDate;
  if (dep && st && dep < st) return date < dep || date >= st;
  if (st && date < st) return false;
  if (e.retireDate && date >= e.retireDate) return false;
  return true;
}
async function autoFillOffForWeek(db, store, weekStr) {
  const mon = weekMonStrOf(weekStr), dates = WEEK_DAYS.map((_, i) => addDaysStr(mon, i));
  const empSnap = await db.collection("stores").doc(store).collection("employees").get();
  const emps = []; empSnap.forEach((d) => { if (!d.id.startsWith("🆘")) emps.push({ name: d.id, ...d.data() }); });
  const ref = db.collection("stores").doc(store).collection("weeks").doc(weekStr);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return 0;
    const d = snap.data();
    if (d.published === true) return 0;
    const recs = (d.records || []).slice();
    if (!recs.some((r) => r && r.shift)) return 0; // 空班表不發、也不填
    let n = 0;
    for (const e of emps) {
      WEEK_DAYS.forEach((day, i) => {
        if (!offFillDayOk(e, dates[i])) return;
        const idx = recs.findIndex((r) => r && r.name === e.name && r.day === day && r.week === weekStr);
        const ex = idx !== -1 ? recs[idx] : null;
        if (ex && ex.shift && String(ex.shift).trim() !== "") return;
        if (ex) recs[idx] = { ...ex, shift: "排休", location: ex.location || "本店", actualHours: 0, isOT: false, isHourly: false };
        else recs.push({ week: weekStr, day, name: e.name, shift: "排休", location: "本店", note: "", actualHours: 0, isOT: false, isHourly: false, supportEmp: "", approvalStatus: "", requestOff: false, lawOverrides: [] });
        n++;
      });
    }
    if (n) tx.update(ref, { records: recs, autoFillOffAt: Date.now() });
    return n;
  });
}

R.scheduledAutoPublishPush = ( // 2026-12-04 排程合併：由 schedules.js 依時間呼叫（原設定 { schedule: "0 18 * * 5", timeZone: "Asia/Taipei", region: "asia-east1", secrets: [VAPID_PRIVATE], retryCount: 3 }）
  // retryCount：這支也負責國定假日補休同步，失敗要重跑（重跑安全：推播有 pushPublishSent、補休有 holidayCompSync 去重）
  async () => {
    const db = getFirestore();
    if (await maintenanceOn(db)) return;
    const nextTp = new Date(Date.now() + 8 * 3600000 + 3 * 86400000); // 週五 +3 天＝下週一
    const weekStr = weekStrOfTp(nextTp);
    for (const store of (await getAllStores(db)).filter((s) => s !== "人力支援")) {
      const wd = await db.collection("stores").doc(store).collection("weeks").doc(weekStr).get().catch(() => null);
      if (!wd || !wd.exists) continue;
      let d = wd.data();
      // 填休要在補休同步之前（同步會看班表）；失敗不擋發布
      if (d.published !== true) {
        const n = await autoFillOffForWeek(db, store, weekStr).catch((e) => { console.error("[autoFillOff]", store, weekStr, e); return 0; });
        if (n) {
          console.log("[autoFillOff]", store, weekStr, n);
          const re = await wd.ref.get().catch(() => null);
          if (re && re.exists) d = re.data();
        }
      }
      // 國定假日補休：這週還沒依班表同步過（沒手動發布、或手動發布時同步失敗）→ 自動發布這一刻補做
      const synced = await db.collection("holidayCompSync").doc(`${store}__${weekStr}`).get().catch(() => null);
      if (!synced || !synced.exists) await syncHolidayCompForWeek(db, store, weekStr, "班表自動發布").catch((e) => console.error("[holidayCompSync]", store, weekStr, e));
      if (d.published === true) continue; // 已手動發布（當時已通知）
      if (!(d.records || []).some((r) => r && r.shift)) continue; // 空班表不發
      await pushSchedulePublished(db, store, weekStr, d.records || [], VAPID_PRIVATE.value());
    }
  }
);
