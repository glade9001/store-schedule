// 團購第 2 階段：LIFF 前台的下單 API（2026-10-10）
const R = require("./runners"); // 排程工作登記處（2026-12-04 排程合併）
// 使用者決定用 Cloud Functions（不用規格書的 Apps Script）：同專案、Admin SDK 免金鑰、
// 防超賣用 Firestore transaction，跟後台手動補單（groupbuy-page.js）同一套規則。
//
// 安全設計（客人不登入 Firebase，身分全靠 LINE ID Token）：
//  1. 每次呼叫都帶 liff.getIDToken()，伺服器向 LINE 驗證（https://api.line.me/oauth2/v2.1/verify），
//     userId 一律取驗證結果的 sub，**不信任前端傳來的任何身分欄位**。
//  2. client_id（LINE Login Channel ID）存在 gb_settings/liff.channel_id，只有加盟主／admin 能改（firestore.rules）。
//  3. 訂單文件 ID 固定為 {campaignId}_{LINE userId}：同一位客人同一檔團購只有一筆，改數量／取消只能動自己的。
//  4. 時間以伺服器為準：status 必須是 open 且 end_time 未到；數量受每人上限與剩餘庫存限制。
//  5. 取貨門市＝連結上的門市（使用者 2026-10-10：先不開放跨店取貨）；同一檔已在別店訂過就擋。
//
// 模擬器測試：FUNCTIONS_EMULATOR=true 時接受 "TEST:<userId>:<暱稱>" 假 token（正式環境絕不會走到）。
const { onCall, HttpsError } = require("firebase-functions/v2/https");
// firebase-admin 新式（模組化）寫法：14 版起拿掉了 admin.firestore()／admin.auth() 這類舊寫法（2026-10-16 改）
const { getFirestore } = require("firebase-admin/firestore");
const { FieldValue } = require("firebase-admin/firestore");   // 早期 admin.firestore.FieldValue 在這支模組取不到（模擬器實測 undefined）才改直接引入；現在全專案都用新式寫法

const REGION = "asia-east1";
const STORES = { meide: "美德", lianxin: "聯鑫", jinhua: "錦花" };

// 「最近 +1」（2026-10-13 使用者：詳細頁顯示，暱稱要遮蔽）：存在 gb_campaigns.recent，開放中的團購任何人可讀（連沒登入的外部瀏覽器）
// → 這裡只放遮好的暱稱，不放 userId、大頭貼、手機。k＝userId 雜湊前 10 碼，只用來在客人自己取消時把那筆拿掉。
const RECENT_MAX = 5;
function maskName(n) {
  const a = Array.from(String(n || "").replace(/\s+/g, ""));
  if (!a.length) return "LINE 用戶";
  return a.length <= 2 ? a[0] + "○" : a[0] + "○" + a[a.length - 1];   // 中間不管幾個字都只放一個 ○，不洩漏長度
}
function recentKey(userId) { return require("crypto").createHash("sha256").update("gbr:" + userId).digest("hex").slice(0, 10); }
function pushRecent(list, e) { return [e].concat((list || []).filter((x) => x && x.k !== e.k)).slice(0, RECENT_MAX); }
// 店長在團購頁取消／改數量／刪單（前端 transaction 直寫，不經過這支檔案）→ 觸發器同步「最近 +1」（2026-10-13 使用者：取消的不要顯示）
// 取消／刪單＝拿掉；新訂單或加量＝排到最前面（店長補單也算，2026-10-13 使用者）；減量＝只改份數不往前排。
// 清單裡已經是同一份數就不寫，所以 placeOrderTx 自己寫過的不會重複寫、也不會把時間洗掉。
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
exports.onGbOrderRecentSync = onDocumentWritten({ document: "gb_orders/{oid}", region: REGION }, async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after.exists ? event.data.after.data() : null;
  const o = after || before;
  if (!o || !o.campaign_id) return;
  const gone = !after || after.status === "cancelled";
  if (!gone && (after.status !== "active" || (before && before.status === "active" && before.qty === after.qty))) return;   // 份數沒變（付款、備註…）或已取貨／未取不用管
  const k = recentKey(o.line_user_id || "manual:" + event.params.oid);
  const db = getFirestore(), ref = db.collection("gb_campaigns").doc(String(o.campaign_id));
  await db.runTransaction(async (t) => {
    const cs = await t.get(ref);
    if (!cs.exists) return;
    const list = cs.data().recent || [], cur = list.find((x) => x && x.k === k);
    const was = before && before.status === "active" ? before.qty || 0 : 0, q = after ? after.qty || 0 : 0;
    let next;
    if (gone) { if (!cur) return; next = list.filter((x) => x && x.k !== k); }
    else if (cur && cur.q === q) return;
    else if (q > was) next = pushRecent(list, { n: maskName(after.display_name), q, s: after.store || "", t: Date.now(), k });
    else if (cur) next = list.map((x) => (x && x.k === k ? Object.assign({}, x, { q }) : x));
    else return;
    if (JSON.stringify(next) === JSON.stringify(list)) return;
    t.update(ref, { recent: next });
  });
});

async function verifyLineToken(idToken) {
  if (typeof idToken !== "string" || idToken.length < 10 || idToken.length > 4096) {
    throw new HttpsError("unauthenticated", "請從 LINE 開啟這個頁面");
  }
  if (process.env.FUNCTIONS_EMULATOR === "true" && idToken.startsWith("TEST:")) {
    const [, sub, name] = idToken.split(":");
    return { sub, name: name || "測試客人", picture: null };
  }
  const db = getFirestore();
  const cfg = await db.collection("gb_settings").doc("liff").get();
  const channelId = cfg.exists ? String(cfg.data().channel_id || "") : "";
  if (!channelId) throw new HttpsError("failed-precondition", "團購尚未設定完成，請稍後再試");
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }).toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.sub) throw new HttpsError("unauthenticated", "LINE 登入已過期，請關閉頁面重新開啟");
  return { sub: j.sub, name: j.name || "", picture: j.picture || null };
}

function cleanStore(s) {
  s = String(s || "");
  if (!STORES[s]) throw new HttpsError("invalid-argument", "門市連結不正確");
  return s;
}
function cleanQty(q) {
  q = Number(q);
  if (!Number.isInteger(q) || q < 0 || q > 999) throw new HttpsError("invalid-argument", "數量不正確");
  return q;
}
function endMs(c) { const t = c.end_time; return t && typeof t.toMillis === "function" ? t.toMillis() : NaN; }
function isOpen(c) { const e = endMs(c); return c.status === "open" && isFinite(e) && Date.now() < e; }


/**
 * 下單／加量（LIFF 與群組 +1 共用）。錯誤一律丟 HttpsError，details.kind 標原因給群組 +1 分流：
 *   closed／store／other_store／limit／stock／not_found
 */
// ---- 額滿自動開下一團（2026-10-11 使用者：「若超出數量，會自動開第二團」）----
// 開團勾 auto_next（且有設總庫存）→ 這一團裝不下時，訂單整筆放進「下一團」；下一團不存在就由伺服器建立
// （複製設定、文件 ID 固定為 {第一團 ID}_r{團次}，同時兩個人觸發也只會建一份）。每一團各自結算、各自通知。
function roundTitle(c, n) { return String(c.title || "").replace(/（第\d+團）$/, "") + `（第${n}團）`; }
function nextRoundDoc(c, curId, n) {
  const seriesId = c.series_id || curId;
  return {
    id: `${seriesId}_r${n}`,
    data: {
      title: roundTitle(c, n), description: c.description || "", price: c.price || 0, images: c.images || [],
      available_stores: c.available_stores || [], stock: c.stock, per_user_limit: c.per_user_limit || 0,
      end_time: c.end_time, arrival_date: c.arrival_date || null, pickup_deadline: c.pickup_deadline || null,
      success_rule: c.success_rule || "guaranteed", min_qty: c.min_qty || null, per_batch: c.per_batch === true, is_test: c.is_test === true,
      auto_next: true, series_id: seriesId, round: n, status: "open", ordered_qty: 0, ordered_by_store: {},
      // 多規格（2026-10-11）：下一團沿用同一組規格
      opt_group: c.opt_group || null, opt_code: c.opt_code || null, opt_label: c.opt_label || null, base_title: c.base_title || null,
      source_hq_post_id: c.source_hq_post_id || null, created_by: "system", created_by_name: "額滿自動開團",
      created_at: FieldValue.serverTimestamp(), updated_at: FieldValue.serverTimestamp(), settled_by: null, settled_at: null,
    },
  };
}
/** 在 transaction 裡從 cid 往後找第一個裝得下 add 份的團；回傳 { id, ref, c, create }（create＝要新建的資料） */
async function pickRound(t, db, cid, add) {
  let id = cid, ref = db.collection("gb_campaigns").doc(cid), snap = await t.get(ref);
  if (!snap.exists) return null;
  let c = snap.data();
  for (let guard = 0; guard < 20; guard++) {
    const fits = c.stock == null || (c.ordered_qty || 0) + add <= c.stock;
    if (fits || c.auto_next !== true || c.stock == null || add > c.stock) return { id, ref, c, create: null };
    const n = (c.round || 1) + 1, nx = nextRoundDoc(c, id, n);
    const nref = db.collection("gb_campaigns").doc(nx.id), ns = await t.get(nref);
    if (!ns.exists) return { id: nx.id, ref: nref, c: Object.assign({}, nx.data, { ordered_qty: 0, ordered_by_store: {} }), create: nx.data };
    id = nx.id; ref = nref; c = ns.data();
  }
  return { id, ref, c, create: null };
}

/**
 * 下單／加量（LIFF 與群組 +1 共用）。錯誤一律丟 HttpsError，details.kind 標原因給群組 +1 分流：
 *   closed／store／other_store／limit／stock／not_found
 */
async function placeOrderTx({ cid, store, userId, name, picture, add, source, sourceMessageId }) {
  const db = getFirestore();
  const E = (code, msg, kind) => new HttpsError(code, msg, { kind });
  return db.runTransaction(async (t) => {
    const first = await t.get(db.collection("gb_campaigns").doc(cid));
    if (!first.exists) throw E("not-found", "團購不存在", "not_found");
    if (!isOpen(first.data())) throw E("failed-precondition", "這檔團購已截單", "closed");
    const r = await pickRound(t, db, cid, add);
    const c = r.c, tid = r.id;
    if (!isOpen(c)) throw E("failed-precondition", "這檔團購已截單", "closed");
    if (!(c.available_stores || []).includes(store)) throw E("failed-precondition", `這檔團購沒有開放給${STORES[store]}`, "store");
    const oRef = db.collection("gb_orders").doc(`${tid}_${userId}`);
    const os = await t.get(oRef);
    const o = os.exists ? os.data() : null;
    if (o && o.status === "active" && o.store !== store) {
      throw E("failed-precondition", `你已經在${STORES[o.store] || o.store}訂了這檔，要改到${STORES[store]}請先取消原訂單`, "other_store");
    }
    const before = o && o.status === "active" ? (o.qty || 0) : 0;
    const after = before + add;
    const limit = c.per_user_limit || 0;
    if (after > limit) throw E("failed-precondition", before ? `每人上限 ${limit} 份，你已訂 ${before} 份` : `每人上限 ${limit} 份`, "limit");
    const now = c.ordered_qty || 0;
    if (c.stock != null && now + add > c.stock) throw E("failed-precondition", `剩餘數量不足，只剩 ${Math.max(0, c.stock - now)} 份`, "stock");
    const obs = Object.assign({}, c.ordered_by_store || {}); obs[store] = (obs[store] || 0) + add;
    const ts = FieldValue.serverTimestamp();
    const recent = pushRecent(r.create ? [] : c.recent, { n: maskName(name), q: after, s: store, t: Date.now(), k: recentKey(userId) });   // 同一人再加量＝更新成最新、份數是他的總數
    if (r.create) t.set(r.ref, Object.assign({}, r.create, { ordered_qty: add, ordered_by_store: obs, recent }));
    else t.update(r.ref, { ordered_qty: now + add, ordered_by_store: obs, recent, updated_at: ts });
    if (o) {
      t.update(oRef, { qty: after, status: "active", store, display_name: name || o.display_name || "", picture_url: picture || o.picture_url || null, updated_at: ts });
    } else {
      t.set(oRef, {
        campaign_id: tid, store, source, source_message_id: sourceMessageId || null, line_user_id: userId,
        display_name: name || "", picture_url: picture || null, note: "", qty: after, status: "active", paid: false,
        created_by: null, created_by_name: source === "group_text" ? "群組 +1" : "LINE 下單", created_at: ts, updated_at: ts, picked_up_at: null, picked_up_by: null,
      });
    }
    t.set(db.collection("gb_customers").doc(userId), { display_name: name || "", picture_url: picture || null, last_order_at: ts }, { merge: true });
    return { qty: after, title: c.title || "", campaignId: tid, round: c.round || 1, ordered: now + add, rule: c.success_rule || "guaranteed", minQty: c.min_qty || 0, perBatch: !!c.per_batch,
      inStore: c.success_rule !== "threshold" && !!(c.in_store_by || {})[store], store };
  });
}

/**
 * 下單／加量：{ idToken, campaignId, store, qty }
 * 已有訂單（訂購中）→ 數量「加上」qty；已取消 → 重新以 qty 成立
 */
// 手機（2026-10-11 使用者：「要收手機，避免棄單」）：台灣手機 09 開頭 10 碼；只存在 gb_customers，員工可讀
function cleanPhone(p) {
  const s = String(p || "").replace(/[\s-]/g, "").normalize("NFKC");
  if (!/^09\d{8}$/.test(s)) throw new HttpsError("invalid-argument", "手機號碼格式不正確（09 開頭共 10 碼）");
  return s;
}
exports.gbSetPhone = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await verifyLineToken(d.idToken);
  const phone = cleanPhone(d.phone);
  await getFirestore().collection("gb_customers").doc(who.sub).set({ phone, phone_updated_at: FieldValue.serverTimestamp(), display_name: who.name || "" }, { merge: true });
  return { ok: true, phone };
});

exports.gbPlaceOrder = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await verifyLineToken(d.idToken);
  // LIFF 下單一定要先留手機（群組 +1 拿不到手機，不在此限）
  const cu = await getFirestore().collection("gb_customers").doc(who.sub).get();
  if (!cu.exists || !cu.data().phone) throw new HttpsError("failed-precondition", "第一次下單請先留手機號碼", { kind: "need_phone" });
  const store = cleanStore(d.store);
  const add = cleanQty(d.qty);
  if (add < 1) throw new HttpsError("invalid-argument", "數量至少 1");
  const cid = String(d.campaignId || "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cid)) throw new HttpsError("invalid-argument", "團購不存在");
  const result = await placeOrderTx({ cid, store, userId: who.sub, name: who.name, picture: who.picture, add, source: "liff" });
  return { ok: true, ...result };
});

/** 改數量／取消自己的訂單：{ idToken, campaignId, qty }（qty=0 ＝ 取消）；截單前才能改 */
exports.gbUpdateMyOrder = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await verifyLineToken(d.idToken);
  const qty = cleanQty(d.qty);
  const cid = String(d.campaignId || "");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cid)) throw new HttpsError("invalid-argument", "團購不存在");
  const db = getFirestore();
  const cRef = db.collection("gb_campaigns").doc(cid);
  const oRef = db.collection("gb_orders").doc(`${cid}_${who.sub}`);   // 只會是自己的那筆
  await db.runTransaction(async (t) => {
    const [cs, os] = [await t.get(cRef), await t.get(oRef)];
    if (!cs.exists || !os.exists) throw new HttpsError("not-found", "找不到這筆訂單");
    const c = cs.data(), o = os.data();
    if (o.status !== "active") throw new HttpsError("failed-precondition", "這筆訂單已經不能修改");
    if (!isOpen(c)) throw new HttpsError("failed-precondition", "已截單，不能再修改");
    if (qty > (c.per_user_limit || 0)) throw new HttpsError("failed-precondition", `每人上限 ${c.per_user_limit} 份`);
    const delta = qty - (o.qty || 0);
    const now = c.ordered_qty || 0;
    if (delta > 0 && c.stock != null && now + delta > c.stock) throw new HttpsError("failed-precondition", `剩餘數量不足，只能再加 ${Math.max(0, c.stock - now)} 份`);
    const obs = Object.assign({}, c.ordered_by_store || {}); obs[o.store] = Math.max(0, (obs[o.store] || 0) + delta);
    const ts = FieldValue.serverTimestamp();
    t.update(oRef, qty === 0 ? { status: "cancelled", cancelled_by: "customer", cancelled_at: ts, updated_at: ts } : { qty, updated_at: ts });
    // 最近 +1：取消就拿掉；改數量只更新份數，不往前排（不是新的 +1）
    const k = recentKey(who.sub);
    const recent = (c.recent || []).filter((x) => x && (x.k !== k || qty > 0)).map((x) => (x.k === k ? Object.assign({}, x, { q: qty }) : x));
    t.update(cRef, { ordered_qty: Math.max(0, now + delta), ordered_by_store: obs, recent, updated_at: ts });
  });
  return { ok: true };
});

/** 我的訂單：{ idToken } → 自己全部的團購訂單（含團購名稱、價格、狀態、可否修改） */
exports.gbMyOrders = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await verifyLineToken(d.idToken);
  const db = getFirestore();
  const sn = await db.collection("gb_orders").where("line_user_id", "==", who.sub).limit(50).get();
  const orders = sn.docs.map((x) => x.data()).filter((o) => o.status !== "cancelled");
  const cids = [...new Set(orders.map((o) => o.campaign_id))];
  const camps = {};
  await Promise.all(cids.map(async (id) => { const c = await db.collection("gb_campaigns").doc(id).get(); if (c.exists) camps[id] = c.data(); }));
  const out = orders.filter((o) => camps[o.campaign_id]).map((o) => {
    const c = camps[o.campaign_id];
    const ms = (x) => (x && typeof x.toMillis === "function" ? x.toMillis() : null);
    return {
      campaignId: o.campaign_id, title: c.title || "", price: c.price || 0, image: (c.images || [])[0] || null,
      store: o.store, qty: o.qty, status: o.status, paid: !!o.paid, campaignStatus: c.status,
      endTime: ms(c.end_time), arrivalDate: ms(c.arrival_date), pickupDeadline: ms(c.pickup_deadline),
      perUserLimit: c.per_user_limit || 0, editable: o.status === "active" && isOpen(c),
      inStore: c.success_rule !== "threshold" && !!(c.in_store_by || {})[o.store],
    };
  }).sort((a, b) => (b.endTime || 0) - (a.endTime || 0));
  const cu = await db.collection("gb_customers").doc(who.sub).get();
  return { ok: true, name: who.name, phone: cu.exists ? (cu.data().phone || "") : "", orders: out };
});

// =====================================================================
// 第 4 階段：門市群組 +1 監聽（2026-10-10，分支 feature/gb-bot，未部署）
// =====================================================================
// 機器人「711團購小幫手」加入三個門市客人群組，把直接留言的 +1 轉成訂單或待確認項目。
// 安全：
//  ・Webhook 驗 LINE 官方簽章（X-Line-Signature＝HMAC-SHA256(Channel Secret, 原始內容)）。規格書因 Apps Script 讀不到標頭
//    才改用「網址秘密參數」，Cloud Functions 讀得到標頭，所以用官方做法。
//  ・白名單：只處理 gb_bot_groups 裡「已核准＋門市監聽」的群組；新加入的群組先「待核准」，24 小時沒核准自動退出。
//  ・機器人只用免費的「回覆」訊息，不主動推播；只在三種情況回覆：無法判斷商品、已截單、超過每人上限。
// 金鑰（使用者建好 Messaging API Channel 後用 firebase functions:secrets:set 設定，不進程式碼）：
//   LINE_GB_CHANNEL_SECRET、LINE_GB_ACCESS_TOKEN
const crypto = require("crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const { parsePlus, matchPost, postLongEnough, postLooksLikeHq, postNorm } = require("./gb-parse");

// ---- 貼文對應：圖文一起轉發（2026-11-06）----
// 總部圖文轉到群組通常是「圖片＋文字」兩則，客人常引用圖片回 +1。同一個人 POST_MEDIA_MS 內貼的圖片／影片，
// 跟最近的那則已對應貼文（含連結的文案、或比對到總部原文的轉發）算同一篇；圖片在文字前後都可以，取時間最近的。
// gb_post_media/{groupId}：只放訊息 ID、userId 雜湊、時間，最多 12 筆、3 分鐘內有效；不存圖片內容。
const POST_MEDIA_MS = 3 * 60000;
const mediaRef = (db, gid) => db.collection("gb_post_media").doc(gid);
// 圖文一起轉發時兩則的 webhook 幾乎同時到 → 一律用 transaction（Codex 2026-11-06：讀改寫會互蓋）；
// 時間用 LINE 事件的 timestamp（不是函式收到的時間），重送、亂序也算得對
async function mapMedia(tx, db, msgId, cid, store, dist, cur) {
  if (cur && !(cur.via === "media" && cur.media_dist > dist)) return;   // 已有更近的對應，或本來就是文案本身
  tx.set(db.collection("gb_post_map").doc(msgId), { campaign_id: cid, store, posted_at: FieldValue.serverTimestamp(), via: "media", media_dist: dist });
}
async function notePostMedia(db, src, msgId, store, ts) {
  if (!src.userId) return;
  const u = recentKey(src.userId), ref = mediaRef(db, src.groupId), mref = db.collection("gb_post_map").doc(msgId);
  await db.runTransaction(async (tx) => {
    const [ds, ms] = await Promise.all([tx.get(ref), tx.get(mref)]);
    const d = ds.exists ? ds.data() : {}, lp = d.last_post;
    if (lp && lp.u === u && Math.abs(ts - lp.t) < POST_MEDIA_MS) {
      if (lp.cid) await mapMedia(tx, db, msgId, lp.cid, store, Math.abs(ts - lp.t), ms.exists ? ms.data() : null);
      else if (lp.draft) tx.set(db.collection("gb_post_draft").doc(lp.draft), { media: FieldValue.arrayUnion(msgId) }, { merge: true });   // 還沒開團的轉發：圖片跟著那則文字，開團時一起對應
    }
    const items = (d.items || []).filter((x) => Math.abs(ts - x.t) < POST_MEDIA_MS).concat([{ id: msgId, u, t: ts }]).slice(-12);
    tx.set(ref, { items, t: ts }, { merge: true });
  });
}
async function linkPostMedia(db, src, cid, store, ts) {
  if (!src.userId) return;
  const u = recentKey(src.userId), ref = mediaRef(db, src.groupId);
  await db.runTransaction(async (tx) => {
    const ds = await tx.get(ref), d = ds.exists ? ds.data() : {};
    const mine = (d.items || []).filter((y) => y.u === u && Math.abs(ts - y.t) < POST_MEDIA_MS);
    const cur = await Promise.all(mine.map((x) => tx.get(db.collection("gb_post_map").doc(x.id))));
    for (let i = 0; i < mine.length; i++) await mapMedia(tx, db, mine[i].id, cid, store, Math.abs(ts - mine[i].t), cur[i].exists ? cur[i].data() : null);
    const lp = d.last_post;
    if (!lp || ts >= lp.t) tx.set(ref, { last_post: { u, cid, t: ts }, t: ts }, { merge: true });
  });
}
// ---- 先轉發、後開團（2026-12-01 使用者）----
// 轉發總部圖文時還沒建團購 → 比對不到。把那則文字（postNorm 後）暫存在 gb_post_draft/{訊息ID}，1 天後刪；
// 同一個人 3 分鐘內貼的圖片／影片記在 media（圖片在文字前：取 gb_post_media 的 items；在文字後：notePostMedia 看 last_post.draft）。
// 開團時 onGbCampaignOpenMatch 回頭比對，對到就寫 gb_post_map，並把引用那則貼文、還在待確認的 +1 自動補成訂單。
const POST_DRAFT_MS = 86400000;
async function notePostDraft(db, src, msgId, store, isTest, text, ts) {
  const u = src.userId ? recentKey(src.userId) : "", ref = mediaRef(db, src.groupId);
  await db.runTransaction(async (tx) => {
    const ds = await tx.get(ref), d = ds.exists ? ds.data() : {};
    const before = u ? (d.items || []).filter((y) => y.u === u && Math.abs(ts - y.t) < POST_MEDIA_MS).map((y) => y.id) : [];
    tx.set(db.collection("gb_post_draft").doc(msgId), { group_id: src.groupId, store, is_test: isTest, norm: postNorm(text).slice(0, 3000), media: before, t: ts, created_at: FieldValue.serverTimestamp() });
    if (u && (!d.last_post || ts >= d.last_post.t)) tx.set(ref, { last_post: { u, cid: null, draft: msgId, t: ts }, t: ts }, { merge: true });
  });
}
async function matchDraftsForCampaign(db, cid) {
  const cs = await db.collection("gb_campaigns").doc(cid).get();
  if (!cs.exists) return { matched: 0, resolved: 0 };
  const c = cs.data();
  if (!isOpen(c) || !postLongEnough(c.description || "")) return { matched: 0, resolved: 0 };
  const stores = (c.available_stores || []).filter((s) => STORES[s]);
  if (!stores.length) return { matched: 0, resolved: 0 };
  const keyOf = (d) => d.data().opt_group || d.data().series_id || d.id;
  const myKey = keyOf(cs);
  const drafts = (await db.collection("gb_post_draft").where("store", "in", stores).get()).docs
    .filter((d) => Date.now() - (Number(d.data().t) || 0) < POST_DRAFT_MS && (d.data().is_test === true) === (c.is_test === true));
  if (!drafts.length) return { matched: 0, resolved: 0 };
  const open = (await db.collection("gb_campaigns").where("status", "==", "open").get()).docs.filter((d) => isOpen(d.data()));
  let matched = 0, resolved = 0;
  for (const dr of drafts) {
    const x = dr.data();
    // 跟這家店所有開放中的團一起比（同一套門檻／差距規則），最像的是這一團才算
    const cand = open.filter((d) => (d.data().is_test === true) === (x.is_test === true) && (d.data().available_stores || []).includes(x.store));
    if (matchPost(x.norm, cand.map((d) => ({ key: keyOf(d), desc: d.data().description || "" }))) !== myKey) continue;
    // 用 transaction 搶這筆暫存：多規格一次建好幾檔會同時觸發，只能有一個去補單，否則會重複下單
    let ids = null;
    await db.runTransaction(async (tx) => {
      const cur = await tx.get(dr.ref);
      if (!cur.exists) return;
      ids = [dr.id].concat(cur.data().media || []);
      ids.forEach((id, i) => tx.set(db.collection("gb_post_map").doc(id), Object.assign({ campaign_id: cid, store: x.store, posted_at: FieldValue.serverTimestamp(), via: i ? "media" : "desc_late" }, i ? { media_dist: 0 } : {})));
      tx.delete(dr.ref);
    });
    if (!ids) continue;
    matched++;
    for (const qid of ids) {
      const r = await learnQuotedPost(db, { quoted_message_id: qid, store: x.store }, cid, "auto:open_match").catch((e) => { console.warn("[draftMatch]", qid, e.message); return { resolved: 0 }; });
      resolved += r.resolved || 0;
    }
  }
  if (matched) console.log("[draftMatch]", cid, { matched, resolved });
  return { matched, resolved };
}
// 團購變成「開放中」時（新建就開放，或草稿改開放）跑一次；描述改了不重跑（暫存只有 1 天，開團當下最重要）
exports.onGbCampaignOpenMatch = onDocumentWritten({ document: "gb_campaigns/{cid}", region: REGION }, async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after.exists ? event.data.after.data() : null;
  if (!after || after.status !== "open" || (before && before.status === "open")) return;
  await matchDraftsForCampaign(getFirestore(), event.params.cid);
});

const GB_SECRET = defineSecret("LINE_GB_CHANNEL_SECRET");
const GB_TOKEN = defineSecret("LINE_GB_ACCESS_TOKEN");
const NAME_CODE = { "美德": "meide", "聯鑫": "lianxin", "錦花": "jinhua" };
const LINE_API = process.env.GB_LINE_API || "https://api.line.me";   // 模擬器測試時指向假的 LINE 伺服器

async function lineApi(path, method, body) {
  const r = await fetch(LINE_API + path, {
    method: method || "GET",
    headers: Object.assign({ Authorization: "Bearer " + GB_TOKEN.value() }, body ? { "Content-Type": "application/json" } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`LINE API ${path} ${r.status}`);
  const txt = await r.text();
  return txt ? JSON.parse(txt) : {};
}
async function reply(replyToken, text) {
  if (!replyToken) return;
  await lineApi("/v2/bot/message/reply", "POST", { replyToken, messages: [{ type: "text", text: text.slice(0, 1000) }] }).catch((e) => console.warn("[gbBot reply]", e.message));
}
/** 機器人安靜時段：台灣時間 21:30～隔天 08:00 不在群組回覆（2026-10-10 使用者：避免打擾群組客人）。
 *  訂單照樣登記；回覆權杖過期就不能用，所以不補發（補發要用推播，群組會照人數扣額度）。
 *  ⚠️ 前端 gb-common.js 的 gbQuietNow 是同一個規則，改時間兩邊一起改 */
function gbQuietNow(t) {
  const d = new Date((t || Date.now()) + 8 * 3600000), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return m >= 21 * 60 + 30 || m < 8 * 60;
}
async function groupReply(replyToken, text) {
  if (gbQuietNow()) return;
  await reply(replyToken, text);
}
function sigOk(raw, sig) {
  if (!raw || !sig) return false;
  const mac = crypto.createHmac("sha256", GB_SECRET.value()).update(raw).digest();
  let got; try { got = Buffer.from(sig, "base64"); } catch (e) { return false; }
  return got.length === mac.length && crypto.timingSafeEqual(got, mac);
}
function countdownText(ordered, min, perBatch) {
  if (perBatch && min > 0) {   // 每 N 份成一團（2026-10-13）：跟前端 gb-common.js gbProgTxt 同一套說法
    const g = Math.floor((ordered || 0) / min), r = (ordered || 0) % min;
    const p = !g ? `還差 ${min - r} 份成團` : `🎉 已成 ${g} 團` + (r ? `・第 ${g + 1} 團還差 ${min - r} 份` : "");
    return `🎯 目前 ${ordered} 份（三店合計）・${p}`;
  }
  const lack = Math.max(0, (min || 0) - (ordered || 0));
  return lack > 0 ? `🎯 目前 ${ordered} 份，還差 ${lack} 份成團（三店合計）` : `🎉 已達成團門檻 ${min} 份，確定成團！`;
}
async function liffLink(store) {
  const s = await getFirestore().collection("gb_settings").doc("liff").get().catch(() => null);
  const id = s && s.exists ? s.data().liff_id : "";
  return id ? `https://liff.line.me/${id}?store=${store}` : "";
}

exports.gbLineWebhook = onRequest({ region: REGION, secrets: [GB_SECRET, GB_TOKEN] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("method"); return; }
  if (!sigOk(req.rawBody, req.get("x-line-signature"))) { res.status(401).send("signature"); return; }
  const events = (req.body && req.body.events) || [];
  for (const ev of events) {
    try { await handleEvent(ev); } catch (e) { console.error("[gbBot]", e && e.message); }
  }
  res.status(200).send("ok");
});

// ---- 1 對 1（加好友、圖文選單、私訊）：2026-10-11 ----
// 一律用免費的「回覆」；歡迎訊息由這裡發，LINE 官方帳號後台內建的「加入好友的歡迎訊息」要關掉，不然會收到兩則。
const HOWTO_TEXT = "🛍️ 團購怎麼買？\n\n" +
  "1️⃣ 點下方選單「我要下單」，選好取貨門市（只要選一次）\n" +
  "2️⃣ 看到喜歡的商品，按「＋1 我要」選數量\n" +
  "3️⃣ 第一次下單請留手機，到貨時門市才聯絡得到你\n" +
  "4️⃣ 到貨後到門市取貨付款 💰\n\n" +
  "📋 想改數量或取消：選單「我的訂單」（截單前都可以改）\n" +
  "👥 有加入門市群組的話，在團購貼文下面喊「+1」也可以";
async function replyMsgs(replyToken, messages) {
  if (!replyToken) return;
  await lineApi("/v2/bot/message/reply", "POST", { replyToken, messages }).catch((e) => console.warn("[gbBot reply]", e.message));
}
async function handleUserEvent(ev) {
  const src = ev.source || {};
  const liffId = await (async () => { const s = await getFirestore().collection("gb_settings").doc("liff").get().catch(() => null); return s && s.exists ? s.data().liff_id || "" : ""; })();
  const shop = liffId ? `https://liff.line.me/${liffId}` : "";
  const shopBtn = shop ? [{ type: "action", action: { type: "uri", label: "🛒 我要下單", uri: shop } }] : [];
  const howBtn = { type: "action", action: { type: "postback", label: "❓ 怎麼團購", data: "gb=howto", displayText: "怎麼團購？" } };
  if (ev.type === "follow") {
    let name = "";
    if (src.userId) { try { name = (await lineApi(`/v2/bot/profile/${src.userId}`)).displayName || ""; } catch (e) {} }
    await replyMsgs(ev.replyToken, [{
      type: "text",
      text: `嗨${name ? " " + name : ""}！我是莉學商行的團購小幫手 🛍️\n\n` +
        "7-ELEVEN 美德・聯鑫・錦花三家門市的團購都在這裡下單，到店取貨付款。\n\n" +
        "👇 點下方選單「我要下單」，就能看目前開放中的團購" + (shop ? `\n${shop}` : ""),
      quickReply: { items: shopBtn.concat([howBtn]) },
    }]);
    return;
  }
  const isHowto = (ev.type === "postback" && ev.postback && ev.postback.data === "gb=howto") ||
    (ev.type === "message" && ev.message && ev.message.type === "text" && /怎麼(團購|買|訂|下單)|教學|使用說明/.test(ev.message.text || ""));
  if (isHowto) { await replyMsgs(ev.replyToken, [{ type: "text", text: HOWTO_TEXT, quickReply: { items: shopBtn.length ? shopBtn : [howBtn] } }]); return; }
  // 其他私訊不自動回（留給門市在官方帳號後台手動回覆）
}

async function handleEvent(ev) {
  const src = ev.source || {};
  if (src.type === "user") { await handleUserEvent(ev); return; }
  if (src.type !== "group" || !src.groupId) return;          // 多人聊天不處理
  const db = getFirestore();
  const gRef = db.collection("gb_bot_groups").doc(src.groupId);
  if (ev.type === "join") {
    const g = await gRef.get();
    if (g.exists && g.data().status === "approved") { await gRef.update({ rejoined_at: FieldValue.serverTimestamp() }); return; }
    let name = "";
    try { name = (await lineApi(`/v2/bot/group/${src.groupId}/summary`)).groupName || ""; } catch (e) {}
    await gRef.set({ status: "pending", mode: "pending", store: "", name, joined_at: FieldValue.serverTimestamp() }, { merge: true });
    return;
  }
  if (ev.type === "leave") { await gRef.set({ status: "left", left_at: FieldValue.serverTimestamp() }, { merge: true }); return; }
  if (ev.type === "message" && ev.message && (ev.message.type === "image" || ev.message.type === "video")) {
    const g0 = (await gRef.get()).data();
    if (g0 && (g0.status === "approved" || g0.status === "pending")) await notePostMedia(db, src, ev.message.id, g0.store || "", Number(ev.timestamp) || Date.now());
    return;
  }
  if (ev.type !== "message" || !ev.message || ev.message.type !== "text") return;
  const gs = await gRef.get();
  const g = gs.exists ? gs.data() : null;
  const text = String(ev.message.text || ""), msgId = ev.message.id;

  // 小編貼了含團購連結的訊息 → 記下「訊息 ID → 團購」，客人引用這則回覆 +1 就知道是哪一檔。
  // 待核准的群組也先記（2026-10-11：先貼文案、後核准，客人回覆舊文案 +1 對不到）；只記訊息→團購，不含客人資料
  const lm = text.match(/liff\.line\.me\/[^\s?]+\?[^\s]*\bc=([A-Za-z0-9_-]{1,64})/);
  if (lm && g && (g.status === "approved" || g.status === "pending")) {
    const store = g.store || "";
    // c＝團購 ID，或 4 碼短碼（2026-10-11 連結縮短：campaign.short）
    let cid = lm[1];
    if (cid.length <= 6) { const q = await db.collection("gb_campaigns").where("short", "==", cid).limit(1).get(); if (!q.empty) cid = q.docs[0].id; }
    await db.collection("gb_post_map").doc(msgId).set({ campaign_id: cid, store, posted_at: FieldValue.serverTimestamp() });
    await linkPostMedia(db, src, cid, store, Number(ev.timestamp) || Date.now());
    return;
  }
  if (!g || g.status !== "approved" || g.mode !== "store_listen" || !STORES[g.store]) return;   // 白名單外一律丟棄
  const store = g.store;

  // 聖誕歡樂抽「查中獎」（2026-11-29，functions/promo.js）：只有客人主動問才回，不受安靜時段限制（使用者選 A）；reply 不計額度。
  // 先比對文字才讀資料庫，一般聊天不多花讀取；只回活動門市的群組
  const promoAns = await require("./promo").promoGroupAnswer(text, store, src.groupId).catch((e) => { console.warn("[promo ask]", e.message); return null; });
  if (promoAns) { await replyMsgs(ev.replyToken, [{ type: "text", text: promoAns.slice(0, 5000) }]); return; }   // reply() 會截到 1000 字，名單會被切掉

  // 下單頁（LIFF）代發的「✅ 已登記 商品 +N」：訂單已經成立，不可再當 +1 建單。
  // 代發文字本身已經帶成團倒數／已訂份數（2026-10-11），機器人不用再回
  if (/^✅\s*已登記/.test(text)) return;
  const p = parsePlus(text);
  if (!p) {                                                    // 不是 +1：不存檔、不回應
    // 轉發的總部原文（2026-11-06）：跟開放中團購的說明比對，對到就記成那檔的貼文（只記訊息 ID→團購，不存文字）
    if (!postLongEnough(text)) return;                       // 短句（聊天）不查資料庫
    const sn0 = await db.collection("gb_campaigns").where("status", "==", "open").get();
    const cand = sn0.docs.filter((d) => isOpen(d.data()) && (d.data().is_test === true) === (g.is_test === true) && (d.data().available_stores || []).includes(store));
    const keyOf = (d) => d.data().opt_group || d.data().series_id || d.id;
    const hit = matchPost(text, cand.map((d) => ({ key: keyOf(d), desc: d.data().description || "" })));
    if (hit) {
      const cid = cand.filter((d) => keyOf(d) === hit).sort((a, b) => (a.data().round || 1) - (b.data().round || 1))[0].id;
      await db.collection("gb_post_map").doc(msgId).set({ campaign_id: cid, store, posted_at: FieldValue.serverTimestamp(), via: "desc" });
      await linkPostMedia(db, src, cid, store, Number(ev.timestamp) || Date.now());
    } else if (postLooksLikeHq(text)) {
      // 還沒開團（先轉發、後開團）→ 暫存 1 天，開團時回頭比對（2026-12-01，onGbCampaignOpenMatch）
      await notePostDraft(db, src, msgId, store, g.is_test === true, text, Number(ev.timestamp) || Date.now());
    }
    return;
  }
  const userId = src.userId || "";
  let prof = {};
  if (userId) { try { prof = await lineApi(`/v2/bot/group/${src.groupId}/member/${userId}`); } catch (e) {} }
  const who = prof.displayName || "";
  const base = { group_id: src.groupId, store, line_user_id: userId || null, display_name: who, picture_url: prof.pictureUrl || null,
    text: text.slice(0, 200), parsed_qty: p.qty, message_id: msgId, received_at: FieldValue.serverTimestamp(), status: "pending",
    // 客人回覆的是哪一則訊息：店員確認一次後系統記下「那則貼文＝這檔」，之後回覆同一則自動記單（2026-10-11）
    quoted_message_id: ev.message.quotedMessageId || null };
  // 一則訊息可能有好幾個編號（A+1 B+2）：待確認一個編號一筆；回覆只能用一次，所以全部收集起來最後一起回
  const multi = p.items.length > 1;
  const pend = (reason, extra, i) => db.collection("gb_pending_plus").doc(multi ? `${msgId}o${i}` : msgId)
    .set(Object.assign({}, base, { reason, parsed_opt: (p.items[i || 0] || {}).opt || null }, extra || {}));
  const out = [];

  if (!userId) { await pend("拿不到客人的 LINE 身分"); return; }
  if (p.otherStore && NAME_CODE[p.otherStore] !== store) { await pend(`提到${p.otherStore}取貨`); return; }

  // 測試模式（2026-10-11）：測試群組只配「測試團」、正式群組不配測試團，兩邊互不干擾
  const isTestGroup = g.is_test === true;
  const fits = (c) => (c.is_test === true) === isTestGroup;
  const sn = await db.collection("gb_campaigns").where("status", "==", "open").get();
  let scope = sn.docs.filter((d) => isOpen(d.data()) && fits(d.data()) && (d.data().available_stores || []).includes(store));
  // 範圍縮到某一檔（多規格就是同一組的所有規格）；那檔已截單 → 回截單，不可改記到別檔
  let pinned = null;
  const pinTo = (qc) => {
    const q = qc.data(), qs = q.series_id || qc.id;
    pinned = scope.filter((d) => (q.opt_group ? d.data().opt_group === q.opt_group : (d.data().series_id || d.id) === qs));
  };
  // ①訊息帶商品短碼「#N6R8」（LINE 分享卡片的「＋1」按鈕送出的留言，2026-10-11）
  const hm = text.normalize("NFKC").match(/#([2-9A-HJ-NP-Z]{4})(?![A-Za-z0-9])/);
  if (hm) {
    const hc = await db.collection("gb_campaigns").where("short", "==", hm[1]).limit(1).get();
    if (!hc.empty && fits(hc.docs[0].data())) pinTo(hc.docs[0]);
  }
  // ②引用了團購貼文
  const qid = ev.message.quotedMessageId;
  let unknownQuote = false;
  if (!pinned && qid) {
    const m = await db.collection("gb_post_map").doc(qid).get();
    let qcid = m.exists ? m.data().campaign_id : null;
    if (!qcid) {
      // 引用別的客人已成立的 +1 → 跟那筆同一檔（2026-12-01）
      const qo = await db.collection("gb_orders").where("source_message_id", "==", qid).limit(1).get();
      if (!qo.empty) qcid = qo.docs[0].data().campaign_id;
    }
    if (qcid) {
      const qc = await db.collection("gb_campaigns").doc(qcid).get();
      if (qc.exists && fits(qc.data())) pinTo(qc);
    } else unknownQuote = true;
  }
  // 引用了認不出來的訊息（例：轉發的總部其他商品貼文）→ 不猜、不回覆、不進待確認清單（2026-12-01 使用者：要靜默）。
  // 2026-12-01 美德：客人引用「划算嚴選」轉發 +1，因為當時只開花芙家一檔，被記成花芙家蛋塔。
  // 背景留一筆 status:"quiet"（待確認頁只撈 pending，看不到）：那則若是「先轉發、後開團」的總部貼文，
  // 開團時 matchDraftsForCampaign → learnQuotedPost 會把它補成訂單；1 天後 purgeOldGb 刪掉。
  if (!pinned && unknownQuote) {
    for (let i = 0; i < p.items.length; i++) await pend("引用的訊息對不到團購", { parsed_qty: p.items[i].qty, status: "quiet", quiet_t: Date.now() }, i);
    return;
  }
  if (pinned) {
    if (!pinned.length) { await groupReply(ev.replyToken, "本團已截單，有再次開團再通知您 🙏"); return; }
    scope = pinned;
  }
  // 額滿自動開團的同一系列（第 1、2…團）只算一檔，取團次最小的；裝不下會自動往下一團
  const dedupe = (docs) => {
    const by = {};
    docs.forEach((d) => { const k = d.data().series_id || d.id; if (!by[k] || (d.data().round || 1) < (by[k].data().round || 1)) by[k] = d; });
    return Object.values(by);
  };
  const products = dedupe(scope);

  if (!products.length) {
    // 沒有開放中的團：不知道客人 +1 的是哪一檔 → 不回覆，只進待確認（2026-12-01 使用者）。
    // 舊做法「最近 2 天有團截單就回已截單」會誤回：先轉發總部貼文、還沒開團時客人就 +1，被回成已截單。
    // 確定是哪一檔已截單的（引用已知貼文／#短碼）上面 pinned 已經回過了。店員確認一次後 learnQuotedPost 會記住那則貼文。
    for (let i = 0; i < p.items.length; i++) await pend("目前沒有開放中的團購", { parsed_qty: p.items[i].qty }, i);
    return;
  }
  const groups = [...new Set(products.map((d) => d.data().opt_group || ("solo:" + d.id)))];
  // 合併成一檔的規格（bundles，2026-10-11）：一檔團購裡 A＝1 份、B＝3 份…，價格成比例
  const bundleOf = (d, code) => (d.data().bundles || []).find((b) => b.code === code);

  const okReply = {};
  for (let i = 0; i < p.items.length; i++) {
    const it = p.items[i];
    let target = null, add = it.qty;
    if (it.opt) {
      const hit = products.filter((d) => d.data().opt_code === it.opt || !!bundleOf(d, it.opt));
      if (hit.length === 1) target = hit[0];
      else if (!hit.length) {   // 不猜：客人標了編號，通常是在喊已截單的多規格團，記到別檔會出錯
        await pend(`找不到編號 ${it.opt}`, { parsed_qty: it.qty }, i);
        // 判斷不出來一律不回覆，只進待確認（2026-10-11 使用者：沒標／標錯編號也不提醒）
        continue;
      } else {
        await pend(`有 ${hit.length} 檔都有編號 ${it.opt}，無法判斷`, { parsed_qty: it.qty, candidates: hit.map((d) => d.id) }, i);
        continue;   // 不知道是哪個商品：不回覆，只進待確認
      }
    } else if (products.length === 1 && !(products[0].data().bundles || []).length) target = products[0];
    else if (groups.length === 1) {
      // 只有一檔、但分好幾個規格，客人沒標編號
      await pend("沒有標規格編號", { parsed_qty: it.qty, candidates: products.map((d) => d.id) }, i);
      continue;   // 不回覆，只進待確認
    } else {
      await pend(`同時有 ${groups.length} 檔開放中，無法判斷是哪一檔`, { parsed_qty: it.qty, candidates: products.map((d) => d.id) }, i);
      continue;   // 不知道是哪個商品：不回覆，只進待確認（2026-10-11 使用者）
    }
    const cid = target.id;
    const bd = it.opt ? bundleOf(target, it.opt) : null;
    if (bd) add = it.qty * (bd.mult || 1);   // B+1＝3 份
    try {
      const r = await placeOrderTx({ cid, store, userId, name: who, picture: prof.pictureUrl || null, add, source: "group_text", sourceMessageId: msgId });
      // 達標成團：每次 +N 都回覆成團倒數（2026-10-11 使用者要求；回覆免費）；保證成團照「成單回覆」開關
      // 同一檔一則訊息裡加了好幾次（C+2 A+1）只回最後結果
      if (r.rule === "threshold") okReply[cid] = `已登記 ${who}：${r.title} 共 ${r.qty} 份 👍\n` + countdownText(r.ordered, r.minQty, r.perBatch);
      else okReply[cid] = (`已登記 ${who}：${r.title} 共 ${r.qty} 份 👍\n🔥 目前已訂 ${r.ordered} 份（三店合計）` + (r.inStore ? `\n🏪 門市有現貨，即日起可到${STORES[r.store]}門市取貨付款` : ""));   // 保證成團也回（2026-10-11 使用者：增加 +1 慾望）
    } catch (e) {
      const kind = (e && e.details && e.details.kind) || "";
      if (kind === "closed") { out.push("本團已截單，有再次開團再通知您 🙏"); continue; }
      if (kind === "limit") { await pend(e.message, { campaign_id: cid, parsed_qty: add }, i); out.push(`${who} ${e.message}，超過的部分沒有登記喔`); continue; }
      await pend(e.message || "建單失敗", { campaign_id: cid, parsed_qty: add }, i);
    }
  }
  const all = Object.values(okReply).concat(out);
  if (all.length) await groupReply(ev.replyToken, [...new Set(all)].join("\n\n"));
}

// ---- 後台：核准／拒絕群組（加盟主／admin）----
async function requireOwner(request, what) {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const u = (await getFirestore().collection("users").doc(request.auth.uid).get()).data() || {};
  if (!["owner", "admin"].includes(u.permission) || u.disabled === true) throw new HttpsError("permission-denied", `只有加盟主／管理者可以${what || "設定機器人"}`);
  return u;
}
async function requireStaff(request) {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const u = (await getFirestore().collection("users").doc(request.auth.uid).get()).data() || {};
  if (!["employee", "manager", "owner", "admin"].includes(u.permission) || u.disabled === true) throw new HttpsError("permission-denied", "沒有權限");
  return u;
}
exports.gbBotGroupAction = onCall({ region: REGION, secrets: [GB_TOKEN] }, async (request) => {
  await requireOwner(request);
  const d = request.data || {}, gid = String(d.groupId || "");
  if (!/^C[0-9a-f]{32}$/.test(gid)) throw new HttpsError("invalid-argument", "群組 ID 不正確");
  const ref = getFirestore().collection("gb_bot_groups").doc(gid);
  if (!(await ref.get()).exists) throw new HttpsError("not-found", "找不到這個群組");
  const by = request.auth.uid, ts = FieldValue.serverTimestamp();
  if (d.action === "approve") {
    const store = String(d.store || "");
    if (!STORES[store]) throw new HttpsError("invalid-argument", "請選門市");
    await ref.update({ status: "approved", mode: "store_listen", store, is_test: d.test === true, approved_by: by, approved_at: ts });
  } else if (d.action === "disable") {
    await ref.update({ status: "approved", mode: "disabled", updated_by: by, updated_at: ts });
  } else if (d.action === "reject") {
    await lineApi(`/v2/bot/group/${gid}/leave`, "POST").catch((e) => console.warn("[gbBot leave]", e.message));
    await ref.update({ status: "rejected", mode: "disabled", rejected_by: by, rejected_at: ts });
  } else throw new HttpsError("invalid-argument", "動作不正確");
  return { ok: true };
});

// ---- 圖文選單（2026-10-11）：加盟主／admin 在〔設定〕按「更新 LINE 選單」→ 建立新選單、設為預設、刪掉舊的 ----
// 圖片在 functions/assets/gb-richmenu.png（2500×843，三格：我要下單／我的訂單／怎麼團購），換圖後重新部署再按一次。
const LINE_DATA_API = process.env.GB_LINE_DATA_API || "https://api-data.line.me";
exports.gbSetupRichMenu = onCall({ region: REGION, secrets: [GB_TOKEN] }, async (request) => {
  const u = await requireOwner(request);
  const db = getFirestore();
  const ls = await db.collection("gb_settings").doc("liff").get();
  const liffId = ls.exists ? ls.data().liff_id || "" : "";
  if (!liffId) throw new HttpsError("failed-precondition", "請先在〔設定〕填 LIFF ID");
  const shop = `https://liff.line.me/${liffId}`;
  const W = 2500, H = 843, c1 = 833, c2 = 834;
  const { richMenuId } = await lineApi("/v2/bot/richmenu", "POST", {
    size: { width: W, height: H }, selected: true, name: "團購選單", chatBarText: "團購選單",
    areas: [
      { bounds: { x: 0, y: 0, width: c1, height: H }, action: { type: "uri", label: "我要下單", uri: shop } },
      { bounds: { x: c1, y: 0, width: c2, height: H }, action: { type: "uri", label: "我的訂單", uri: shop + "?tab=mine" } },
      { bounds: { x: c1 + c2, y: 0, width: W - c1 - c2, height: H }, action: { type: "postback", label: "怎麼團購", data: "gb=howto", displayText: "怎麼團購？" } },
    ],
  });
  const img = require("fs").readFileSync(require("path").join(__dirname, "assets", "gb-richmenu.png"));
  const up = await fetch(`${LINE_DATA_API}/v2/bot/richmenu/${richMenuId}/content`, {
    method: "POST", headers: { Authorization: "Bearer " + GB_TOKEN.value(), "Content-Type": "image/png" }, body: img,
  });
  if (!up.ok) { await lineApi(`/v2/bot/richmenu/${richMenuId}`, "DELETE").catch(() => {}); throw new HttpsError("internal", `上傳選單圖片失敗（${up.status}）`); }
  await lineApi(`/v2/bot/user/all/richmenu/${richMenuId}`, "POST");
  // 刪掉以前建的（只刪這支函式建的，名字是「團購選單」）
  const list = await lineApi("/v2/bot/richmenu/list").catch(() => ({ richmenus: [] }));
  for (const m of list.richmenus || []) {
    if (m.richMenuId !== richMenuId && m.name === "團購選單") await lineApi(`/v2/bot/richmenu/${m.richMenuId}`, "DELETE").catch(() => {});
  }
  await db.collection("gb_settings").doc("bot").set({ rich_menu_id: richMenuId, rich_menu_at: FieldValue.serverTimestamp(), rich_menu_by: request.auth.uid }, { merge: true });
  return { ok: true, richMenuId, by: u.empName || "" };
});

// 待核准超過 24 小時自動退出（防止被陌生人拉進群組）
// ===== 個資保存期限（2026-10-11 使用者決定：結案滿 2 個月自動刪除）＋管理員手動刪除 =====
// 刪的是含個資的資料：訂單（暱稱、頭像、LINE ID、手機）、群組 +1 待確認、貼文對應表。
// 團購本身保留（品名、各店份數，不含個資），標 purged_at；客人手機與棄單次數（gb_customers）保留——
// 隱私權政策：手機保存到客人要求刪除為止。
// 「結束」起算：已結案＝ended_at（沒有就 updated_at）、流局＝settled_at、已到貨＝取貨期限（沒填就到貨日＋3 天）。
const PURGE_DAYS = 60;
const { Timestamp } = require("firebase-admin/firestore");
const msOf = (x) => (x && typeof x.toMillis === "function" ? x.toMillis() : null);
function campaignEndMs(c) {
  if (c.status === "done") return msOf(c.ended_at) || msOf(c.updated_at);
  if (c.status === "failed") return msOf(c.settled_at) || msOf(c.updated_at);
  if (c.status === "arrived") return msOf(c.pickup_deadline) || (msOf(c.arrival_date) ? msOf(c.arrival_date) + 3 * 86400000 : null) || msOf(c.updated_at);
  return null;
}
async function deleteDocs(db, docs) {
  for (let i = 0; i < docs.length; i += 400) {
    const b = db.batch();
    docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
    await b.commit();
  }
}
/** 刪除一檔團購的訂單與相關 +1 紀錄；whole=true 時連團購本身一起刪（手動刪除） */
async function purgeCampaign(db, cid, { dry, whole, by }) {
  const os = (await db.collection("gb_orders").where("campaign_id", "==", cid).get()).docs;
  const ps = (await db.collection("gb_pending_plus").where("campaign_id", "==", cid).get()).docs;
  const ms = (await db.collection("gb_post_map").where("campaign_id", "==", cid).get()).docs;
  if (!dry) {
    await deleteDocs(db, [...os, ...ps, ...ms]);
    const ref = db.collection("gb_campaigns").doc(cid);
    if (whole) await ref.delete();
    else await ref.update({ purged_at: FieldValue.serverTimestamp(), purged_orders: os.length, purged_by: by || "system" });
  }
  return { orders: os.length, pending: ps.length, postMap: ms.length };
}
async function purgeOldGb(db, { dry }) {
  const cutoff = Date.now() - PURGE_DAYS * 86400000;
  const rep = { cutoff: new Date(cutoff).toISOString(), campaigns: [], orders: 0, pending: 0, postMap: 0 };
  const cs = await db.collection("gb_campaigns").where("status", "in", ["done", "failed", "arrived"]).get();
  for (const d of cs.docs) {
    const c = d.data();
    if (c.purged_at) continue;
    const end = campaignEndMs(c);
    if (!end || end > cutoff) continue;
    const r = await purgeCampaign(db, d.id, { dry });
    rep.campaigns.push({ id: d.id, title: c.title, status: c.status, end: new Date(end).toISOString(), ...r });
    rep.orders += r.orders; rep.pending += r.pending; rep.postMap += r.postMap;
  }
  // 沒對到團購的 +1 待確認、貼文對應表：收到滿 2 個月一律刪
  const old = Timestamp.fromMillis(cutoff);
  const ps = (await db.collection("gb_pending_plus").where("received_at", "<", old).get()).docs;
  const ms = (await db.collection("gb_post_map").where("posted_at", "<", old).get()).docs;
  // gb_post_media（圖文轉發的暫存：訊息 ID＋userId 雜湊＋時間）只需要 3 分鐘，超過 1 天整份刪掉
  const md = (await db.collection("gb_post_media").get()).docs.filter((d) => !(Date.now() - (Number(d.data().t) || 0) < 86400000));
  // gb_post_draft（還沒開團的轉發文字暫存）：超過 1 天刪掉
  const dr = (await db.collection("gb_post_draft").get()).docs.filter((d) => !(Date.now() - (Number(d.data().t) || 0) < POST_DRAFT_MS));
  // 靜默暫存的 +1（引用認不出來的訊息，status:"quiet"）：只為了開團時回頭補單，超過 1 天刪掉
  const qs = (await db.collection("gb_pending_plus").where("status", "==", "quiet").get()).docs
    .filter((d) => !(Date.now() - (Number(d.data().quiet_t) || 0) < POST_DRAFT_MS) && !ps.some((x) => x.id === d.id));
  ps.push(...qs);
  rep.pending += ps.length; rep.postMap += ms.length; rep.postMedia = md.length; rep.postDraft = dr.length;
  if (!dry) await deleteDocs(db, [...ps, ...ms, ...md, ...dr]);
  return rep;
}
// 每天 04:30 由 index.js 的 scheduledDailyCleanup 呼叫（2026-10-15 併排程省費用）。
// 不可列舉：index.js 用 Object.assign 把這裡的 exports 全部掛上去，部署工具也會掃 exports。
Object.defineProperty(module.exports, "purgeOldGb", { value: purgeOldGb, enumerable: false });
// 手動刪除整檔團購（加盟主／admin）：連訂單一起刪，不能復原
exports.gbDeleteCampaign = onCall({ region: REGION }, async (request) => {
  await requireOwner(request, "刪除團購");
  const cid = String((request.data || {}).campaignId || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(cid)) throw new HttpsError("invalid-argument", "團購不存在");
  const db = getFirestore(), ref = db.collection("gb_campaigns").doc(cid);
  const sn = await ref.get();
  if (!sn.exists) throw new HttpsError("not-found", "團購不存在");
  if (sn.data().status === "open") throw new HttpsError("failed-precondition", "開放中的團購不能刪，請先改成截單");
  const r = await purgeCampaign(db, cid, { dry: false, whole: true, by: request.auth.uid });
  console.log("[gbDeleteCampaign]", cid, request.auth.uid, JSON.stringify(r));
  return { ok: true, ...r };
});
if (process.env.GB_TEST_HOOKS === "1") module.exports.__purge = { purgeOldGb, campaignEndMs, matchDraftsForCampaign, notePostDraft, notePostMedia, handleEvent };   // 只給本機預覽／測試用

R.scheduledGbBotAutoLeave = ( // 2026-12-04 排程合併：由 schedules.js 依時間呼叫（原設定 { schedule: "every 60 minutes", timeZone: "Asia/Taipei", region: REGION, secrets: [GB_TOKEN] }）
  async () => {
  const db = getFirestore();
  const sn = await db.collection("gb_bot_groups").where("status", "==", "pending").get();
  for (const d of sn.docs) {
    const j = d.data().joined_at;
    if (!j || Date.now() - j.toMillis() < 24 * 3600000) continue;
    await lineApi(`/v2/bot/group/${d.id}/leave`, "POST").catch((e) => console.warn("[gbBot autoleave]", e.message));
    await d.ref.update({ status: "auto_left", left_at: FieldValue.serverTimestamp() });
  }
});

// ---- 後台：待確認區（員工限本店，加盟主不限）----
// 成立：選團購與數量 → 用同一套下單邏輯（source=group_text），同一位客人跟他之後的 LIFF 訂單合併成同一筆
exports.gbResolvePending = onCall({ region: REGION }, async (request) => {
  const u = await requireStaff(request);
  const d = request.data || {}, id = String(d.pendingId || "");
  if (!/^[0-9A-Za-z]{1,40}$/.test(id)) throw new HttpsError("invalid-argument", "資料不正確");
  const db = getFirestore(), ref = db.collection("gb_pending_plus").doc(id);
  const sn = await ref.get();
  if (!sn.exists) throw new HttpsError("not-found", "找不到這筆");
  const pnd = sn.data();
  const owner = ["owner", "admin"].includes(u.permission);
  if (!owner && NAME_CODE[u.store] !== pnd.store) throw new HttpsError("permission-denied", "只能處理本店的待確認");
  if (pnd.status !== "pending") throw new HttpsError("failed-precondition", "這筆已經處理過了");
  if (d.action === "ignore") { await ref.update({ status: "ignored", resolved_by: request.auth.uid, resolved_at: FieldValue.serverTimestamp() }); return { ok: true }; }
  const cid = String(d.campaignId || ""), qty = cleanQty(d.qty);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cid) || qty < 1) throw new HttpsError("invalid-argument", "請選團購與數量");
  if (!pnd.line_user_id) throw new HttpsError("failed-precondition", "這筆沒有客人的 LINE 身分，請改用手動補單");
  const r = await placeOrderTx({ cid, store: pnd.store, userId: pnd.line_user_id, name: pnd.display_name, picture: pnd.picture_url, add: qty, source: "group_text", sourceMessageId: pnd.message_id });
  await ref.update({ status: "resolved", resolved_by: request.auth.uid, resolved_at: FieldValue.serverTimestamp(), campaign_id: cid, resolved_qty: qty });
  const learned = await learnQuotedPost(db, pnd, cid, request.auth.uid);
  return { ok: true, qty: r.qty, learned };
});

// 店員確認一筆「回覆舊貼文 +1」→ 記下那則貼文＝這檔團購，並把回覆同一則、還在待確認的 +1 一起補記（2026-10-11）。
// 用在：開團文案貼在群組核准之前（機器人當時沒記），或其他原因沒記到的貼文；不用重貼文案。
// 只自動補「確定得出來」的：單一規格沒標編號、或多規格有標編號；其他留給店員。
async function learnQuotedPost(db, pnd, cid, by) {
  const qid = pnd.quoted_message_id;
  if (!qid) return { mapped: false, resolved: 0 };
  const mref = db.collection("gb_post_map").doc(qid);
  if (!(await mref.get()).exists) await mref.set({ campaign_id: cid, store: pnd.store, posted_at: FieldValue.serverTimestamp(), learned_by: by });
  const cs = await db.collection("gb_campaigns").doc(cid).get();
  if (!cs.exists) return { mapped: true, resolved: 0 };
  const c = cs.data();
  const sib = c.opt_group ? (await db.collection("gb_campaigns").where("opt_group", "==", c.opt_group).get()).docs.filter((d) => isOpen(d.data())) : [];
  const others = (await db.collection("gb_pending_plus").where("quoted_message_id", "==", qid).get()).docs
    .filter((d) => (d.data().status === "pending" || d.data().status === "quiet") && d.data().store === pnd.store && d.data().line_user_id);
  let n = 0;
  for (const d of others) {
    const x = d.data(), opt = x.parsed_opt || null, q = Number(x.parsed_qty) || 0;
    let tid = null, add = q;
    if ((c.bundles || []).length) { const b = opt && c.bundles.find((y) => y.code === opt); if (b) { tid = cid; add = q * (b.mult || 1); } }
    else if (c.opt_group) { const hit = opt && sib.filter((s) => s.data().opt_code === opt).sort((a, b) => (a.data().round || 1) - (b.data().round || 1))[0]; if (hit) tid = hit.id; }
    else if (!opt) tid = cid;
    if (!tid || add < 1) continue;
    try {
      await placeOrderTx({ cid: tid, store: x.store, userId: x.line_user_id, name: x.display_name, picture: x.picture_url, add, source: "group_text", sourceMessageId: x.message_id });
      await d.ref.update({ status: "resolved", resolved_by: by, resolved_at: FieldValue.serverTimestamp(), campaign_id: tid, resolved_qty: add, auto_learned: true });
      n++;
    } catch (e) { console.warn("[learnQuotedPost]", d.id, e.message); }
  }
  return { mapped: true, resolved: n };
}

// ---- 店員補單遇到額滿：建立／取得下一團（後台 groupbuy-page.js 補單時呼叫）----
exports.gbNextRound = onCall({ region: REGION }, async (request) => {
  const u = await requireStaff(request);
  const cid = String((request.data || {}).campaignId || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(cid)) throw new HttpsError("invalid-argument", "團購不存在");
  const add = cleanQty((request.data || {}).qty || 1) || 1;
  const db = getFirestore();
  const res = await db.runTransaction(async (t) => {
    const first = await t.get(db.collection("gb_campaigns").doc(cid));
    if (!first.exists) throw new HttpsError("not-found", "團購不存在");
    const c0 = first.data();
    const owner = ["owner", "admin"].includes(u.permission);
    if (!owner && !(c0.available_stores || []).includes(NAME_CODE[u.store])) throw new HttpsError("permission-denied", "這檔團購沒有開放給本店");
    if (c0.auto_next !== true) throw new HttpsError("failed-precondition", "這檔沒有設定額滿自動開下一團");
    const r = await pickRound(t, db, cid, add);
    if (r.create) t.set(r.ref, r.create);
    return { campaignId: r.id, title: r.c.title || "" };
  });
  return { ok: true, ...res };
});
