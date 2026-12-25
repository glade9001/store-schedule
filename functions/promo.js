// 聖誕歡樂抽（美德門市限定，2026-11-29 起）
// ─────────────────────────────────────────────────────────────
// 客人：櫃台每滿 $200 拿 1 張一次性 QR 卡（摸彩券卡），回家用 LINE 掃 → LIFF（promo.html）→ promoScanCard 登錄 1 張摸彩券。
// 立即獎是櫃台實體抽獎箱，不經過系統。12/25 開獎：鎖定名單 → 公告雜湊值 → 用當天公開號碼當種子抽（promo-draw.js）。
// 領獎：客人到店報 LINE 名稱，店員對紙本名冊打勾（系統不做核銷／標記已領）。
//
// 資料（全部 promo_ 開頭；前端一律不可寫，客人沒有 Firebase 登入，全部走這支的函式）：
//   promo_settings/current      { campaignId, liffId }（LIFF 頁沒帶活動時用這個）
//   promo_campaigns/{cid}       name, storeId, storeName, startAt, endAt, claimDeadline, drawDateText, status(draft/active/locked/drawn),
//                               ticketCounter, prizePlan[{rank,name,count}], perUserWinLimit, groupInviteUrl
//   promo_batches/{cid_Bxx}     campaignId, seq, count, status(draft/active/void), createdAt/activatedAt/voidedAt, createdBy
//   promo_cards/{code}          campaignId, batchId, shortCode, status(unused/used/void→以批次為準), usedBy, usedAt
//   promo_tickets/{cid_0001}    campaignId, userId, cardCode, shortCode, ticketNo, createdAt, valid, invalidReason
//   promo_users/{cid_uid}       campaignId, userId, displayName, firstSeenAt, lastSeenAt, ticketCount, daily{日期:張數}, blacklisted
//   promo_plan_logs/{auto}      campaignId, before, after, changedBy, changedAt
//   promo_draws/{cid}           lockedAt, lockedBy, totalTickets, participants, listText, listHash, pmap{P001:{u,name}},
//                               seedText, drawnAt, drawnBy, undrawn
//   promo_wins/{cid_000}        campaignId, i, rank, prizeName, ticketNo, participant, userId, displayName, masked
//   promo_daily/{cid_日期}       （店長在後台直接寫，見 firestore.rules）
//   promo_grp/{groupId}         群組「查中獎」上次回完整名單的時間（防洗版）
// ⚠️ 每筆都帶 storeName：店長查詢要加 where("storeName","==",本店)，規則才證明得了（見 firestore.rules promo 區）
// ⚠️ 這支只能 export 雲端函式：index.js 用 Object.assign 合併，同名會互蓋（嗑肉缺卡提醒的教訓），一律 promo 開頭。
const crypto = require("crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { listText, listHash, runDraw, maskName, normalizeSeed, pad } = require("./promo-draw");

const REGION = "asia-east1";
const STORE_NAME = { meide: "美德", lianxin: "聯鑫", jinhua: "錦花" };
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // 32 字（去掉 I O 0 1），16 碼＝80 位元，猜不到
const CODE_LEN = 16;
const MIN_PRIZES = 30;
const MAX_BATCH = 192;   // 4 張 A4（48 格一張）

const db = () => getFirestore();
const campRef = (cid) => db().collection("promo_campaigns").doc(cid);
const userRef = (cid, uid) => db().collection("promo_users").doc(cid + "_" + uid);
// 中獎電話通知（2026-12-06 使用者：客人自願留手機，只給中獎者用）。前端讀不到（規則 catch-all 排除 promo_.*、也沒列在可讀清單），只透過函式存取。
const phoneRef = (cid, uid) => db().collection("promo_phones").doc(cid + "_" + uid);
const PHONE_RE = /^09\d{8}$/;
function maskPhone(p) { return p ? p.slice(0, 4) + "-***-" + p.slice(7) : ""; }
async function myPhoneMasked(cid, uid) { const s = await phoneRef(cid, uid).get().catch(() => null); return s && s.exists ? maskPhone(s.data().phone) : ""; }

function taipeiDate(ms) { return new Date((ms || Date.now()) + 8 * 3600000).toISOString().slice(0, 10); }
function ms(t) { return t && t.toMillis ? t.toMillis() : (typeof t === "number" ? t : 0); }

// ===== 身分 =====
// 客人：LINE ID Token 向 LINE 驗證（沿用團購的 LINE Login channel，Channel ID 存 gb_settings/liff.channel_id）
async function promoVerifyLine(idToken) {
  if (typeof idToken !== "string" || idToken.length < 10 || idToken.length > 4096) throw new HttpsError("unauthenticated", "請用 LINE 開啟這個頁面");
  if (process.env.FUNCTIONS_EMULATOR === "true" && idToken.startsWith("TEST:")) {
    const [, sub, name] = idToken.split(":");
    return { sub, name: name || "測試客人" };
  }
  const cfg = await db().collection("gb_settings").doc("liff").get();
  const channelId = cfg.exists ? String(cfg.data().channel_id || "") : "";
  if (!channelId) throw new HttpsError("failed-precondition", "活動尚未設定完成，請稍後再試");
  const res = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }).toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.sub) throw new HttpsError("unauthenticated", "LINE 登入已過期，請關閉頁面重新開啟");
  return { sub: j.sub, name: String(j.name || "").slice(0, 60) };
}

// 員工：Firebase 登入＋users/{uid}.permission。level "admin"＝加盟主／admin；"manager"＝再加上活動門市的店長
async function promoStaff(request, level, camp) {
  if (!request.auth) throw new HttpsError("unauthenticated", "請先登入");
  const u = (await db().collection("users").doc(request.auth.uid).get()).data() || {};
  const perm = u.permission || "";
  if (["owner", "admin"].includes(perm)) return { uid: request.auth.uid, name: u.empName || "", perm };
  if (level === "manager" && perm === "manager" && camp && u.store === STORE_NAME[camp.storeId]) return { uid: request.auth.uid, name: u.empName || "", perm };
  throw new HttpsError("permission-denied", level === "manager" ? "權限不足，需活動門市店長以上" : "權限不足，需加盟主或管理者");
}

async function loadCamp(cid) {
  if (typeof cid !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(cid)) throw new HttpsError("invalid-argument", "活動代號不正確");
  const s = await campRef(cid).get();
  if (!s.exists) throw new HttpsError("not-found", "找不到這個活動");
  return { id: cid, ...s.data() };
}

async function currentCampaignId() {
  const s = await db().collection("promo_settings").doc("current").get();
  return s.exists ? String(s.data().campaignId || "") : "";
}

function cleanCode(c) { return String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }

// ===== 客人：掃卡登錄 =====
// 回傳 { result, ticketNo?, myCount?, ... }；result：ok / mine / used / unusable / ended / notyet / blacklisted
exports.promoScanCard = onCall({ region: REGION }, async (request) => {
  const r = await promoScanCardInner(request);
  if (r && r.result === "ok" && r.campaignId && r._uid) r.phoneMasked = await myPhoneMasked(r.campaignId, r._uid);
  if (r) delete r._uid;
  return r;
});
async function promoScanCardInner(request) {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const code = cleanCode(d.code);
  if (code.length !== CODE_LEN || [...code].some((ch) => !CODE_CHARS.includes(ch))) return { result: "unusable" };
  const cardRef = db().collection("promo_cards").doc(code);
  return db().runTransaction(async (t) => {
    const card = await t.get(cardRef);
    if (!card.exists) return { result: "unusable" };
    const c = card.data();
    const cRef = campRef(c.campaignId);
    const bRef = db().collection("promo_batches").doc(c.batchId);
    const uRef = userRef(c.campaignId, who.sub);
    const [cs, bs, us] = await Promise.all([t.get(cRef), t.get(bRef), t.get(uRef)]);
    const camp = cs.data() || {};
    const base = { campaignId: c.campaignId, groupInviteUrl: camp.groupInviteUrl || "", drawDateText: camp.drawDateText || "",
      prizes: (camp.prizePlan || []).map((p) => ({ name: p.name, count: p.count })) };
    const now = Date.now();
    if (c.status === "used") {
      if (c.usedBy === who.sub) return { ...base, result: "mine", shortCode: c.shortCode, myCount: (us.data() || {}).ticketCount || 0 };
      return { ...base, result: "used" };
    }
    if (!bs.exists || bs.data().status !== "active" || c.status !== "unused") return { ...base, result: "unusable" };
    if (camp.status !== "active") return { ...base, result: camp.status === "draft" ? "notyet" : "ended" };
    if (now < ms(camp.startAt)) return { ...base, result: "notyet" };
    if (now > ms(camp.endAt)) return { ...base, result: "ended" };
    const u = us.exists ? us.data() : null;
    if (u && u.blacklisted) return { ...base, result: "blacklisted" };
    const ticketNo = (camp.ticketCounter || 0) + 1;
    const day = taipeiDate(now);
    const myCount = ((u && u.ticketCount) || 0) + 1;
    const daily = { ...((u && u.daily) || {}) };
    daily[day] = (daily[day] || 0) + 1;
    t.update(cRef, { ticketCounter: ticketNo });
    t.update(cardRef, { status: "used", usedBy: who.sub, usedAt: FieldValue.serverTimestamp() });
    t.set(db().collection("promo_tickets").doc(c.campaignId + "_" + pad(ticketNo, 4)), {
      campaignId: c.campaignId, storeName: camp.storeName || "", userId: who.sub, cardCode: code, shortCode: c.shortCode || "", batchId: c.batchId,
      ticketNo, createdAt: FieldValue.serverTimestamp(), valid: true, invalidReason: "",
    });
    t.set(uRef, {
      campaignId: c.campaignId, storeName: camp.storeName || "", userId: who.sub, displayName: who.name, ticketCount: myCount, daily,
      lastSeenAt: FieldValue.serverTimestamp(), blacklisted: false,
      ...(u ? {} : { firstSeenAt: FieldValue.serverTimestamp() }),
    }, { merge: true });
    return { ...base, result: "ok", ticketNo, myCount, _uid: who.sub };
  });
}

// ===== 客人：我的摸彩券／我的摸彩獎 =====
exports.promoMyStatus = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const cid = typeof d.campaignId === "string" && d.campaignId ? d.campaignId : await currentCampaignId();
  if (!cid) return { campaign: null };
  const camp = await loadCamp(cid);
  const ts = await db().collection("promo_tickets").where("campaignId", "==", cid).where("userId", "==", who.sub).get();
  const tickets = ts.docs.map((x) => x.data()).sort((a, b) => a.ticketNo - b.ticketNo)
    .map((x) => ({ ticketNo: x.ticketNo, shortCode: x.shortCode || "", valid: x.valid !== false }));
  let wins = null, totalTickets = null, sealCode = "", seedText = "";
  if (camp.status === "drawn") {
    const ws = await db().collection("promo_wins").where("campaignId", "==", cid).where("userId", "==", who.sub).get();
    wins = ws.docs.map((x) => x.data()).sort((a, b) => a.i - b.i).map((x) => ({ rank: x.rank, prizeName: x.prizeName, ticketNo: x.ticketNo }));
  }
  if (["locked", "drawn"].includes(camp.status)) {
    const dr = await db().collection("promo_draws").doc(cid).get();
    totalTickets = dr.exists ? dr.data().totalTickets : null;
    // 12/24 使用者：不在群組公告，改在活動網頁顯示「封存編號」（＝名單雜湊值前 8 碼，客人看不懂雜湊值這個詞）
    sealCode = dr.exists ? String(dr.data().listHash || "").slice(0, 8) : "";
    seedText = dr.exists && camp.status === "drawn" ? String(dr.data().seedText || "") : "";
  } else totalTickets = camp.ticketCounter || 0;
  const u = (await userRef(cid, who.sub).get()).data() || {};
  return {
    campaign: {
      id: cid, name: camp.name || "", status: camp.status, endAt: ms(camp.endAt), claimDeadline: ms(camp.claimDeadline),
      drawDateText: camp.drawDateText || "", groupInviteUrl: camp.groupInviteUrl || "", storeName: STORE_NAME[camp.storeId] || "",
      purged: !!camp.personalPurgedAt,
      // 摸彩獎公開名稱與數量（2026-12-05 使用者：活動首頁、活動辦法直接列出）
      prizes: (camp.prizePlan || []).map((p) => ({ name: p.name, count: p.count })),
    },
    blacklisted: !!u.blacklisted, tickets, wins, totalTickets, sealCode, seedText, phoneMasked: await myPhoneMasked(cid, who.sub),
  };
});

// ===== 管理：活動設定 =====
function cleanPlan(plan) {
  if (!Array.isArray(plan) || !plan.length || plan.length > 60) throw new HttpsError("invalid-argument", "摸彩獎計畫不正確");
  return plan.map((p, k) => {
    const name = String((p && p.name) || "").trim().slice(0, 40);
    const count = Number(p && p.count);
    if (!name || !Number.isInteger(count) || count < 1 || count > 500) throw new HttpsError("invalid-argument", `第 ${k + 1} 項獎品名稱或數量不正確`);
    return { rank: k + 1, name, count };
  });
}
function planTotal(plan) { return (plan || []).reduce((s, p) => s + p.count, 0); }

exports.promoSaveCampaign = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const cid = String(d.campaignId || "");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(cid)) throw new HttpsError("invalid-argument", "活動代號只能用英文、數字、-、_");
  const snap = await campRef(cid).get();
  const old = snap.exists ? snap.data() : null;
  const who = await promoStaff(request, "admin", old);
  if (old && ["locked", "drawn"].includes(old.status)) throw new HttpsError("failed-precondition", "名單已鎖定，不能再修改活動設定");
  const toTs = (v, label) => { const t = Date.parse(v); if (!Number.isFinite(t)) throw new HttpsError("invalid-argument", label + "格式不正確"); return Timestamp.fromMillis(t); };
  const storeId = String(d.storeId || (old && old.storeId) || "meide");
  if (!STORE_NAME[storeId]) throw new HttpsError("invalid-argument", "門市不正確");
  const plan = cleanPlan(d.prizePlan);
  if (planTotal(plan) < MIN_PRIZES) throw new HttpsError("invalid-argument", `摸彩獎總數至少 ${MIN_PRIZES} 份（目前 ${planTotal(plan)} 份）`);
  // 2026-11-29 使用者：鎖定名單前獎項可以自由增減、改名（對外只說「30 份以上」，不公布獎項名稱）
  const status = d.status === "active" ? "active" : (old ? old.status : "draft");
  if (old && old.status === "active" && status !== "active") throw new HttpsError("failed-precondition", "活動已開始，不能改回草稿");
  const url = String(d.groupInviteUrl || "").trim();
  if (url && !/^https:\/\/line\.me\//.test(url)) throw new HttpsError("invalid-argument", "群組邀請連結要是 https://line.me/ 開頭");
  const doc = {
    name: String(d.name || "").trim().slice(0, 40) || "聖誕歡樂抽", storeId, storeName: STORE_NAME[storeId],
    startAt: toTs(d.startAt, "活動開始時間"), endAt: toTs(d.endAt, "活動截止時間"), claimDeadline: toTs(d.claimDeadline, "領獎期限"),
    drawDateText: String(d.drawDateText || "").trim().slice(0, 30) || "12/25",
    prizePlan: plan, perUserWinLimit: 1, groupInviteUrl: url, status,
    updatedAt: FieldValue.serverTimestamp(), updatedBy: who.uid,
  };
  if (doc.endAt.toMillis() <= doc.startAt.toMillis()) throw new HttpsError("invalid-argument", "截止時間要晚於開始時間");
  if (!old) { doc.ticketCounter = 0; doc.createdAt = FieldValue.serverTimestamp(); }
  const cur = {};
  if (d.makeCurrent || !(await currentCampaignId())) cur.campaignId = cid;
  if (typeof d.liffId === "string") {
    const lid = d.liffId.trim();
    if (lid && !/^\d{10}-[A-Za-z0-9]{8}$/.test(lid)) throw new HttpsError("invalid-argument", "LIFF ID 格式不正確（例：2001234567-AbCdEfGh）");
    cur.liffId = lid;
  }
  await campRef(cid).set(doc, { merge: true });
  if (!old || JSON.stringify(old.prizePlan || []) !== JSON.stringify(plan)) {
    await db().collection("promo_plan_logs").add({ campaignId: cid, storeName: doc.storeName, before: (old && old.prizePlan) || [], after: plan, changedBy: who.uid, changedByName: who.name, changedAt: FieldValue.serverTimestamp() });
  }
  if (Object.keys(cur).length) await db().collection("promo_settings").doc("current").set(cur, { merge: true });
  return { ok: true };
});

// ===== 管理：卡片批次 =====
function randomCode() {
  const b = crypto.randomBytes(CODE_LEN);
  let s = "";
  for (let k = 0; k < CODE_LEN; k++) s += CODE_CHARS[b[k] & 31];   // 32 個字剛好 5 位元，沒有取餘偏差
  return s;
}

exports.promoCreateBatch = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  await promoStaff(request, "admin", camp);
  if (["locked", "drawn"].includes(camp.status)) throw new HttpsError("failed-precondition", "名單已鎖定，不能再產生卡片");
  const count = Number(d.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH) throw new HttpsError("invalid-argument", `一批 1～${MAX_BATCH} 張`);
  const bs = await db().collection("promo_batches").where("campaignId", "==", camp.id).get();
  const seq = bs.docs.reduce((m, x) => Math.max(m, x.data().seq || 0), 0) + 1;
  if (seq > 99) throw new HttpsError("failed-precondition", "批次已滿 99 批");
  const batchId = camp.id + "_B" + pad(seq, 2);
  const w = db().batch();
  const codes = new Set();
  while (codes.size < count) codes.add(randomCode());
  let k = 0;
  for (const code of codes) {
    k++;
    w.create(db().collection("promo_cards").doc(code), {
      campaignId: camp.id, storeName: camp.storeName, batchId, shortCode: "B" + pad(seq, 2) + "-" + pad(k, 3), status: "unused", usedBy: "", usedAt: null,
    });
  }
  w.create(db().collection("promo_batches").doc(batchId), {
    campaignId: camp.id, storeName: camp.storeName, seq, count, status: "draft", createdAt: FieldValue.serverTimestamp(), createdBy: request.auth.uid,
  });
  await w.commit();   // create：萬一代碼撞到既有的卡，整批失敗，重按一次即可（機率約 10⁻²¹）
  return { ok: true, batchId, seq };
});

exports.promoSetBatchStatus = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const ref = db().collection("promo_batches").doc(String(d.batchId || "_"));
  const s = await ref.get();
  if (!s.exists) throw new HttpsError("not-found", "找不到這一批");
  const b = s.data();
  const camp = await loadCamp(b.campaignId);
  await promoStaff(request, "admin", camp);
  if (d.action === "activate") {
    if (b.status !== "draft") throw new HttpsError("failed-precondition", b.status === "void" ? "已作廢的批次不能再啟用" : "這一批已經啟用了");
    await ref.update({ status: "active", activatedAt: FieldValue.serverTimestamp() });
  } else if (d.action === "void") {
    if (b.status === "void") return { ok: true };
    // 只作廢批次：還沒用過的卡掃了會顯示「無法使用」，已經登錄的摸彩券不受影響
    await ref.update({ status: "void", voidedAt: FieldValue.serverTimestamp(), voidReason: String(d.reason || "").slice(0, 100) });
  } else throw new HttpsError("invalid-argument", "動作不正確");
  return { ok: true };
});

// ===== 管理：黑名單、摸彩券無效 =====
async function assertNotLocked(camp) {
  if (["locked", "drawn"].includes(camp.status)) throw new HttpsError("failed-precondition", "名單已鎖定，不能再修改");
}

exports.promoSetBlacklist = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  await promoStaff(request, "admin", camp);
  await assertNotLocked(camp);
  const uid = String(d.userId || "");
  const uRef = userRef(camp.id, uid);
  if (!uid || !(await uRef.get()).exists) throw new HttpsError("not-found", "找不到這個參加者");
  const on = !!d.on;
  const ts = await db().collection("promo_tickets").where("campaignId", "==", camp.id).where("userId", "==", uid).get();
  const w = db().batch();
  w.update(uRef, { blacklisted: on, blacklistedAt: on ? FieldValue.serverTimestamp() : null });
  let n = 0;
  ts.docs.forEach((x) => {
    const t = x.data();
    if (on && t.valid !== false) { w.update(x.ref, { valid: false, invalidReason: "blacklist" }); n++; }
    if (!on && t.valid === false && t.invalidReason === "blacklist") { w.update(x.ref, { valid: true, invalidReason: "" }); n++; }
  });
  await w.commit();
  return { ok: true, changed: n };
});

exports.promoSetTicketValid = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  const who = await promoStaff(request, "admin", camp);
  await assertNotLocked(camp);
  const nos = Array.isArray(d.ticketNos) ? d.ticketNos.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : [];
  if (!nos.length) throw new HttpsError("invalid-argument", "請輸入券號");
  const valid = !!d.valid;
  const reason = valid ? "" : String(d.reason || "").trim().slice(0, 100);
  if (!valid && !reason) throw new HttpsError("invalid-argument", "標記無效要寫原因");
  const w = db().batch();
  let n = 0;
  for (const no of nos) {
    const ref = db().collection("promo_tickets").doc(camp.id + "_" + pad(no, 4));
    const s = await ref.get();
    if (!s.exists) continue;
    if (s.data().invalidReason === "blacklist" && valid) continue;   // 黑名單的券要從黑名單移除才會恢復
    w.update(ref, { valid, invalidReason: reason, invalidBy: who.uid, invalidAt: FieldValue.serverTimestamp() });
    n++;
  }
  await w.commit();
  return { ok: true, changed: n };
});

// ===== 管理：鎖定名單 =====
exports.promoLockDraw = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  const who = await promoStaff(request, "admin", camp);
  if (camp.status !== "active") throw new HttpsError("failed-precondition", camp.status === "draft" ? "活動還沒開始" : "名單已經鎖定過了");
  if (Date.now() <= ms(camp.endAt)) throw new HttpsError("failed-precondition", "活動截止後才能鎖定名單");
  const [ts, usersSnap] = await Promise.all([
    db().collection("promo_tickets").where("campaignId", "==", camp.id).get(),
    db().collection("promo_users").where("campaignId", "==", camp.id).get(),
  ]);
  const users = {};
  usersSnap.docs.forEach((x) => { users[x.data().userId] = x.data(); });
  const valid = ts.docs.map((x) => x.data()).filter((t) => t.valid !== false && !(users[t.userId] || {}).blacklisted).sort((a, b) => a.ticketNo - b.ticketNo);
  // 參加者代號依「第一張券的券號」順序編：P001、P002…（公開名單只有代號，不含任何個資）
  const pOf = {}, pmap = {};
  valid.forEach((t) => {
    if (!pOf[t.userId]) {
      const p = "P" + pad(Object.keys(pOf).length + 1, 3);
      pOf[t.userId] = p;
      pmap[p] = { u: t.userId, name: (users[t.userId] || {}).displayName || "" };   // 名稱在鎖定當下存下來，之後客人改暱稱不影響公告
    }
  });
  const entries = valid.map((t) => ({ n: t.ticketNo, p: pOf[t.userId] }));
  const text = listText(entries);
  if (Buffer.byteLength(text) + JSON.stringify(pmap).length > 900000) throw new HttpsError("resource-exhausted", "摸彩券太多，名單超過單筆資料上限，請聯絡開發者");
  const drawRef = db().collection("promo_draws").doc(camp.id);
  await db().runTransaction(async (t) => {
    const c = await t.get(campRef(camp.id));
    if (c.data().status !== "active") throw new HttpsError("failed-precondition", "名單已經鎖定過了");
    t.set(drawRef, {
      campaignId: camp.id, storeName: camp.storeName, lockedAt: FieldValue.serverTimestamp(), lockedBy: who.uid, totalTickets: entries.length,
      participants: Object.keys(pmap).length, listText: text, listHash: listHash(entries), pmap,
      prizePlan: camp.prizePlan, perUserWinLimit: camp.perUserWinLimit || 1,
    });
    t.update(campRef(camp.id), { status: "locked", lockedAt: FieldValue.serverTimestamp() });
  });
  return { ok: true, totalTickets: entries.length, participants: Object.keys(pmap).length, listHash: listHash(entries) };
});

// ===== 管理：開獎（鎖定後只能一次）=====
function parseList(text) {
  return String(text || "").split("\n").filter(Boolean).map((line) => { const [n, p] = line.split("|"); return { n: Number(n), p }; });
}

exports.promoRunDraw = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  const who = await promoStaff(request, "admin", camp);
  const seedText = normalizeSeed(d.seedText);
  if (seedText.length < 6) throw new HttpsError("invalid-argument", "請輸入完整的公開號碼（期別＋號碼）");
  const drawRef = db().collection("promo_draws").doc(camp.id);
  return db().runTransaction(async (t) => {
    const [cs, ds] = await Promise.all([t.get(campRef(camp.id)), t.get(drawRef)]);
    if (cs.data().status !== "locked" || !ds.exists) throw new HttpsError("failed-precondition", cs.data().status === "drawn" ? "已經開過獎了，不能重抽" : "請先鎖定名單");
    const dr = ds.data();
    const entries = parseList(dr.listText);
    if (listHash(entries) !== dr.listHash) throw new HttpsError("data-loss", "名單雜湊值對不上，請聯絡開發者");
    const out = runDraw(entries, dr.prizePlan, seedText, dr.perUserWinLimit || 1);
    out.winners.forEach((w) => {
      const pm = dr.pmap[w.p] || {};
      t.set(db().collection("promo_wins").doc(camp.id + "_" + pad(w.i, 3)), {
        campaignId: camp.id, storeName: camp.storeName, i: w.i, rank: w.rank, prizeName: w.name, ticketNo: w.n, participant: w.p,
        userId: pm.u || "", displayName: pm.name || "", masked: maskName(pm.name), phase: w.phase,
      });
    });
    t.update(drawRef, { seedText, drawnAt: FieldValue.serverTimestamp(), drawnBy: who.uid, winnerCount: out.winners.length, undrawn: out.undrawn });
    t.update(campRef(camp.id), { status: "drawn", drawnAt: FieldValue.serverTimestamp() });
    return { ok: true, winnerCount: out.winners.length, undrawn: out.undrawn };
  });
});

// ===== 立即獎（2026-11-29 使用者：櫃台放一張固定 QR，客人用 LINE 掃、登入後當場抽）=====
// 規則（使用者同意）：
//   1. 籤池制，跟實體抽獎箱一樣：每個等級幾份，抽一次少一份；機率＝該等級剩餘÷全部剩餘；抽完顯示「已送完」
//   2. 抽中後 claimMinutes（預設 10）分鐘內店員在客人手機按「店員確認」才算給獎；逾時沒確認 → 籤放回籤池
//      （固定 QR 被拍回家掃也拿不到東西、也抽不光獎）
//   3. 同一個 LINE 帳號同時只能有 1 筆還沒領的（2026-11-29 使用者：不限幾分鐘抽一次 → cooldownMinutes 預設 0；改成有沒領的就回那一筆，避免一直抽把籤佔住）
//   4. 每筆滿 $200 才能抽：系統管不到，由店員判斷（同抽獎箱）
// 資料：promo_campaigns.instant { enabled, levels[{name,count}], left[], claimMinutes, cooldownMinutes }
//       promo_instant_draws/{auto} { campaignId, storeName, userId, displayName, level, prizeName, createdAt, expiresAt, status(pending/claimed/expired), claimedAt, date }
const IDRAW = () => db().collection("promo_instant_draws");

// 逾時沒確認的放回籤池（每次有人抽、或後台按重新整理時順便做；不用排程）
async function releaseExpired(cid) {
  const now = Date.now();
  const qs = await IDRAW().where("campaignId", "==", cid).where("status", "==", "pending").get();
  let n = 0;
  for (const d of qs.docs) {
    if (ms(d.data().expiresAt) > now) continue;
    await db().runTransaction(async (t) => {
      const [x, c] = await Promise.all([t.get(d.ref), t.get(campRef(cid))]);
      if (x.data().status !== "pending" || ms(x.data().expiresAt) > Date.now()) return;
      const inst = c.data().instant || {};
      const left = [...(inst.left || [])];
      left[x.data().level] = (left[x.data().level] || 0) + 1;
      t.update(d.ref, { status: "expired", expiredAt: FieldValue.serverTimestamp() });
      t.update(campRef(cid), { "instant.left": left });
      n++;
    });
  }
  return n;
}

function drawView(id, x) {
  return { drawId: id, prizeName: x.prizeName, status: x.status, createdAt: ms(x.createdAt), expiresAt: ms(x.expiresAt), claimedAt: ms(x.claimedAt) };
}

// 客人：看自己最近一次（冷卻時間內）的立即獎，重新整理也找得回結果畫面
exports.promoInstantStatus = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const cid = typeof d.campaignId === "string" && d.campaignId ? d.campaignId : await currentCampaignId();
  if (!cid) return { campaign: null };
  const camp = await loadCamp(cid);
  const inst = camp.instant || {};
  const qs = await IDRAW().where("campaignId", "==", cid).where("userId", "==", who.sub).get();
  const mine = qs.docs.map((x) => ({ id: x.id, ...x.data() })).sort((a, b) => ms(b.createdAt) - ms(a.createdAt));
  const last = mine[0];
  const cool = (inst.cooldownMinutes || 0) * 60000;
  const now = Date.now();
  return {
    campaign: { id: cid, name: camp.name || "", storeName: STORE_NAME[camp.storeId] || "", status: camp.status, startAt: ms(camp.startAt), endAt: ms(camp.endAt), claimDeadline: ms(camp.claimDeadline), groupInviteUrl: camp.groupInviteUrl || "", drawDateText: camp.drawDateText || "" },
    enabled: !!inst.enabled, soldOut: (inst.left || []).reduce((a, b) => a + b, 0) <= 0,
    last: last && last.status === "pending" && ms(last.expiresAt) > now ? drawView(last.id, last) : null,
    nextAt: last && cool ? ms(last.createdAt) + cool : 0, serverNow: now,
  };
});

exports.promoInstantDraw = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const cid = typeof d.campaignId === "string" && d.campaignId ? d.campaignId : await currentCampaignId();
  if (!cid) return { result: "closed" };
  await releaseExpired(cid);
  const pend = (await IDRAW().where("campaignId", "==", cid).where("userId", "==", who.sub).where("status", "==", "pending").get()).docs
    .filter((x) => ms(x.data().expiresAt) > Date.now());
  if (pend.length) return { result: "pending", ...drawView(pend[0].id, pend[0].data()), serverNow: Date.now() };   // 先領完（或等過期）才能再抽
  const uRef = userRef(cid, who.sub);
  const ref = IDRAW().doc();
  return db().runTransaction(async (t) => {
    const [cs, us] = await Promise.all([t.get(campRef(cid)), t.get(uRef)]);
    if (!cs.exists) return { result: "closed" };
    const camp = cs.data(), inst = camp.instant || {}, now = Date.now();
    if (camp.status !== "active" || !inst.enabled || now < ms(camp.startAt)) return { result: "closed" };
    if (now > ms(camp.endAt)) return { result: "ended" };
    const u = us.exists ? us.data() : null;
    if (u && u.blacklisted) return { result: "blacklisted" };
    const cool = (inst.cooldownMinutes || 0) * 60000;
    if (cool && u && u.lastInstantAt && now - ms(u.lastInstantAt) < cool) return { result: "cooldown", nextAt: ms(u.lastInstantAt) + cool, serverNow: now };
    const left = [...(inst.left || [])];
    const total = left.reduce((a, b) => a + b, 0);
    if (total <= 0) return { result: "soldout" };
    let r = crypto.randomInt(total), level = 0;
    while (r >= left[level]) { r -= left[level]; level++; }
    left[level]--;
    const prizeName = (inst.levels[level] || {}).name || "";
    const expiresAt = Timestamp.fromMillis(now + (inst.claimMinutes || 10) * 60000);
    const doc = { campaignId: cid, storeName: camp.storeName || "", userId: who.sub, displayName: who.name, level, prizeName,
      createdAt: Timestamp.fromMillis(now), expiresAt, status: "pending", claimedAt: null, date: taipeiDate(now) };
    t.set(ref, doc);
    t.update(campRef(cid), { "instant.left": left });
    t.set(uRef, { campaignId: cid, storeName: camp.storeName || "", userId: who.sub, displayName: who.name, lastInstantAt: Timestamp.fromMillis(now),
      instantCount: ((u && u.instantCount) || 0) + 1, lastSeenAt: FieldValue.serverTimestamp(), ...(u ? {} : { firstSeenAt: FieldValue.serverTimestamp(), ticketCount: 0, blacklisted: false }) }, { merge: true });
    return { result: "ok", ...drawView(ref.id, doc), serverNow: now };
  });
});

// 店員在客人手機上按「店員確認・已給獎」（客人自己的 LINE 身分才能確認自己的那一筆）
exports.promoInstantClaim = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const ref = IDRAW().doc(String(d.drawId || "_"));
  return db().runTransaction(async (t) => {
    const s = await t.get(ref);
    if (!s.exists || s.data().userId !== who.sub) return { result: "notfound" };
    const x = s.data();
    if (x.status === "claimed") return { result: "claimed", ...drawView(s.id, x) };
    if (x.status === "expired" || Date.now() > ms(x.expiresAt)) return { result: "expired", ...drawView(s.id, x) };
    t.update(ref, { status: "claimed", claimedAt: FieldValue.serverTimestamp() });
    return { result: "ok", ...drawView(s.id, { ...x, status: "claimed", claimedAt: Date.now() }) };
  });
});

// 管理：立即獎設定（開關、等級與份數、確認時限、冷卻時間）。已經抽出去的份數不能被減掉
exports.promoSaveInstant = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  await promoStaff(request, "admin", camp);
  await releaseExpired(camp.id);
  const levels = (Array.isArray(d.levels) ? d.levels : []).slice(0, 10).map((l, k) => {
    const name = String((l && l.name) || "").trim().slice(0, 30), count = Number(l && l.count);
    if (!name || !Number.isInteger(count) || count < 0 || count > 10000) throw new HttpsError("invalid-argument", `第 ${k + 1} 個等級名稱或份數不正確`);
    return { name, count };
  });
  if (!levels.length) throw new HttpsError("invalid-argument", "至少要有一個等級");
  const mins = (v, dflt, min) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= 120 ? n : dflt; };
  await db().runTransaction(async (t) => {
    const c = (await t.get(campRef(camp.id))).data();
    const old = c.instant || {};
    const oldLevels = old.levels || [], oldLeft = old.left || [];
    const left = levels.map((l, k) => {
      const same = oldLevels[k] && oldLevels[k].name === l.name;
      const used = same ? (oldLevels[k].count - (oldLeft[k] || 0)) : 0;
      if (!same && oldLevels[k] && oldLevels[k].count - (oldLeft[k] || 0) > 0) throw new HttpsError("failed-precondition", `「${oldLevels[k].name}」已經抽出 ${oldLevels[k].count - (oldLeft[k] || 0)} 份，不能改名或刪除，只能改份數`);
      if (l.count < used) throw new HttpsError("failed-precondition", `「${l.name}」已經抽出 ${used} 份，份數不能少於 ${used}`);
      return l.count - used;
    });
    oldLevels.slice(levels.length).forEach((o, k) => { if (o.count - (oldLeft[levels.length + k] || 0) > 0) throw new HttpsError("failed-precondition", `「${o.name}」已經抽出，不能刪除`); });
    t.update(campRef(camp.id), { instant: { enabled: !!d.enabled, levels, left, claimMinutes: mins(d.claimMinutes, 10, 1), cooldownMinutes: mins(d.cooldownMinutes, 0, 0) } });
  });
  return { ok: true };
});

exports.promoInstantRelease = onCall({ region: REGION }, async (request) => {
  const camp = await loadCamp((request.data || {}).campaignId);
  await promoStaff(request, "manager", camp);
  return { released: await releaseExpired(camp.id) };
});

// ===== 客人：中獎電話通知（自願）=====
// { idToken, campaignId, phone }：phone 空字串＝取消（刪除）。領獎期限前都可以改；活動領獎期限後 30 天由每日清理刪除（purgePromoPhones）。
exports.promoSetPhone = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const who = await promoVerifyLine(d.idToken);
  const cid = typeof d.campaignId === "string" && d.campaignId ? d.campaignId : await currentCampaignId();
  if (!cid) throw new HttpsError("failed-precondition", "目前沒有進行中的活動");
  const camp = await loadCamp(cid);
  if (Date.now() > ms(camp.claimDeadline)) throw new HttpsError("failed-precondition", "活動已結束");
  const us = await userRef(cid, who.sub).get();
  if (!us.exists || !(us.data().ticketCount > 0)) throw new HttpsError("failed-precondition", "登錄摸彩券後才能留電話");
  const phone = String(d.phone || "").replace(/[\s-]/g, "");
  if (!phone) { await phoneRef(cid, who.sub).delete(); return { phoneMasked: "" }; }
  if (!PHONE_RE.test(phone)) throw new HttpsError("invalid-argument", "請輸入 09 開頭的 10 碼手機號碼");
  await phoneRef(cid, who.sub).set({ campaignId: cid, storeName: camp.storeName || "", userId: who.sub, phone, consentAt: FieldValue.serverTimestamp() });
  return { phoneMasked: maskPhone(phone) };
});

// ===== 後台：中獎者電話（開獎後、只給中獎者；美德店長／加盟主／admin）=====
exports.promoWinnerPhones = onCall({ region: REGION }, async (request) => {
  const camp = await loadCamp((request.data || {}).campaignId);
  await promoStaff(request, "manager", camp);
  if (camp.status !== "drawn") throw new HttpsError("failed-precondition", "開獎後才看得到中獎者電話");
  const ws = (await db().collection("promo_wins").where("campaignId", "==", camp.id).get()).docs.map((x) => x.data());
  const uids = [...new Set(ws.map((w) => w.userId).filter(Boolean))];
  const phones = {};
  await Promise.all(uids.map(async (uid) => { const s = await phoneRef(camp.id, uid).get(); if (s.exists) phones[uid] = s.data().phone; }));
  return { phones: ws.filter((w) => phones[w.userId]).map((w) => ({ i: w.i, ticketNo: w.ticketNo, phone: phones[w.userId] })) };
});

// 電話通知打勾（2026-12-24 使用者：打完電話要能記錄）。只記誰、什麼時候勾，不存通話內容。
exports.promoMarkNotified = onCall({ region: REGION }, async (request) => {
  const d = request.data || {};
  const camp = await loadCamp(d.campaignId);
  const who = await promoStaff(request, "manager", camp);
  if (camp.status !== "drawn") throw new HttpsError("failed-precondition", "開獎後才能記錄通知");
  const i = Number(d.i);
  if (!Number.isInteger(i) || i < 0 || i > 999) throw new HttpsError("invalid-argument", "得獎序號不正確");
  const ref = db().collection("promo_wins").doc(camp.id + "_" + pad(i, 3));
  const s = await ref.get();
  if (!s.exists || s.data().campaignId !== camp.id) throw new HttpsError("not-found", "找不到這筆得獎紀錄");
  if (d.done) await ref.update({ notifiedAt: FieldValue.serverTimestamp(), notifiedBy: who.uid, notifiedByName: who.name });
  else await ref.update({ notifiedAt: FieldValue.delete(), notifiedBy: FieldValue.delete(), notifiedByName: FieldValue.delete() });
  return { ok: true };
});

// 每日清理呼叫：活動領獎期限後 30 天刪除個資（不列舉，避免被當成函式部署）。活動辦法第 7 條的承諾（2026-12-06 補實作）。
// 期限照「活動現在的」領獎期限算（之後延長或縮短都會跟著；Codex 12/6）。
// 刪：電話、參加者名單（promo_users）；去識別：摸彩券／卡片／得獎／立即獎紀錄拿掉 LINE 帳號與名稱、開獎對應表 pmap。
// 保留：券號、張數、獎項、名單雜湊與種子（統計與驗證用，已對不到人）。做完在活動標 personalPurgedAt，之後不再重跑（電話除外，每天都清）。
async function chunked(d, docs, fn) {
  for (let k = 0; k < docs.length; k += 400) { const b = d.batch(); docs.slice(k, k + 400).forEach((x) => fn(b, x)); await b.commit(); }
}
async function purgePromoPersonal(fdb) {
  const d = fdb || db(), now = Date.now(), DEL = FieldValue.delete();
  const out = { phones: 0, campaigns: [] };
  // 期限：領獎期限；沒填就用登錄截止（Codex 12/6：缺值會永遠不清）；兩個都沒有才跳過並記錄
  const dueOf = (x) => { const t = ms(x.claimDeadline) || ms(x.endAt); return t ? t + 30 * 86400000 : 0; };
  for (const c of (await d.collection("promo_campaigns").get()).docs) {
    const due = dueOf(c.data());
    if (!due) { console.warn("[promoPurge] 活動沒有領獎期限也沒有截止日，無法判斷何時刪除：", c.id); continue; }
    if (now < due) continue;
    const q = (coll) => d.collection(coll).where("campaignId", "==", c.id).get().then((s) => s.docs);
    const phones = await q("promo_phones");
    await chunked(d, phones, (b, x) => b.delete(x.ref));
    out.phones += phones.length;
    if (c.data().personalPurgedAt) continue;
    // 真正刪名單前再讀一次最新期限：清理跑到一半剛好有人延長領獎期限，就不刪（Codex 12/6）
    const fresh = (await c.ref.get()).data() || {};
    if (Date.now() < dueOf(fresh)) continue;
    const users = await q("promo_users");
    await chunked(d, users, (b, x) => b.delete(x.ref));
    await chunked(d, await q("promo_tickets"), (b, x) => b.update(x.ref, { userId: DEL }));
    await chunked(d, await q("promo_cards"), (b, x) => b.update(x.ref, { usedBy: DEL }));
    await chunked(d, await q("promo_wins"), (b, x) => b.update(x.ref, { userId: DEL, displayName: DEL, masked: DEL }));
    await chunked(d, await q("promo_instant_draws"), (b, x) => b.update(x.ref, { userId: DEL, displayName: DEL }));
    const dr = d.collection("promo_draws").doc(c.id);
    if ((await dr.get()).exists) await dr.update({ pmap: DEL });
    await c.ref.update({ personalPurgedAt: FieldValue.serverTimestamp() });
    out.campaigns.push({ id: c.id, users: users.length });
  }
  return out;
}

// ===== 群組「查中獎」（團購機器人 webhook 呼叫；不是雲端函式，所以不列舉，避免被當成函式部署）=====
// 回傳要回覆的文字，或 null（不是查中獎／不是活動門市的群組）。reply 不計 LINE 額度，且不受安靜時段限制（2026-11-29 使用者選 A）。
const ASK_RE = /^\s*[#＃]?\s*(查中獎|中獎名單|得獎名單|查詢中獎|我有中獎嗎|我有中嗎)\s*[?？!！]*\s*$/;
async function promoGroupAnswer(text, groupStoreCode, groupId) {
  if (!ASK_RE.test(String(text || ""))) return null;
  const cid = await currentCampaignId();
  if (!cid) return null;
  const cs = await campRef(cid).get();
  if (!cs.exists) return null;
  const camp = cs.data();
  if (camp.storeId !== groupStoreCode) return null;
  const st = (await db().collection("promo_settings").doc("current").get()).data() || {};
  const link = st.liffId ? `\n查自己的結果：https://liff.line.me/${st.liffId}?p=result` : "";
  const now = Date.now();
  if (camp.status !== "drawn") return `🎄 ${camp.name || "聖誕歡樂抽"}將於 ${camp.drawDateText || "12/25"} 開獎，得獎名單會公告在這個群組。${link}`;
  // 防洗版：同一群組 10 分鐘內只回一次完整名單
  const gRef = db().collection("promo_grp").doc(String(groupId || "_").slice(0, 60));
  const last = ms(((await gRef.get()).data() || {}).at);
  if (now - last < 10 * 60000) return `名單在上面 ↑（10 分鐘內剛公告過）${link}`;
  await gRef.set({ at: now });
  return buildAnnouncement(cid, camp, link);
}

async function buildAnnouncement(cid, camp, link) {
  const [ws, dr] = await Promise.all([db().collection("promo_wins").where("campaignId", "==", cid).get(), db().collection("promo_draws").doc(cid).get()]);
  const d = dr.data() || {};
  const deadline = new Date(ms(camp.claimDeadline) + 8 * 3600000);
  const dl = `${deadline.getUTCFullYear()}/${deadline.getUTCMonth() + 1}/${deadline.getUTCDate()}`;
  const expired = Date.now() > ms(camp.claimDeadline);
  const lines = ws.docs.map((x) => x.data()).sort((a, b) => a.i - b.i).map((w) => `${w.prizeName}｜券號 ${pad(w.ticketNo, 4)}｜${w.masked || "（資料已刪除）"}`);
  return `【${STORE_NAME[camp.storeId] || ""}門市 ${camp.name || "聖誕歡樂抽"} 得獎名單】\n` +
    `本次共 ${d.totalTickets} 張摸彩券參加（名單封存編號 ${String(d.listHash || "").slice(0, 8)}）\n` +
    `開獎種子：${d.seedText || ""}\n` +
    lines.join("\n") + "\n" +
    (expired ? `領獎已於 ${dl} 截止，謝謝參加` : `請於 ${dl} 前到${STORE_NAME[camp.storeId] || ""}門市報 LINE 名稱領獎`) + link;
}
Object.defineProperty(module.exports, "promoGroupAnswer", { value: promoGroupAnswer, enumerable: false });
Object.defineProperty(module.exports, "promoBuildAnnouncement", { value: buildAnnouncement, enumerable: false });
Object.defineProperty(module.exports, "purgePromoPersonal", { value: purgePromoPersonal, enumerable: false });
Object.defineProperty(module.exports, "promoVerifyLine", { value: promoVerifyLine, enumerable: false });   // 福袋 promo-bag.js 共用
