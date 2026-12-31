// 補休「已生效」餘額（劃休頁、排班頁共用；2026-09-22 使用者定案）
// 國定假日補休在排班時就發放，但要「過了那天」才能用：9/28 的補休 9/29 起才可用，
// 9/28 以前不能用（包括劃後面日子的補休）——避免之後改班表、那天不上班收回補休時變負數。
// 可用＝今年取得（leaveLog）−今年使用（compUsage）＋去年遞延 −「還沒過的國定假日補休」。
// 還沒過的＝leaveLog 裡 comp_earn 來源是國定假日、日期 ≥ 今天，扣掉同日期的國定假日補休撤銷（comp_cancel）。
// 2027-01 起國定假日補休改在送出薪資時才發（使用者 2026-12-28）→ 發放前用 caHolidayExpected 顯示「預計」。
// 本檔只有 function 宣告（前綴 ca），任何頁面掛上來都不會撞名。

function caToday() { return lvLocalYmd(); } // leave-rules.js（載入本檔的頁面要先載 leave-rules.js）

/**
 * @returns {Promise<{balance:number, effective:number, pending:Array<{date:string, n:number}>}>}
 *   balance＝原本的餘額；effective＝現在可以用的；pending＝還沒生效的國定假日補休（日期、天數）
 */
async function caCompAvailability(empName, year) {
  // ⚠️ 取得／使用都從帳本算（方案C：leaveLog 的 comp_earn/comp_cancel、compUsage 逐日文件），不讀 comp/{年}.earned/used——
  //    那兩個統計欄位會漂（某正職（大夜） comp/2026.earned=4，但 leaveLog 有 5 筆發放 → 可用被算成 -1，2026-09-22）
  var t = caToday(), yr = +(year || t.slice(0, 4)); // year：不填＝今年。查國定假日補休要用假日那年（2026-12-28：12 月調元旦，拿到 2026 已結算的 0 天，誤說用掉了）
  var emp = window.db.collection('employees').doc(empName);
  var FP = firebase.firestore.FieldPath.documentId();
  var snaps = await Promise.all([
    emp.collection('leaveLog').where(FP, '>=', yr + '-01').where(FP, '<=', yr + '-12').get(),
    emp.collection('compUsage').where(FP, '>=', yr + '-01-01').where(FP, '<=', yr + '-12-31').get(),
    emp.collection('comp').doc(String(yr - 1)).get().catch(function () { return null; })
  ]);
  var earned = 0, byDate = {};
  snaps[0].forEach(function (d) {
    (d.data().records || []).forEach(function (r) {
      var n = parseFloat(r.days) || 0;
      if (r.type === 'comp_earn') earned += n;
      else if (r.type === 'comp_cancel') earned = Math.max(0, earned - n);
      // 還沒過的國定假日補休
      var isHol = r.source === 'holiday' || String(r.note || '').indexOf('國定假日') >= 0;
      if (!isHol || !r.date || r.date < t) return;
      if (r.type === 'comp_earn') byDate[r.date] = (byDate[r.date] || 0) + (n || 1);
      else if (r.type === 'comp_cancel') byDate[r.date] = (byDate[r.date] || 0) - (n || 1);
    });
  });
  var used = snaps[1].size;
  var balance = earned - used;
  // 去年遞延：加「遞延進來的總數」（去年取得−去年使用），不扣 carriedUsed——
  // used 是今年全部使用（含從遞延扣的那幾天），再扣 carriedUsed 會扣兩次（2026-10-26 修；當時還沒有人有遞延補休）。
  // 與特補休頁（loadEmpComp：今年剩＋遞延剩）、存摺（期初＋取得−全部使用）同一個數。
  var pd = snaps[2] && snaps[2].exists ? snaps[2].data() : null;
  if (pd && pd.carried && !pd.settled) balance += Math.max(0, (pd.earned || 0) - (pd.used || 0));
  var pending = Object.keys(byDate).filter(function (k) { return byDate[k] > 0; }).sort()
    .map(function (k) { return { date: k, n: byDate[k] }; });
  var pn = pending.reduce(function (a, p) { return a + p.n; }, 0);
  return { balance: balance, effective: balance - pn, pending: pending, earned: earned, used: used };
}

/** 「9/29 起可用 1 天、10/11 起可用 1 天」 */
function caPendingText(pending) {
  return (pending || []).map(function (p) {
    var d = new Date(p.date + 'T00:00:00'); d.setDate(d.getDate() + 1);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' 起可用 ' + p.n + ' 天';
  }).join('、');
}

/**
 * 國定假日有上班、還沒發的補休（送出薪資時才發）→ [日期]。只看近 45 天到下週、已發布的班表；已國調走的不算。
 * 只給正職、店長呼叫（工讀領加給，不發補休）。stores＝全部門市
 */
async function caHolidayExpected(empName, stores) {
  var FROM = '2027-01', t = caToday(), hol = builtinHolidayMap(), db = window.db;
  var ds = Object.keys(hol).filter(function (d) { return d.slice(0, 7) >= FROM && d >= shiftDateAdd(t, -45) && d <= shiftDateAdd(t, 13); }).sort();
  if (!ds.length) return [];
  var cache = {}, week = function (st, w) { var k = st + w; return cache[k] = cache[k] || db.collection('stores').doc(st).collection('weeks').doc(w).get(); };
  var OFF = ['排休', '指休', '特休', '補休', '清空', ''], DN = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'], out = [];
  for (var i = 0; i < ds.length; i++) {
    var d = ds[i], w = shiftWeekStr(d), day = shiftDayName(d), ym = d.slice(0, 7), mon = shiftDateAdd(d, -DN.indexOf(day));
    var log = await db.collection('employees').doc(empName).collection('leaveLog').doc(ym).get();
    if (lvHolidayCompNet(log.exists ? log.data().records || [] : [], d) > 0) continue;
    var auto = new Date() >= new Date(shiftDateAdd(mon, -3) + 'T18:00:00'), worked = false;
    var snaps = await Promise.all(stores.map(function (st) { return week(st, w); }));
    snaps.forEach(function (s, si) {
      var st = stores[si];
      if (!s.exists || !(s.data().published === true || auto)) return;
      (s.data().records || []).forEach(function (r) {
        var mine = r.name === empName || (r.approvalStatus === 'approved' && String(r.supportEmp || '').split('-').slice(1).join('-') === empName);
        if (mine && OFF.indexOf(String(r.shift || '').trim()) < 0 && holShiftCounts(d, st, shiftDateAdd(mon, DN.indexOf(r.day)), r.shift)) worked = true;   // 含單次特例（shift-utils.js）
      });
    });
    if (!worked) continue;
    var wks = [], last = new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
    for (var k = 1; k <= last; k++) { var x = shiftWeekStr(ym + '-' + String(k).padStart(2, '0')); if (wks.indexOf(x) < 0) wks.push(x); }
    var ms = await Promise.all(wks.reduce(function (a, x) { return a.concat(stores.map(function (st) { return week(st, x); })); }, []));
    var swapped = ms.some(function (s) { return s.exists && (s.data().records || []).some(function (r) { return r.name === empName && r.holSwap === d && (r.shift === '排休' || r.shift === '指休'); }); });
    if (!swapped) out.push(d);
  }
  return out;
}
