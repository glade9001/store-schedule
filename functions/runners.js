// 排程工作登記處（2026-12-04 排程合併）
// Cloud Scheduler 每個排程按個數收費（每帳戶 3 個免費），原本 11 支 onSchedule 改成各檔把工作登記在這裡，
// 由 schedules.js 的 2 支排程依時間呼叫。用獨立物件而不是 exports：index.js 用 Object.assign 合併各檔 exports，同名會互蓋。
module.exports = {};
