// 🧪 實驗中（使用者 2026-12-28）。技能表：誰會作帳、訂貨。店長在排班設定標注，員工在班表頁看自己的。
// 排班頁「哪天沒有會的人」提醒列已拿掉（使用者 2026-12-28：不用顯示）；要找回看 git 792626e。
// 資料：stores/{店}/config/skills ＝ { can: {名: {項目: 'ok'會｜'learn'學習中}} }
// ⚠️ 刻意不放進 config/autoSchedule：那份存檔是整份覆蓋，舊版頁面一存就會把技能洗掉。
// 本檔只有 function（前綴 sk）、不碰畫面，排班設定頁與班表頁共用。

/** 四項工作與完成時段（使用者定案；名稱跟排班備註快捷鈕同字） */
function skRules() {
  return [
    { k: '作帳', t: '14–17 點' },
    { k: '訂鮮食', t: '晚班 22 點前' },
    { k: '訂捷盟', t: '10:30 前或前一天晚班' },
    { k: '訂乳品18度C', t: '10:30 前或前一天晚班' }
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
