// 開運福袋預訂（2026-12-25；門市線下活動的第二個專案，第一個是聖誕歡樂抽 promo.js）
// ─────────────────────────────────────────────────────────────
// 客人：LINE 群組連結／櫃台 QR → LIFF（promo.html?p=bag，畫面在 luckybag-liff.js）→ promoBag 預訂、候補、取消。
// 員工：luckybag-admin.html → promoBagAdmin（標註確認清單、結帳、現場售出、釋出）。
// 前端完全不能直接讀寫這些資料（firestore.rules 的 catch-all 已排除 promo_.*），身分一律由這裡驗證。
//   promo_settings/bag            { campaignId }（沒指定活動時用這個）
//   promo_bag_camps/{cid}         name, storeId, storeName, saleDate, bookUntil, status(open/closed/released), groupInviteUrl, promos[], promoNote
//   promo_bag_items/{cid_品號}     arrived（店裡點選，不給客人看）, sku, name, category, price, stock, reservedCount(reserved+paid), waitlistCount, seq, sortOrder, active
//   promo_bag_orders/{auto}       一筆＝1 個福袋。status：reserved/waitlist/paid/cancelled/released/forfeited/unavailable
//       tagged   店員確認有留貨（客人看到「已保留」）；labeled 商品已貼標（只給店裡看）。2026-12-26 使用者：這是兩件事，各自打勾
//       needUntag 名額讓出後，現場還沒撕標／放回架上（wasTagged、wasLabeled＝讓出當時的狀態）
//       notify   ""／"promoted"／"unavailable"：要在群組 @ 的原因；notifiedAt 已 @ 的時間
//   promo_bag_members/{cid_LINE uid}  客人確認已加入群組（自己勾選，系統無法驗證）
// ⚠️ 改庫存一律走 skuTx()：同一筆交易讀整個品項的預訂，最後由 settle() 統一遞補與重算數量，不要自己加減。
// ⚠️ 這支只能 export 雲端函式，一律 promo 開頭（index.js 用 Object.assign 合併，同名會互蓋）。
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { LINE_TOKEN, VAPID_PRIVATE, deliverToPeople } = require("./common");
const { promoVerifyLine } = require("./promo");

const REGION = "asia-east1";
const STORE_NAME = { meide: "美德", lianxin: "聯鑫", jinhua: "錦花" };
const db = () => getFirestore();
const campRef = (cid) => db().collection("promo_bag_camps").doc(cid);
const itemRef = (cid, sku) => db().collection("promo_bag_items").doc(cid + "_" + sku);
const orders = () => db().collection("promo_bag_orders");
const now = () => FieldValue.serverTimestamp();
const ms = (t) => (t && t.toMillis ? t.toMillis() : 0);
const bad = (m) => new HttpsError("failed-precondition", m);
const str = (v, n) => String(v == null ? "" : v).trim().slice(0, n);

async function loadCamp(cid) {
  if (!cid) { const s = await db().collection("promo_settings").doc("bag").get(); cid = s.exists ? s.data().campaignId : ""; }
  if (!cid) return null;
  if (typeof cid !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(cid)) throw new HttpsError("invalid-argument", "活動代號不正確");
  const c = await campRef(cid).get();
  return c.exists ? { id: cid, ...c.data() } : null;
}
function cleanSku(v) { const s = str(v, 20); if (!/^[A-Za-z0-9-]{1,20}$/.test(s)) throw new HttpsError("invalid-argument", "品號不正確"); return s; }
const canBook = (c) => c.status === "open" && Date.now() <= ms(c.bookUntil);

// ===== 交易核心 =====
// list：[{ ref, d(目前資料), p(要寫回的欄位) }]
function put(o, patch) { Object.assign(o.d, patch); o.p = Object.assign(o.p || {}, patch); }
const active = (l) => l.filter((o) => o.d.status === "reserved" || o.d.status === "paid");
const waiting = (l) => l.filter((o) => o.d.status === "waitlist").sort((a, b) => a.d.seq - b.d.seq);
// 名額讓出：有標註過（或可能正在標）的商品都要去現場確認標註已拿掉
function leave(o, status, extra) { put(o, { status, endedAt: now(), needUntag: true, wasTagged: !!o.d.tagged, wasLabeled: !!o.d.labeled, tagged: false, labeled: false, notify: "", ...extra }); }
// 遞補＋重算數量＋寫回。有空名額就依候補順序補滿；到貨 0 個時候補一併結束
function settle(t, iRef, item, list) {
  const promoted = [];
  if (item.stock <= 0) waiting(list).forEach((o) => put(o, { status: "unavailable", endedAt: now() }));
  let free = item.stock - active(list).length;
  for (const o of waiting(list)) {
    if (free <= 0) break;
    put(o, { status: "reserved", promotedAt: now(), notify: "promoted", notifiedAt: null });
    promoted.push(o); free--;
  }
  list.forEach((o) => { if (o.p) t.set(o.ref, o.p, { merge: true }); });
  t.set(iRef, { stock: item.stock, onsiteSold: item.onsiteSold || 0, seq: item.seq || 0, reservedCount: active(list).length, waitlistCount: waiting(list).length }, { merge: true });
  return promoted;
}
async function skuTx(cid, sku, fn) {
  return db().runTransaction(async (t) => {
    const iRef = itemRef(cid, sku);
    const [c, i] = [await t.get(campRef(cid)), await t.get(iRef)];
    if (!c.exists || !i.exists) throw new HttpsError("not-found", "找不到這個福袋");
    const q = await t.get(orders().where("campaignId", "==", cid).where("sku", "==", sku));
    const item = i.data(), list = q.docs.map((d) => ({ ref: d.ref, id: d.id, d: d.data() }));
    const out = await fn({ camp: c.data(), item, list });
    const promoted = settle(t, iRef, item, list);
    return { ...(out || {}), promoted: promoted.length };
  });
}
async function orderTx(id, fn) {
  if (typeof id !== "string" || !/^[A-Za-z0-9]{10,40}$/.test(id)) throw new HttpsError("invalid-argument", "預訂編號不正確");
  const s = await orders().doc(id).get();
  if (!s.exists) throw new HttpsError("not-found", "找不到這筆預訂");
  return skuTx(s.data().campaignId, s.data().sku, (x) => {
    const o = x.list.find((k) => k.id === id);
    if (!o) throw new HttpsError("not-found", "找不到這筆預訂");
    return fn(o, x);
  });
}
function addOrder(x, cid, sku, who, status) {
  x.item.seq = (x.item.seq || 0) + 1;
  const data = {
    campaignId: cid, storeName: x.camp.storeName || "", sku, itemName: x.item.name, price: x.item.price, status, seq: x.item.seq,
    createdAt: now(), tagged: false, labeled: false, needUntag: false, notify: "", ...who,
  };
  x.list.push({ ref: orders().doc(), d: data, p: { ...data } });
}

// 客人自己取消「已預訂」→ 通知系統管理員（推播優先，沒開推播才發 LINE）。通知失敗不影響取消
async function tellAdmins(text) {
  try {
    const us = await db().collection("users").where("permission", "==", "admin").get();
    const people = us.docs.map((d) => ({ uid: d.id, empName: d.data().empName || "", store: d.data().store || "" }));
    await deliverToPeople(db(), people, text, { line: LINE_TOKEN.value(), vapid: VAPID_PRIVATE.value() }, { url: "luckybag-admin.html" });
  } catch (e) { console.error("[promoBag] 取消通知失敗", e.message); }
}

// ===== 客人 =====
async function publicItems(cid) {
  const s = await db().collection("promo_bag_items").where("campaignId", "==", cid).get();
  return s.docs.map((d) => d.data()).filter((i) => i.active !== false).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
    .map((i) => ({ sku: i.sku, name: i.name, category: i.category || "其他", price: i.price, left: Math.max(0, i.stock - (i.reservedCount || 0)), waiting: i.waitlistCount || 0, out: i.stock <= 0 }));
}
async function myOrders(cid, uid) {
  const [mine, wait] = await Promise.all([
    orders().where("campaignId", "==", cid).where("lineUserId", "==", uid).get(),
    orders().where("campaignId", "==", cid).where("status", "==", "waitlist").get(),
  ]);
  const w = wait.docs.map((d) => d.data());
  return mine.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => ms(a.createdAt) - ms(b.createdAt)).map((o) => ({
    id: o.id, sku: o.sku, itemName: o.itemName, price: o.price, status: o.status, tagged: !!o.tagged, promoted: !!o.promotedAt,
    ...(o.status === "waitlist" ? { pos: w.filter((k) => k.sku === o.sku && k.seq < o.seq).length + 1 } : {}),
  }));
}
exports.promoBag = onCall({ region: REGION, secrets: [LINE_TOKEN, VAPID_PRIVATE] }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  if (!camp) return { campaign: null };
  const cid = camp.id;
  // 定時更新剩餘數量：不含任何個人資料，不用驗證身分
  if (d.action === "items") return { items: await publicItems(cid), canBook: canBook(camp) };
  const who = await promoVerifyLine(d.idToken);
  const mRef = db().collection("promo_bag_members").doc(cid + "_" + who.sub);
  let result = "ok";
  if (d.action === "join") await mRef.set({ displayName: who.name, confirmedAt: now(), campaignId: cid });
  else if (d.action === "book" || d.action === "wait") {
    const sku = cleanSku(d.sku);
    if (!(await mRef.get()).exists) throw bad("請先確認已加入群組，再重新開啟頁面");
    const me = { lineUserId: who.sub, displayName: who.name, source: "liff", entry: d.entry === "qr" ? "qr" : "group" };
    await skuTx(cid, sku, (x) => {
      if (!canBook(x.camp)) throw bad("預訂已截止");
      if (x.item.active === false || x.item.stock <= 0) throw bad("這個福袋已經沒有了");
      const full = active(x.list).length >= x.item.stock;
      if (d.action === "book" && full) { result = "soldout"; return; }
      // 排候補時剛好有人取消 → 直接訂到
      addOrder(x, cid, sku, me, full ? "waitlist" : "reserved");
      result = full ? "waitlist" : "reserved";
    });
  } else if (d.action === "cancel") {
    let gone = null;
    await orderTx(d.orderId, (o) => {
      gone = null;
      if (o.d.campaignId !== cid || o.d.lineUserId !== who.sub) throw new HttpsError("permission-denied", "這不是你的預訂");
      if (o.d.status === "waitlist") { put(o, { status: "cancelled", endedAt: now() }); return; }
      if (o.d.status !== "reserved") throw bad("這筆預訂已經不能取消");
      gone = { name: o.d.displayName, item: o.d.itemName, tagged: !!o.d.tagged, labeled: !!o.d.labeled };
      leave(o, "cancelled", { cancelledBy: "客人" });
    }).then(async (r) => {
      if (gone) await tellAdmins(`🧧 福袋取消預訂\n${gone.name}：${gone.item}\n${gone.labeled ? "商品上的標籤要撕掉" : gone.tagged ? "已留貨，還沒貼標" : "還沒留貨"}${r.promoted ? "，名額已給下一位候補" : ""}`);
    });
  } else if (d.action !== "state") throw new HttpsError("invalid-argument", "不支援的動作");
  const [items, mine, m] = await Promise.all([publicItems(cid), myOrders(cid, who.sub), mRef.get()]);
  return {
    result, items, mine, joined: m.exists, canBook: canBook(camp),
    campaign: { id: cid, name: camp.name || "", storeName: camp.storeName || "", saleDate: camp.saleDate || "", status: camp.status,
      groupInviteUrl: camp.groupInviteUrl || "", promos: camp.promos || [], promoNote: camp.promoNote || "" },
  };
});

// ===== 後台 =====
// staff＝活動門市員工；manager＝活動門市店長；兩者都包含加盟主與 admin
async function bagStaff(request, camp, level) {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const u = (await db().collection("users").doc(request.auth.uid).get()).data() || {};
  if (u.disabled) throw new HttpsError("permission-denied", "此帳號已停用");
  // 到職前（users.preStartUntil，到職日 00:00 自動失效）：這裡有客人名字與結帳，不可用。首頁選單也反灰（home-nav.js HN_PRESTART_LOCKED）
  if (u.preStartUntil && u.preStartUntil.toMillis && u.preStartUntil.toMillis() > Date.now()) throw new HttpsError("failed-precondition", "到職後才能使用");
  const p = u.permission || "", me = { uid: request.auth.uid, name: u.empName || "", perm: p };
  if (["owner", "admin"].includes(p)) return me;
  const same = camp && u.store && u.store === camp.storeName;
  if (same && level !== "owner" && (p === "manager" || (level === "staff" && p === "employee"))) return me;
  throw new HttpsError("permission-denied", level === "staff" ? "只有活動門市的人員可以使用" : level === "manager" ? "需要活動門市店長以上" : "需要加盟主或管理者");
}
const MANAGER = new Set(["release", "setStock", "setStatus"]);
const OWNER = new Set(["saveCamp", "importItems"]);

exports.promoBagAdmin = onCall({ region: REGION }, async (request) => {
  const d = request.data || {}, a = String(d.action || "");
  const camp = a === "saveCamp" ? null : await loadCamp(d.campaignId);
  const me = await bagStaff(request, camp, OWNER.has(a) ? "owner" : MANAGER.has(a) ? "manager" : "staff");
  if (a === "saveCamp") return saveCamp(d, me);
  if (!camp) return { campaign: null, perm: me.perm };
  const cid = camp.id, by = { handledBy: me.name };
  // 只能動自己有權限的那個活動，不能拿別的活動的預訂編號進來
  const own = (fn) => orderTx(d.orderId, (o, x) => { if (o.d.campaignId !== cid) throw new HttpsError("permission-denied", "不是這個活動的預訂"); return fn(o, x); });
  const need = (o, st, m) => { if (!st.includes(o.d.status)) throw bad(m || "狀態已經變了，請重新整理"); };

  switch (a) {
    case "data": {
      const [is, os] = await Promise.all([
        db().collection("promo_bag_items").where("campaignId", "==", cid).get(), orders().where("campaignId", "==", cid).get()]);
      return {
        perm: me.perm,
        campaign: { ...camp, bookUntil: ms(camp.bookUntil), releasedAt: ms(camp.releasedAt), updatedAt: null },
        items: is.docs.map((x) => x.data()).sort((p, q) => (p.sortOrder || 0) - (q.sortOrder || 0)),
        orders: os.docs.map((x) => { const o = x.data(); return { id: x.id, sku: o.sku, itemName: o.itemName, price: o.price, status: o.status, seq: o.seq, name: o.displayName || "（已刪除）",
          who: o.lineUserId ? o.lineUserId.slice(-4) : "", key: o.lineUserId ? "L" + o.lineUserId.slice(-12) : "M" + (o.displayName || ""), source: o.source, entry: o.entry || "",
          tagged: !!o.tagged, labeled: !!o.labeled, wasTagged: !!o.wasTagged, wasLabeled: !!o.wasLabeled, needUntag: !!o.needUntag, notify: o.notify || "", notifiedAt: ms(o.notifiedAt), promotedAt: ms(o.promotedAt), createdAt: ms(o.createdAt), endedAt: ms(o.endedAt) }; }),
      };
    }
    case "tag": await own((o) => { need(o, ["reserved", "paid"]); put(o, { tagged: d.on !== false, taggedAt: now(), taggedBy: me.name }); }); break;
    case "label": await own((o) => { need(o, ["reserved", "paid"]); put(o, { labeled: d.on !== false, labeledAt: now(), labeledBy: me.name }); }); break;
    case "untag": await own((o) => { if (!o.d.needUntag) throw bad("這筆已經處理過了"); put(o, { needUntag: false, untaggedAt: now(), untaggedBy: me.name }); }); break;
    case "pay": await own((o) => { need(o, ["reserved"]); put(o, { status: "paid", paidAt: now(), notify: "", ...by }); }); break;
    case "unpay": await own((o) => { need(o, ["paid"]); put(o, { status: "reserved", paidAt: null, ...by }); }); break;
    case "cancel": await own((o) => {
      need(o, ["reserved", "waitlist"]);
      if (o.d.status === "waitlist") put(o, { status: "cancelled", endedAt: now(), ...by }); else leave(o, "cancelled", { cancelledBy: "店員", ...by });
    }); break;
    case "forfeit": await own((o) => { need(o, ["reserved"]); leave(o, "forfeited", by); }); break;
    case "notified": await own((o) => {
      if (!o.d.notify) throw bad("這筆已經處理過了");
      // 缺貨只要通知到就結束；遞補的留在清單上等客人回應
      put(o, { notifiedAt: now(), ...(o.d.notify === "unavailable" ? { notify: "" } : {}), ...by });
    }); break;
    case "responded": await own((o) => put(o, { notify: "", ...by })); break;
    case "manual": {
      const name = str(d.name, 40), sku = cleanSku(d.sku); if (!name) throw new HttpsError("invalid-argument", "請輸入客人名字");
      let result = "";
      await skuTx(cid, sku, (x) => {
        if (x.camp.status === "released") throw bad("已經釋出，不能再登記");
        if (x.item.stock <= 0) throw bad("這個福袋已經沒有了");
        result = active(x.list).length >= x.item.stock ? "waitlist" : "reserved";
        addOrder(x, cid, sku, { lineUserId: null, displayName: name, source: "manual", ...by }, result);
      });
      return { ok: true, result };
    }
    // 現場售出 1 個：已留貨或貼標的不能賣；還有都沒做的預訂時，最晚訂的那筆改成缺貨並進「群組 @」清單
    case "soldOnsite": {
      let lost = "";
      await skuTx(cid, cleanSku(d.sku), (x) => {
        lost = "";   // 交易可能重試，每次都從頭算
        if (x.item.stock <= 0) throw bad("已經沒有庫存");
        if (active(x.list).length >= x.item.stock) {
          const o = x.list.filter((k) => k.d.status === "reserved" && !k.d.tagged && !k.d.labeled).sort((p, q) => q.d.seq - p.d.seq)[0];
          if (!o) throw bad("剩下的都已經留貨或貼標給客人了");
          put(o, { status: "unavailable", endedAt: now(), notify: "unavailable", notifiedAt: null }); lost = o.d.displayName;
        }
        x.item.stock--; x.item.onsiteSold = (x.item.onsiteSold || 0) + 1;
      });
      return { ok: true, lost };
    }
    // 實際到貨數：依預訂先後保留，超出的改缺貨；比原本多就自動遞補候補
    case "setStock": {
      const n = Number(d.stock); if (!Number.isInteger(n) || n < 0 || n > 999) throw new HttpsError("invalid-argument", "數量不正確");
      const lost = [];
      await skuTx(cid, cleanSku(d.sku), (x) => {
        lost.length = 0;
        const over = active(x.list).length - n;
        const can = x.list.filter((o) => o.d.status === "reserved").sort((p, q) => q.d.seq - p.d.seq);
        if (over > can.length) throw bad("已結帳的數量比這個數字多");
        can.slice(0, Math.max(0, over)).forEach((o) => { lost.push(o.d.displayName); leave(o, "unavailable", { notify: "unavailable", notifiedAt: null, needUntag: !!(o.d.tagged || o.d.labeled) }); });
        x.item.stock = n;
      });
      return { ok: true, lost };
    }
    // 到貨與否只給店裡看（2026-12-25 使用者：客人頁不顯示到貨狀態）
    case "setArrived": {
      const r = itemRef(cid, cleanSku(d.sku)); if (!(await r.get()).exists) throw new HttpsError("not-found", "找不到這個福袋");
      await r.update({ arrived: d.arrived === true, arrivedAt: d.arrived === true ? now() : null, arrivedBy: me.name }); break;
    }
    case "setStatus":
      if (!["open", "closed"].includes(d.status)) throw new HttpsError("invalid-argument", "狀態不正確");
      if (camp.status === "released") throw bad("已經釋出，不能再改");
      await campRef(cid).set({ status: d.status, updatedAt: now(), updatedBy: me.name }, { merge: true }); break;
    case "release": return release(cid, me);
    case "importItems": return importItems(camp, d.items);
    default: throw new HttpsError("invalid-argument", "不支援的動作");
  }
  return { ok: true };
});

// 釋出未結帳：整個活動在同一筆交易完成，中途失敗就全部不動，不會有人被釋出兩次
async function release(cid, me) {
  return db().runTransaction(async (t) => {
    const c = await t.get(campRef(cid));
    if (c.data().status === "released") throw bad("已經釋出過了");
    const is = await t.get(db().collection("promo_bag_items").where("campaignId", "==", cid));
    const os = await t.get(orders().where("campaignId", "==", cid));
    const all = os.docs.map((d) => ({ ref: d.ref, id: d.id, d: d.data() }));
    let released = 0, promoted = 0;
    is.docs.forEach((i) => {
      const item = i.data(), list = all.filter((o) => o.d.sku === item.sku);
      list.filter((o) => o.d.status === "reserved").forEach((o) => { leave(o, "released", { handledBy: me.name }); released++; });
      promoted += settle(t, i.ref, item, list).length;
    });
    t.set(campRef(cid), { status: "released", releasedAt: now(), releasedBy: me.name }, { merge: true });
    return { ok: true, released, promoted };
  });
}

async function saveCamp(d, me) {
  const cid = str(d.campaignId, 40); if (!/^[A-Za-z0-9_-]{3,40}$/.test(cid)) throw new HttpsError("invalid-argument", "活動代號不正確");
  if (!STORE_NAME[d.storeId]) throw new HttpsError("invalid-argument", "門市不正確");
  const until = Date.parse(d.bookUntil); if (!Number.isFinite(until) || !/^\d{4}-\d{2}-\d{2}$/.test(d.saleDate || "")) throw new HttpsError("invalid-argument", "日期不正確");
  const url = str(d.groupInviteUrl, 300); if (url && !/^https:\/\/(line\.me|lin\.ee)\//.test(url)) throw new HttpsError("invalid-argument", "群組連結要是 line.me 開頭");
  const promos = (Array.isArray(d.promos) ? d.promos : []).slice(0, 10).map((p) => ({ threshold: Number(p.threshold) || 0, title: str(p.title, 60), detail: str(p.detail, 100), perItem: !!p.perItem })).filter((p) => p.threshold > 0 && p.title);
  const old = await campRef(cid).get();
  await campRef(cid).set({
    name: str(d.name, 40) || "開運福袋", storeId: d.storeId, storeName: STORE_NAME[d.storeId], saleDate: d.saleDate, bookUntil: Timestamp.fromMillis(until),
    groupInviteUrl: url, promos, promoNote: str(d.promoNote, 200), updatedAt: now(), updatedBy: me.name, ...(old.exists ? {} : { status: "closed" }),
  }, { merge: true });
  if (d.current) await db().collection("promo_settings").doc("bag").set({ campaignId: cid });
  return { ok: true };
}

// 匯入品項：已經有的品項只更新名稱、分類、價格、順序，不動庫存與預訂數
async function importItems(camp, items) {
  if (!Array.isArray(items) || !items.length || items.length > 200) throw new HttpsError("invalid-argument", "品項資料不正確");
  const seen = new Set();
  const rows = items.map((x, k) => {
    const r = { sku: cleanSku(x && x.sku), name: str(x.name, 80), category: str(x.category, 30) || "其他", price: Number(x.price), stock: x.stock == null ? 1 : Number(x.stock), sortOrder: Number(x.sortOrder) || k + 1 };
    if (!r.name || !Number.isInteger(r.price) || r.price < 0 || !Number.isInteger(r.stock) || r.stock < 0 || r.stock > 999) throw new HttpsError("invalid-argument", `第 ${k + 1} 項資料不正確`);
    if (seen.has(r.sku)) throw new HttpsError("invalid-argument", `品號 ${r.sku} 重複`);
    seen.add(r.sku); return r;
  });
  return db().runTransaction(async (t) => {
    const refs = rows.map((r) => itemRef(camp.id, r.sku)), olds = await t.getAll(...refs);
    let added = 0;
    rows.forEach((r, k) => {
      const { stock, ...info } = r;
      if (!olds[k].exists) added++;
      t.set(refs[k], { campaignId: camp.id, storeName: camp.storeName, ...info, ...(olds[k].exists ? {} : { stock, active: true, seq: 0, reservedCount: 0, waitlistCount: 0, onsiteSold: 0 }) }, { merge: true });
    });
    return { ok: true, added, updated: rows.length - added, total: rows.reduce((s, r) => s + r.stock, 0) };
  });
}

// 開賣日後 30 天刪除客人的 LINE 帳號與名稱（每日清理 daily.js 呼叫）
async function purgeBagPersonal(fdb) {
  const cs = await fdb.collection("promo_bag_camps").get(); let n = 0;
  for (const c of cs.docs) {
    const v = c.data(); if (v.personalPurgedAt || !(Date.parse(v.saleDate + "T00:00:00+08:00") + 30 * 86400000 < Date.now())) continue;
    const w = fdb.bulkWriter();
    (await fdb.collection("promo_bag_orders").where("campaignId", "==", c.id).get()).docs.forEach((d) => { w.update(d.ref, { lineUserId: FieldValue.delete(), displayName: FieldValue.delete() }); n++; });
    (await fdb.collection("promo_bag_members").where("campaignId", "==", c.id).get()).docs.forEach((d) => w.delete(d.ref));
    await w.close(); await c.ref.set({ personalPurgedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  return n;
}
Object.defineProperty(module.exports, "purgeBagPersonal", { value: purgeBagPersonal, enumerable: false });
