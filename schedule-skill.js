// 🧪 實驗中（使用者 2026-12-28）。職能維度：誰會做什麼 → 排班頁提醒「哪天的作帳／訂貨時段沒有會的人」。只提醒，不擋存檔、不影響自動排班。
// 資料：stores/{店}/config/skills ＝ { can: {名: {項目: 'ok'會｜'learn'學習中}} }
// ⚠️ 刻意不放進 config/autoSchedule：那份存檔是整份覆蓋，舊版頁面一存就會把職能洗掉。
// 本檔只有 function（前綴 sk）、不碰畫面，排班設定頁與排班頁共用。提醒列在 schedule-v2-views.js。

/**
 * 四項工作與時段（使用者 2026-12-28 定案；名稱跟排班備註快捷鈕同字）。
 * win＝可以完成的時段 [差幾天, 起, 迄]，任一段有人跟它重疊半小時以上就算有人做；skip＝不用做的星期。
 *   作帳約半小時，14–17 做完：早班 7-15、晚班 15-23 都可以。
 *   訂鮮食晚班 22:00 前。訂捷盟、訂乳品早班 10:30 前，或前一天晚班先訂；週日不用訂捷盟。
 */
function skRules() {
  var early = [[0, 7, 10.5], [-1, 18, 23]];
  return [
    { k: '作帳', t: '14–17 點', win: [[0, 14, 17]] },
    { k: '訂鮮食', t: '晚班 22 點前', win: [[0, 18, 22]] },
    { k: '訂捷盟', t: '10:30 前或前一天晚班', win: early, skip: ['週日'] },
    { k: '訂乳品18度C', t: '10:30 前或前一天晚班', win: early }
  ];
}
function skList() { return skRules().map(function (r) { return r.k; }); }

/** 備註裡有沒有寫這項工作 */
function skNoted(note, skill) { return String(note || '').replace(/\s+/g, '').indexOf(skill) >= 0; }

/** 那一格實際在本店上班的人（待補列＝已派的支援人，沒派人回 null） */
function skWorker(r) {
  if (!r || !asIsWorkShift(r.shift) || !asIsHomeRecord(r)) return null;
  if (String(r.name).indexOf('🆘') === 0) return r.supportEmp ? { name: r.supportEmp, support: true } : null;
  return { name: r.name, support: false };
}
function skOverlap(shift, a, b) {
  return parseShiftSegs(shift).reduce(function (t, g) { return t + Math.max(0, Math.min(g.endH, b) - Math.max(g.startH, a)); }, 0);
}
/** 這個人那一格算不算能做：會或學習中都算（使用者）；來支援的人不知道會不會，備註有寫才算 */
function skDoes(cfg, r, skill) {
  var w = skWorker(r); if (!w) return false;
  return skNoted(r.note, skill) || (!w.support && !!((((cfg && cfg.can) || {})[w.name]) || {})[skill]);
}

/**
 * 這一週哪天缺人做。
 * @param records 要含前一週（週一的捷盟、乳品看前一天週日晚班），每筆有 week
 * @param days    要看的星期（預設整週）；整天還沒排班的日子不列
 * @returns [{skill, t, days:['週三'…]}]，沒缺的項目不回
 */
function skGaps(cfg, records, week, days) {
  var by = {};
  (records || []).forEach(function (r) { var d = asRecordDate(r.week, r.day); if (d) (by[d] = by[d] || []).push(r); });
  days = (days || asDayNames()).filter(function (d) { return (by[asRecordDate(week, d)] || []).some(skWorker); });
  return skRules().map(function (R) {
    return { skill: R.k, t: R.t, days: days.filter(function (d) {
      if ((R.skip || []).indexOf(d) >= 0) return false;
      // 當天備註已經寫了這項 → 不管哪個班都算有人做（實際班表有早班訂鮮食的）
      if ((by[asRecordDate(week, d)] || []).some(function (r) { return skWorker(r) && skNoted(r.note, R.k); })) return false;
      return !R.win.some(function (w) {
        return (by[shiftDateAdd(asRecordDate(week, d), w[0])] || []).some(function (r) { return skOverlap(r.shift, w[1], w[2]) >= 0.5 && skDoes(cfg, r, R.k); });
      });
    }) };
  }).filter(function (g) { return g.days.length; });
}

/** 這家店有沒有標過任何一個人；一個都沒有＝店長、員工兩邊都不顯示（使用者 2026-12-28） */
function skAny(cfg) {
  var can = (cfg && cfg.can) || {};
  return Object.keys(can).some(function (n) { return skList().some(function (s) { return can[n][s]; }); });
}
/** 員工自己的技能表：四項都列，會／學習中／不會。只列本人，不列別人；整間沒標過回空字串 */
function skMineHtml(cfg, name) {
  if (!name || !skAny(cfg)) return '';
  var my = cfg.can[name] || {};
  return '<div class="sk-mine-title">我的技能 <span>🧪 實驗中</span></div><div class="sk-mine-grid">' + skList().map(function (s) {
    var v = my[s] === 'ok' ? 'ok' : my[s] === 'learn' ? 'learn' : '';
    return '<div class="sk-mine ' + v + '">' + s + '<b>' + (v === 'ok' ? '會' : v === 'learn' ? '學習中' : '不會') + '</b></div>';
  }).join('') + '</div>';
}

/** 從歷史備註找誰做過：同一項寫過 min 次以上才算（只寫一次可能是臨時代做） */
function skFromNotes(weeks, names, min) {
  var cnt = {}, out = {};
  Object.keys(weeks || {}).forEach(function (w) {
    (weeks[w] || []).forEach(function (r) {
      var p = skWorker(r); if (!p || p.support || names.indexOf(p.name) < 0) return;
      skList().forEach(function (s) { if (skNoted(r.note, s)) { cnt[p.name] = cnt[p.name] || {}; cnt[p.name][s] = (cnt[p.name][s] || 0) + 1; } });
    });
  });
  Object.keys(cnt).forEach(function (n) { Object.keys(cnt[n]).forEach(function (s) { if (cnt[n][s] >= (min || 2)) (out[n] = out[n] || {})[s] = 'ok'; }); });
  return out;
}
