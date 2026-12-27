// ===== 生日（2026-12-28）=====
// empBirth/{uid} = { birth:'YYYY-MM-DD', md:'MM-DD', empName }：生日本身，只有本人、本店店長、加盟主／admin 讀得到（firestore.rules）
// birthdayLog/{YYYY-MM-DD}_{uid}：當天壽星名單＝前端要不要跳驚喜的依據，也記錄推播時間 pushedAt 與本人打開時間 openedAt。不含出生年。
// 由 schedules.js 每小時 :00 那輪呼叫：先補建名單（當天才補填生日的人也趕得上），再依時間推播：
// 10:00 本人（還沒打開才發）＋本店店長、加盟主；19:00 本人還沒打開 → 再提醒一次。一天最多兩次，22:00 後不發。
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { VAPID_PRIVATE, loadPushIndex, pushUidOf, sendPushToUids, taipeiHour } = require("./common");
const R = require("./runners");

// 今天要慶生的 MM-DD；2/29 出生的人在平年算 2/28
function birthdayMds(ymd) {
  const md = ymd.slice(5), y = +ymd.slice(0, 4);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return md === "02-28" && !leap ? ["02-28", "02-29"] : [md];
}

// 一位壽星出錯不影響其他人
async function each(d, fn) { try { await fn(); } catch (e) { console.error("[birthday]", d.id, e); } }

async function prepareLogs(db, today) {
  const snap = await db.collection("empBirth").where("md", "in", birthdayMds(today)).get();
  for (const d of snap.docs) await each(d, async () => {
    const ref = db.collection("birthdayLog").doc(`${today}_${d.id}`);
    if ((await ref.get()).exists) return;
    const us = await db.collection("users").doc(d.id).get();
    const u = us.exists ? us.data() : null;
    if (!u || u.disabled || !u.empName || !u.store) return;
    if (u.preStartUntil && u.preStartUntil.toMillis && u.preStartUntil.toMillis() > Date.now()) return; // 還沒到職
    const es = await db.collection("stores").doc(u.store).collection("employees").doc(u.empName).get();
    if (!es.exists || ["離職", "調走"].includes(es.data().status)) return;
    await ref.create({ date: today, uid: d.id, empName: u.empName, displayName: u.displayName || u.empName, store: u.store,
      openedAt: null, pushedAt: null, createdAt: FieldValue.serverTimestamp() })
      .catch((e) => { if (e.code !== 6) throw e; }); // 6＝已存在（同時跑兩次）
  });
}

const FIRST_HOUR = 10, SECOND_HOUR = 19, LAST_HOUR = 22;
const GIFT_PUSH = { TTL: 3 * 3600, urgency: "high" };

async function pushLogs(db, today, vapid, hour) {
  if (hour < FIRST_HOUR || hour >= LAST_HOUR) return;
  const snap = await db.collection("birthdayLog").where("date", "==", today).get();
  const idx = await loadPushIndex(db);
  let owners = null; const told = new Set();
  for (const d of snap.docs) await each(d, async () => {
    // 稱呼一律用暱稱（empName），不用全名（2026-12-28 使用者決定）
    // 先佔住再送：寧可漏一則也不要重複推
    const claim = await db.runTransaction(async (t) => {
      const x = (await t.get(d.ref)).data();
      if (!x.pushedAt) { t.update(d.ref, { pushedAt: FieldValue.serverTimestamp() }); return { x, first: true }; }
      if (hour < SECOND_HOUR || x.openedAt || x.remindedAt || Date.now() - x.pushedAt.toMillis() < 2 * 3600000) return null;
      t.update(d.ref, { remindedAt: FieldValue.serverTimestamp() });
      return { x, first: false };
    });
    if (!claim) return;
    const x = claim.x;
    if (!claim.first) {
      await sendPushToUids(db, [x.uid], { title: `🎁 ${x.empName}，禮物還沒拆喔`, body: "今天結束前記得打開", url: "home.html", tag: `birthday-${today}` }, vapid, GIFT_PUSH);
      return;
    }
    if (!x.openedAt) {
      const r = await sendPushToUids(db, [x.uid], { title: `🎂 ${x.empName}，生日快樂！`, body: "有一份禮物等你拆開", url: "home.html", tag: `birthday-${today}` },
        vapid, { ...GIFT_PUSH, TTL: 12 * 3600 }); // 今天沒上班、手機晚點才連線也收得到
      await d.ref.update({ pushSent: r.sent, pushFailed: r.failed });
    }

    const key = `${x.store}|${x.empName}`;
    if (told.has(key)) return; told.add(key);
    if (!owners) owners = (await db.collection("users").where("permission", "==", "owner").get()).docs.map((o) => o.id);
    const es = await db.collection("stores").doc(x.store).collection("employees").where("role", "==", "店長").get();
    const leads = es.docs.filter((e) => !["離職", "調走"].includes(e.data().status)).map((e) => pushUidOf(idx, e.id, x.store));
    const to = [...new Set([...leads, ...owners])].filter((uid) => uid && uid !== x.uid && idx.uids.has(uid));
    if (to.length) await sendPushToUids(db, to, { title: `🎂 今天是${x.empName}的生日`, body: `${x.store}，記得說聲生日快樂`, url: "home.html", tag: `birthday-staff-${d.id}` },
      vapid, { TTL: 12 * 3600 });
  });
}

R.birthdayCheck = async () => {
  const db = getFirestore();
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  await prepareLogs(db, today);
  await pushLogs(db, today, VAPID_PRIVATE.value(), taipeiHour());
};

module.exports = {};
if (process.env.LIXUE_TEST_HOOKS === "1") Object.assign(R, { __bd: { birthdayMds, prepareLogs, pushLogs } });
