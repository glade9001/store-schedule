// 🧪 實驗中（使用者 2026-12-28）。技能表：誰會作帳、訂貨。店長在排班設定標注，員工在班表頁看自己的；排班時自動寫進當天備註。
// 排班頁「哪天沒有會的人」提醒列已拿掉（使用者 2026-12-28：不用顯示）；要找回看 git 792626e。
// 資料：stores/{店}/config/skills ＝ { can: {名: {項目: 'ok'會｜'learn'學習中}} }
// ⚠️ 刻意不放進 config/autoSchedule：那份存檔是整份覆蓋，舊版頁面一存就會把技能洗掉。
// 本檔只有 function（前綴 sk）、不碰畫面，排班設定頁與班表頁共用。

/**
 * 四項工作與完成時段（使用者定案；名稱跟排班備註快捷鈕同字）。
 * win＝可以做的時段 [差幾天, 起, 迄]，依序優先；skip＝不用做的星期。s＝排班頁名字下面的短名。
 */
function skRules() {
  var early = [[0, 7, 10.5], [-1, 18, 23]];
  return [
    { k: '作帳', s: '作帳', t: '14–17 點', win: [[0, 14, 17]] },
    { k: '訂鮮食', s: '鮮食', t: '晚班 22 點前', win: [[0, 18, 22]] },
    { k: '訂捷盟', s: '捷盟', t: '10:30 前或前一天晚班', win: early, skip: ['週日'] },
    { k: '訂乳品18度C', s: '乳品', t: '10:30 前或前一天晚班', win: early }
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

// ───────── 排班當下自動寫備註（使用者 2026-12-28）─────────
// 每項每天只寫一個人，輪流；只有標「會」的人（學習中不算）。
// 格子上的 skAuto＝系統寫的項目、skNo＝店長從這格拿掉的項目（不再寫回同一格）。店長手寫的備註一律不動，也算有人做。

/** 排班頁名字下面：這個人會的項目（短名） */
function skCanText(cfg, name) {
  var my = ((cfg && cfg.can) || {})[name] || {};
  return skRules().filter(function (R) { return my[R.k] === 'ok'; }).map(function (R) { return R.s; }).join('・');
}
function skOverlap(shift, a, b) {
  return parseShiftSegs(shift).reduce(function (t, g) { return t + Math.max(0, Math.min(g.endH, b) - Math.max(g.startH, a)); }, 0);
}
/** 備註以空白分隔，只拿掉完全等於這項的字 */
function skNoteDrop(note, skill) { return String(note || '').split(/\s+/).filter(function (x) { return x && x !== skill; }).join(' '); }

/** 店長在視窗改了備註：系統寫的被拿掉 → 記進 skNo；回傳新的 { auto, no } */
function skAfterEdit(auto, no, note, shiftChanged) {
  var gone = (auto || []).filter(function (s) { return !skNoted(note, s); });
  return {
    auto: (auto || []).filter(function (s) { return skNoted(note, s); }),
    // 換了班別就重新來過；手動寫回來的也不再算「拿掉」
    no: shiftChanged ? [] : (no || []).concat(gone).filter(function (s, i, a) { return a.indexOf(s) === i && !skNoted(note, s); })
  };
}

/**
 * 重新分配這一週的工作備註。
 * @param records 含前一週（週一的捷盟、乳品要看前一天週日晚班有沒有寫），只會改 week 這週的
 * @returns 有改到的格子 [{ name, day, note, skAuto }]（不直接改 records）
 */
function skAssign(cfg, records, week) {
  if (!skAny(cfg)) return [];
  var can = cfg.can, days = asDayNames(), cells = [], by = {};
  (records || []).forEach(function (r) {
    var d = asRecordDate(r.week, r.day); if (!d || r.name === '門市備註') return;
    var own = r.week === week && asIsHomeRecord(r) && String(r.name).indexOf('🆘') !== 0;
    var auto = own ? (r.skAuto || []).filter(function (s) { return skNoted(r.note, s); }) : [];
    var c = { r: r, own: own, was: auto, auto: [], base: auto.reduce(skNoteDrop, String(r.note || '')) };
    cells.push(c); (by[d] = by[d] || []).push(c);
  });
  /** 這格寫的某項算哪一天的：早上能做＝當天；只有晚上能做＝隔天的；其他當天 */
  function offset(R, c) {
    for (var i = 0; i < R.win.length; i++) if (skOverlap(c.r.shift, R.win[i][1], R.win[i][2]) >= 0.5) return R.win[i][0];
    return 0;
  }
  var total = {};
  days.forEach(function (day) {
    var date = asRecordDate(week, day);
    if (!(by[date] || []).some(function (c) { return skWorker(c.r); })) return; // 那天還沒排班
    skRules().forEach(function (R) {
      if ((R.skip || []).indexOf(day) >= 0) return;
      var hand = [0, -1].some(function (o) {
        return (by[shiftDateAdd(date, o)] || []).some(function (c) { return skNoted(c.base, R.k) && offset(R, c) === o; });
      });
      if (hand) return;
      for (var i = 0; i < R.win.length; i++) {
        var w = R.win[i];
        var pool = (by[shiftDateAdd(date, w[0])] || []).filter(function (c) {
          return c.own && skWorker(c.r) && (can[c.r.name] || {})[R.k] === 'ok' && (c.r.skNo || []).indexOf(R.k) < 0
            && offset(R, c) === w[0] && skOverlap(c.r.shift, w[1], w[2]) >= 0.5;
        });
        if (!pool.length) continue;
        var n = function (c) { return total[c.r.name + '|' + R.k] || 0; };
        // 這項做比較少的 → 當天事情比較少的 → 原本就寫他的
        pool.sort(function (a, b) { return n(a) - n(b) || a.auto.length - b.auto.length || (b.was.indexOf(R.k) >= 0) - (a.was.indexOf(R.k) >= 0); });
        pool[0].auto.push(R.k);
        total[pool[0].r.name + '|' + R.k] = n(pool[0]) + 1;
        break;
      }
    });
  });
  return cells.filter(function (c) { return c.own; }).map(function (c) {
    return { r: c.r, name: c.r.name, day: c.r.day, note: c.auto.length ? [c.base].concat(c.auto).filter(Boolean).join(' ') : c.base, skAuto: c.auto };
  }).filter(function (x) {
    return x.note !== String(x.r.note || '') || x.skAuto.join() !== (x.r.skAuto || []).join();
  }).map(function (x) { delete x.r; return x; });
}
