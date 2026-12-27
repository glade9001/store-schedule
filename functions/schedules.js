// ===== 排程合併（2026-12-04）=====
// Cloud Scheduler 按排程「個數」收費（每個付費帳戶 3 個免費、之後每個每月約 US$0.1，跟跑幾次無關）。
// 原本 11 支 onSchedule → 2 支，各項工作的時間不變；工作本體仍在原檔（R.xxx），這裡只依時間分派。
// ⚠️ 舊的 11 支已從雲端刪除，不可用舊版程式整包部署 functions（會把舊排程加回來、變成同一件事跑兩次）。
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const { LINE_TOKEN, VAPID_PRIVATE } = require("./common");
const R = require("./runners");
require("./birthday"); // 登記 R.birthdayCheck
require("./owner-monthly"); // 登記 R.ownerMonthlyPush
const GB_TOKEN = defineSecret("LINE_GB_ACCESS_TOKEN"); // 同 groupbuy.js（團購機器人退群用）

// 以 Cloud Scheduler 的「預定執行時間」判斷時段（重試時預定時間不變；手動執行沒有就用現在）
function slotOf(event) {
  const t = event && event.scheduleTime ? Date.parse(event.scheduleTime) : NaN;
  const tp = new Date((Number.isFinite(t) ? t : Date.now()) + 8 * 3600000);
  return { h: tp.getUTCHours(), m: tp.getUTCMinutes(), dow: tp.getUTCDay(), date: tp.getUTCDate() };
}

// 每 5 分鐘：打卡提醒、班表異動彙整（含夜間排隊推播）、團購截單（每 15 分）、團購取貨（每 30 分）、
// 缺卡（每小時 :05）、生日名單與推播（每小時 :00）、團購機器人自動退群（每小時 :00）。
// 原本這 6 支都沒有重試 → 各自 try/catch 互不影響、全部跑完；有失敗才在最後丟出（排程狀態顯示失敗，不重試）。
exports.scheduledEvery5Min = onSchedule(
  { schedule: "*/5 * * * *", timeZone: "Asia/Taipei", region: "asia-east1", timeoutSeconds: 300, memory: "512MiB",
    secrets: [LINE_TOKEN, VAPID_PRIVATE, GB_TOKEN] },
  async (event) => {
    const { m } = slotOf(event);
    const parts = [
      ["scheduledClockRemindPush", true],
      ["scheduledScheduleNotifyFlush", true],
      ["scheduledGbDueReminder", m % 15 < 5],
      ["scheduledGbPickupReminder", m % 30 < 5],
      ["scheduledMissingClock", m >= 5 && m < 10],
      ["scheduledGbBotAutoLeave", m < 5],
      ["birthdayCheck", m < 5],
    ].filter(([, on]) => on).map(([n]) => n);
    const res = await Promise.allSettled(parts.map((n) => R[n]()));
    const bad = res.map((r, i) => [parts[i], r]).filter(([, r]) => r.status === "rejected");
    bad.forEach(([n, r]) => console.error(`[every5] ${n} 失敗`, r.reason));
    if (bad.length) throw new Error(`${bad.map(([n]) => n).join("、")} 失敗`);
  }
);

// 定時：04:30 每日清理＋系統費用、週一 08:00 CITY 手順同步、每月 1 日 09:00 薪資可查看通知、每天 09:00 檢查加盟主每月重點（6～20 號、一個月一則）、
// 15/17/20:00 每日提醒（薪資簽收／店長摘要／缺卡提醒）、週五 18:00 自動發布＋國定假日補休同步。
// 除了 09:00（1 日薪資通知與每月重點不會同一天做事），每個時段只會有一件事，所以重試（retryCount 3）只會重跑那一件；照原本設定，只有原本有重試的兩件失敗才丟出。
exports.scheduledTimedJobs = onSchedule(
  { schedule: "0,30 4,8,9,15,17,18,20 * * *", timeZone: "Asia/Taipei", region: "asia-east1", timeoutSeconds: 300, memory: "512MiB",
    secrets: [LINE_TOKEN, VAPID_PRIVATE], retryCount: 3 },
  async (event) => {
    const { h, m, dow, date } = slotOf(event);
    const jobs = [];
    if (h === 4 && m === 30) jobs.push(["scheduledDailyCleanup", false]);
    if (h === 8 && m === 0 && dow === 1) jobs.push(["scheduledCitySync", false]);
    if (h === 9 && m === 0 && date === 1) jobs.push(["scheduledMonthlySalaryNotify", false]);
    if (h === 9 && m === 0) jobs.push(["ownerMonthlyPush", false]);   // 每月 6～20 號檢查，一個月只發一則
    if ([15, 17, 20].includes(h) && m === 0) jobs.push(["scheduledDailyReminders", true]);   // 本身只在要重試的那件失敗時丟出
    if (h === 18 && m === 0 && dow === 5) jobs.push(["scheduledAutoPublishPush", true]);
    let retryErr = null;
    for (const [n, retry] of jobs) {
      try { await R[n](); } catch (e) {
        console.error(`[timedJobs] ${n} 失敗`, e);
        if (retry) retryErr = e;
      }
    }
    if (retryErr) throw retryErr;
  }
);
