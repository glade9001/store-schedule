// ===== 加盟主每月重點（2026-12-28）=====
// 每月一則推播：上個月三店的門市餘裕、營業淨額、人事費率。數字口徑與加盟主儀表板「三店總覽」相同
// （門市餘裕＝經營報酬〔盤損月攤〕－人事成本；owner-dashboard-page.js renderOverview），改一邊要一起改。
// 時機：每月 6～20 號 09:00 檢查，三店損益與人事都到齊就發；到 15 號還缺就先發有的，並寫明缺哪家。
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { VAPID_PRIVATE, getAllStores, sendPushToUids } = require("./common");
const { PnlLoss } = require("./pnl-loss");
const R = require("./runners");

const FROM_DAY = 6, FORCE_DAY = 15, TO_DAY = 20;
const n = (v) => { const x = parseFloat(v); return isFinite(x) ? x : 0; };
const wan = (v) => `${(Math.round(v / 1000) / 10).toFixed(1).replace("-0.0", "0.0")} 萬`;
const shiftYm = (ym, k) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7); };

// data：{ 店: { pnl:{ym:doc}, perf:{ym:doc} } }
function buildOwnerMonthly(data, ym) {
  const stores = Object.keys(data), prev = shiftYm(ym, -1), lastYear = shiftYm(ym, -12);
  const sur = (s, m) => {
    const p = data[s].pnl[m], f = data[s].perf[m];
    if (!p || !f || p.operatingReward == null) return null;
    return PnlLoss.rewardAmort(p, PnlLoss.build(data[s].pnl)[m]) - n(f.laborCost);
  };
  const ready = stores.filter((s) => sur(s, ym) != null), missing = stores.filter((s) => !ready.includes(s));
  if (!ready.length) return { ready, missing };
  const sum = (f) => ready.reduce((t, s) => t + f(s), 0);
  const net = sum((s) => n(data[s].pnl[ym].netSales)), labor = sum((s) => n(data[s].perf[ym].laborCost));
  const total = sum((s) => sur(s, ym));
  const hasPrev = ready.every((s) => sur(s, prev) != null), hasYear = ready.every((s) => data[s].pnl[lastYear]);
  const netY = hasYear ? sum((s) => n(data[s].pnl[lastYear].netSales)) : 0;
  const yoy = netY ? (net - netY) / netY * 100 : null;
  const label = missing.length ? ready.join("＋") : "三店";
  return {
    ready, missing,
    title: `📊 ${+ym.slice(5)} 月${label}餘裕 ${wan(total)}`,
    body: [
      [...ready].sort((a, b) => sur(b, ym) - sur(a, ym)).map((s) => `${s} ${wan(sur(s, ym))}`).join("、"),
      hasPrev ? `上月合計 ${wan(sum((s) => sur(s, prev)))}` : "",
      `營業淨額 ${wan(net)}${yoy == null ? "" : `，比去年同期${yoy >= 0 ? "多" : "少"} ${Math.abs(yoy).toFixed(1)}%`}`,
      net ? `人事費率 ${(labor / net * 100).toFixed(1)}%` : "",
      missing.length ? `${missing.join("、")}的資料還沒到齊` : "",
      "餘裕＝經營報酬扣掉人事成本",
    ].filter(Boolean).join("\n"),
  };
}

async function run(db, vapid, now) {
  const tp = new Date(now + 8 * 3600000), day = tp.getUTCDate();
  if (day < FROM_DAY || day > TO_DAY) return "不在檢查期間";
  const ym = shiftYm(tp.toISOString().slice(0, 7), -1);
  const mark = db.collection("notifyLog").doc(`ownerMonthly_${ym}`);
  if ((await mark.get()).exists) return "這個月發過了";
  const data = {};
  for (const s of (await getAllStores(db)).filter((x) => x !== "人力支援" && x !== "測試店")) {
    const ref = db.collection("stores").doc(s);
    const [p, f] = await Promise.all([ref.collection("pnl").get(), ref.collection("perfSnapshot").get()]);
    data[s] = { pnl: Object.fromEntries(p.docs.map((d) => [d.id, d.data()])), perf: Object.fromEntries(f.docs.map((d) => [d.id, d.data()])) };
  }
  const msg = buildOwnerMonthly(data, ym);
  if (!msg.title || (msg.missing.length && day < FORCE_DAY)) return `還缺 ${msg.missing.join("、")}`;
  const owners = (await db.collection("users").where("permission", "==", "owner").get()).docs.filter((d) => !d.data().disabled).map((d) => d.id);
  if (!owners.length) return "沒有加盟主帳號";
  try { await mark.create({ at: FieldValue.serverTimestamp(), missing: msg.missing }); } catch (e) { if (e.code === 6) return "這個月發過了"; throw e; } // 先佔住再送，不重複發
  const r = await sendPushToUids(db, owners, { title: msg.title, body: msg.body, url: "owner-dashboard.html?view=overview&store=", tag: `owner-monthly-${ym}` }, vapid, { TTL: 24 * 3600 });
  await mark.update({ sent: r.sent, failed: r.failed });
  return "已發送";
}
R.ownerMonthlyPush = async () => console.log("[ownerMonthly]", await run(getFirestore(), VAPID_PRIVATE.value(), Date.now()));

module.exports = {};
if (process.env.LIXUE_TEST_HOOKS === "1") Object.assign(R, { __om: { buildOwnerMonthly, run } });
