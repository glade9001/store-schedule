/**
 * 班別字串解析 —— 前端唯一版本
 *
 * 班別文法（與 schedule-V2 validateShiftFormat 同一套，勿各自再寫正則）：
 *   「開始-結束」，小時可帶小數 .25/.5/.75；兩頭班用逗號分隔。
 *   例：7-15、08-16、23.5-07.5、7-11,17-21
 *   結束 <= 開始 視為跨夜，下班時刻推到隔天（endH 會 > 24）。
 *   非時間班別（排休/指休/特休/補休/作帳…）一律回空陣列。
 *
 * ⚠️ 為什麼要有這個檔（2026-08-17）：
 *   原本 clock/home/attendance/functions 各自寫 /^(\d{1,2})-(\d{1,2})$/，
 *   「半點班」(23.5-07.5、7.5-15.5) 一律匹配失敗被當成沒排班 —— 三店約一成班別中招。
 *   後果：打卡頁顯示「無排班」→ 打卡被記成「到場」、attendance.shift 寫入空字串
 *   （遲到早退判不出來）、缺卡偵測與打卡提醒整批漏發、出勤表排班時數算成 0。
 *
 * ⚠️ 後端 functions/index.js 有一份同語意的副本（Node 不吃這支檔），改這裡請一併改那邊。
 *
 * 本檔刻意「只有 function 宣告、沒有任何頂層 const/let/class」——
 * 這樣任何頁面掛上來都不會撞名把整段 script 打掛。新增內容請維持這個限制。
 */

/**
 * 班別字串 → 時段陣列
 * @param {string} shiftStr 例 '23.5-07.5'、'7-11,17-21'
 * @returns {Array<{startH:number,endH:number,durH:number}>} 非時間班別回 []
 */
function parseShiftSegs(shiftStr) {
  var s = String(shiftStr == null ? '' : shiftStr).trim();
  if (!s || !/\d/.test(s)) return [];
  var segs = s.split(',');
  var out = [];
  for (var i = 0; i < segs.length; i++) {
    var m = segs[i].trim().match(/^(\d{1,2}(?:\.\d+)?)-(\d{1,2}(?:\.\d+)?)$/);
    if (!m) return []; // 任一段不合法 → 整串都不當成時間班別（寧可少判，不要半套）
    var startH = parseFloat(m[1]);
    var endH = parseFloat(m[2]);
    if (!isFinite(startH) || !isFinite(endH)) return [];
    if (endH <= startH) endH += 24; // 跨夜
    out.push({ startH: startH, endH: endH, durH: endH - startH });
  }
  return out;
}

/** 排定時數（兩頭班逐段加總）；非時間班別回 0 */
function shiftTotalHours(shiftStr) {
  var segs = parseShiftSegs(shiftStr);
  var t = 0;
  for (var i = 0; i < segs.length; i++) t += segs[i].durH;
  return t;
}

/** 第一段上班 / 最後一段下班的時刻（小時，跨夜 endH > 24）；非時間班別回 null */
function shiftSpan(shiftStr) {
  var segs = parseShiftSegs(shiftStr);
  if (!segs.length) return null;
  return { startH: segs[0].startH, endH: segs[segs.length - 1].endH };
}

/**
 * 下班是否落在隔天（含正好 24:00 收班的 16-00：下班卡會打在隔天日期上，
 * 出勤/缺卡一律當跨日班處理，與舊行為 `end <= start` 相同）
 */
function shiftIsOvernight(shiftStr) {
  var sp = shiftSpan(shiftStr);
  return !!sp && sp.endH >= 24;
}

/**
 * 夜班判定（夜班津貼用）：某一段班「整段蓋住凌晨 00:00–06:00」才算一晚。
 *   算：23-07、23.5-07.5、23-08、00-08、20.5-07、21.5-09.5
 *   不算：聯鑫晚班 16-00、17-01、18-03、18-05（2026-11-19 使用者確認）
 * 一個 00-08 這種「當天凌晨開始」的班，視為前一晚延續（時刻 +24 再判斷）。
 * nightH＝落在 23:00–07:00 的時數（只算符合的那幾段），給「每小時」發法用。
 * ⚠️ 後端 functions/salary.js 有一份同語意副本（perfSnapshot 支援成本用），改這裡請一併改那邊。
 * @returns {{isNight:boolean, nightH:number}}
 */
function shiftNightInfo(shiftStr) {
  var segs = parseShiftSegs(shiftStr);
  var isNight = false, nightH = 0;
  for (var i = 0; i < segs.length; i++) {
    var a = segs[i].startH, b = segs[i].endH;
    if (a < 7 && b <= 24) { a += 24; b += 24; } // 凌晨開始的班 → 當成前一晚延續
    if (a <= 24 && b >= 30) {
      isNight = true;
      nightH += Math.max(0, Math.min(b, 31) - Math.max(a, 23));
    }
  }
  return { isNight: isNight, nightH: Math.round(nightH * 100) / 100 };
}

/**
 * 台北時區絕對毫秒：dateStr 當日 00:00 起算第 hours 小時
 * hours 可含小數、可 > 24（跨夜班的下班時刻）
 */
function shiftTimeMs(dateStr, hours) {
  var base = Date.parse(String(dateStr) + 'T00:00:00+08:00');
  return isFinite(base) ? base + hours * 3600000 : NaN;
}

/**
 * 日期字串 → 週文件 id（stores/{店}/weeks/{此值}）
 * 必須是 schedule-V2 getWeekDates() 的精準反函式：每週以「週一」起算。
 * ⚠️ 別自己重寫：舊公式把含時間的日期直接套年度週次，每個週六/週日都會算成下一週。
 */
function shiftWeekStr(dateStr) {
  var p = String(dateStr).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // 退到該日所屬的週一
  var yr = d.getFullYear();
  var w1 = function (y) { var a = new Date(y, 0, 1), k = a.getDay(); a.setDate(a.getDate() + (k <= 4 ? 1 - k : 8 - k)); return a; };
  if (d < w1(yr)) yr--; else if (d >= w1(yr + 1)) yr++;
  var w = Math.round((d - w1(yr)) / 604800000) + 1;
  return yr + '-W' + (w < 10 ? '0' + w : w);
}

/** 日期字串 → 班表用的星期名（週一…週日），對應 weeks records 的 day 欄位 */
function shiftDayName(dateStr) {
  var p = String(dateStr).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  return ['週一', '週二', '週三', '週四', '週五', '週六', '週日'][(d.getDay() + 6) % 7];
}

/** 日期字串位移 n 天 → YYYY-MM-DD */
function shiftDateAdd(dateStr, n) {
  var p = String(dateStr).split('-');
  var d = new Date(+p[0], +p[1] - 1, +p[2]);
  d.setDate(d.getDate() + n);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/**
 * ===== 打卡判定規則（2026-08-28 集中化）=====
 *
 * ⚠️ 為什麼要集中：這兩條規則原本散在 7 處（配對視窗）與 4 處（遲到採計），
 *    每次改都要靠「記得還有哪幾處」。半點班那次已經示範過代價——同一條正則寫在 11 個地方，
 *    改漏一處就讓整條打卡鏈失效。記憶裡出現「N 處必須一致」就等於登記了一個未來的 bug。
 *
 * ⚠️ 後端 functions/index.js 有一份同語意副本（Node 不吃這支檔）。
 *    `node tools/check-clock-rules.js` 會對拍兩份是否等價，改任一邊都要跑。
 *
 * 註：本檔規定「只有 function 宣告、沒有頂層 const」，所以視窗常數用函式回傳而非 const。
 */

/** 打卡配對視窗（毫秒）—— 全系統唯一定義處 */
function punchWindowMs() {
  return {
    inBefore: 1 * 3600000,   // 上班：排定開始前 1 小時
    inAfter: 4 * 3600000,    // 上班：排定開始後 4 小時
    outBefore: 4 * 3600000,  // 下班：排定結束前 4 小時
    // 下班後 3 小時（2026-08-17 由 +1h 放寬）：人常收完店走到門口才想到打卡，
    // 超過就配不到班、被記成「到場」不計工時，還得走補登。
    outAfter: 3 * 3600000,
  };
}

/**
 * 從候選班段挑出這筆打卡該歸屬的班（取視窗內最接近的一段）
 * @param {Array<{shift:string,shiftDate:string,startMs:number,endMs:number}>} cands
 * @param {number} punchMs 打卡時間（絕對毫秒）
 * @param {string} type '上班' | '下班'
 * @returns {object|null} 命中的候選；null＝落在視窗外（狀態應判「到場」）
 */
function matchPunchShift(cands, punchMs, type) {
  var w = punchWindowMs();
  var isIn = (type === '上班');
  var win = [];
  for (var i = 0; i < (cands || []).length; i++) {
    var c = cands[i];
    var lo = isIn ? c.startMs - w.inBefore : c.endMs - w.outBefore;
    var hi = isIn ? c.startMs + w.inAfter : c.endMs + w.outAfter;
    if (punchMs >= lo && punchMs <= hi) win.push(c);
  }
  if (!win.length) return null;
  win.sort(function (a, b) {
    var ka = isIn ? a.startMs : a.endMs;
    var kb = isIn ? b.startMs : b.endMs;
    return Math.abs(punchMs - ka) - Math.abs(punchMs - kb);
  });
  return win[0];
}

/**
 * 遲到分鐘數 —— 採計到分、無條件捨去
 * ⚠️ 不可用 Math.round：畫面顯示的打卡時間是截斷到分（ISO slice(11,16)），
 *    07:00:30 顯示「07:00」卻被 round 成遲到 1 分 → 顯示與判定不一致（2026-08-28 修）。
 *    未滿 01 分 00 秒＝準時。
 */
function lateMinutesOf(punchMs, startMs) {
  if (!isFinite(punchMs) || !isFinite(startMs)) return 0;
  return Math.max(0, Math.floor((punchMs - startMs) / 60000));
}

/** 遲到分鐘 + 門市容許值 → 打卡狀態（容許值內＝「警告」，不列入出勤異常） */
function punchLateStatus(lateMin, tolMin) {
  var tol = (tolMin == null ? 10 : tolMin);
  if (lateMin > tol) return '遲到';
  if (lateMin > 0) return '警告';
  return '正常';
}

/**
 * 某人在某一天「排班在哪一家店」——補登／修改申請表單的門市預設值用。
 *
 * 為什麼需要（2026-09-05 從正式資料挖出來）：補登表單原本預設 atStore||本店，
 * 但支援日那天的班在**別家店**，員工／店長就照預設送錯店。後果有兩個：
 *   ① 缺卡單開在「有排班的那家店」，補登卡卻進了另一家 → 自動註銷配不到，
 *      那張單子永遠掛在未補清單上（8/11、8/19、8/28、9/1 四筆實例）。
 *   ② 工時配對是逐店做的 → 上班卡在 A 店、下班卡在 B 店，兩邊都變成沒配對的孤兒
 *      （例：闆娘 9/1 在美德只剩一張上班卡）。
 *
 * 回傳 [{store, shift, fromPrevDay}]；查不到就回空陣列（呼叫端自行退回舊的預設值）。
 * 需要 window.db（firebase-init.js 已在各頁先載入）。
 */
async function findShiftStoresOn(dateStr, empName, homeStore, stores) {
  if (!dateStr || !empName || !window.db) return [];
  var list = (stores || []).filter(function (s) { return s && s !== '人力支援'; });
  var key = homeStore + '-' + empName;
  var scan = async function (ds, prev) {
    var wk = shiftWeekStr(ds), day = shiftDayName(ds);
    var snaps = await Promise.all(list.map(function (s) {
      return window.db.collection('stores').doc(s).collection('weeks').doc(wk).get()
        .catch(function () { return null; });
    }));
    var out = [];
    snaps.forEach(function (sn, i) {
      if (!sn || !sn.exists) return;
      (sn.data().records || []).forEach(function (r) {
        if (r.day !== day) return;
        if (!parseShiftSegs(r.shift).length) return;   // 排休/指休/特休/補休 不是班
        // ⚠️ 派出店殘留的 loc=支援X 顯示記錄不算：那天真正的班在接收店（靠 supportEmp 認）
        var own = r.name === empName && !String(r.location || '').startsWith('支援');
        var sup = r.supportEmp === key && r.approvalStatus === 'approved';
        if (!own && !sup) return;
        if (prev && !shiftIsOvernight(r.shift)) return; // 前一天只收跨夜班（下班落在今天）
        out.push({ store: list[i], shift: r.shift, fromPrevDay: !!prev });
      });
    });
    return out;
  };
  var hits = await scan(dateStr, false);
  if (hits.length) return hits;
  return await scan(shiftDateAdd(dateStr, -1), true);   // 跨夜班的下班卡屬前一天那個班
}

/**
 * 班的「下班」落在哪天幾點：跨夜班（23-07）的下班是隔天 07:00。
 * @returns {{date:string, time:string, nextDay:boolean}|null}
 * ⚠️ 2026-09-22：待補單預填把 9/17 大夜的下班填成「9/17 07:00」（應為 9/18 07:00）——
 *    某跨店支援的正職 9/16、9/17 兩張缺卡都照預填送出，結果補到的都是前一晚的班、9/17 那晚一直沒補。
 */
function shiftOutAt(dateStr, shiftStr) {
  var sp = shiftSpan(shiftStr);
  if (!sp) return null;
  var add = Math.floor(sp.endH / 24), h = sp.endH - add * 24;
  var hh = Math.floor(h), mm = Math.round((h - hh) * 60);
  return { date: shiftDateAdd(dateStr, add), time: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'), nextDay: add > 0 };
}

/**
 * 補登卡屬於哪一班（員工送出、店長審核共用；原本只在 attendance-page.js）。
 * 視窗與 clockPunch 一致（punchWindowMs）；跨夜班的下班卡落在隔天，所以候選含前後一天。
 * @returns {Promise<{shift:string, shiftDate:string, startMs:number|null}>} shift 空字串＝這個時間沒有對應的班
 */
async function matchSchedShift(store, empName, homeStore, dateStr, hhmm, punchType) {
  var punchMs = Date.parse(dateStr + 'T' + hhmm + ':00+08:00');
  if (!isFinite(punchMs)) return { shift: '', shiftDate: dateStr, startMs: null };
  var cand = [];
  for (var off = -1; off <= 1; off++) {
    var dss = shiftDateAdd(dateStr, off), wd = null;
    try { wd = await window.db.collection('stores').doc(store).collection('weeks').doc(shiftWeekStr(dss)).get(); } catch (e) { continue; }
    if (!wd || !wd.exists) continue;
    var dn = shiftDayName(dss);
    (wd.data().records || []).forEach(function (r) {
      if (r.day !== dn) return;
      var mine = (r.name === empName) || (r.supportEmp === (homeStore || store) + '-' + empName && r.approvalStatus === 'approved');
      if (!mine) return;
      parseShiftSegs(r.shift).forEach(function (g) {
        var startMs = shiftTimeMs(dss, g.startH);
        if (!isFinite(startMs)) return;
        cand.push({ shift: r.shift, shiftDate: dss, startMs: startMs, endMs: startMs + g.durH * 3600000 });
      });
    });
  }
  var hit = matchPunchShift(cand, punchMs, punchType);
  return hit ? { shift: hit.shift, shiftDate: hit.shiftDate, startMs: hit.startMs } : { shift: '', shiftDate: dateStr, startMs: null };
}

// ===== 劃休「不能上的時段」（leaveRequests.shift）=====
// 舊資料：'full'（或空）＝整天、'morning'＝早班、'evening'＝晚班。
// 2026-12-07 起加「夜班」、可以複選：用 + 連，例 'evening+night'（晚夜都不能上）。三段都選＝整天（存 'full'）。
// 時段定義（排班軸從 7:00 起，凌晨算 24 點以後）：早班＝15:00 前、晚班＝15:00～23:00、夜班＝23:00 以後（大夜）。
// ⚠️ 以前沒有夜班選項，「晚班不能上」會連 23-07 一起擋；現在晚班只到 23:00，大夜要另外勾夜班。
var LEAVE_PARTS = ['morning', 'evening', 'night'];
var LEAVE_PART_NAME = { morning: '早班', evening: '晚班', night: '夜班' };
/** 回傳不能上的時段陣列（依 早→晚→夜 排好）；整天回 [] */
function leavePartsOf(shift) {
  if (!shift || shift === 'full') return [];
  var p = String(shift).split('+');
  var out = LEAVE_PARTS.filter(function (x) { return p.indexOf(x) >= 0; });
  return out.length === LEAVE_PARTS.length ? [] : out;
}
/** 時段陣列 → 存檔字串；空或全選＝'full' */
function leavePartsKey(parts) {
  var p = LEAVE_PARTS.filter(function (x) { return (parts || []).indexOf(x) >= 0; });
  return (p.length === 0 || p.length === LEAVE_PARTS.length) ? 'full' : p.join('+');
}
/** 顯示文字：short＝'早'／'晚＋夜'（整天回 ''）；否則 '早班＋晚班'／'整天' */
function leavePartsText(shift, short) {
  var p = leavePartsOf(shift);
  if (!p.length) return short ? '' : '整天';
  return p.map(function (x) { return short ? LEAVE_PART_NAME[x].charAt(0) : LEAVE_PART_NAME[x]; }).join('＋');
}
/** 這個班（排班軸時間 s～e，凌晨 +24）會不會碰到劃休不能上的時段 */
function leavePartsBlockShift(shift, s, e) {
  var p = leavePartsOf(shift);
  if (!p.length) return true;
  return (p.indexOf('morning') >= 0 && s < 15)
    || (p.indexOf('evening') >= 0 && s < 23 && e > 15)
    || (p.indexOf('night') >= 0 && e > 23);
}
/** 排班軸上某個時刻 h（7～31）是不是在劃休不能上的時段 */
function leavePartsBlockHour(shift, h) {
  var p = leavePartsOf(shift);
  if (!p.length) return true;
  return (p.indexOf('morning') >= 0 && h < 15)
    || (p.indexOf('evening') >= 0 && h >= 15 && h < 23)
    || (p.indexOf('night') >= 0 && h >= 23);
}

/**
 * 這個人到 onDate（YYYY-MM-DD，預設今天）是不是已經離職／調走了（2026-12-30）
 * ⚠️ 登記離職的當下 status 就會變「離職」，但離職日可能還沒到（預先登記下個月離職）→ 不能只看 status，
 *    否則人還在上班就從名單、通知裡消失。離職日＝第一天不上班，當天起才算離開；沒填日期的照舊當已離開。
 * 後端同語意的一份在 functions/common.js，改這裡要一併改那邊。
 */
function empGone(e, onDate) {
  if (!e || (e.status !== '離職' && e.status !== '調走')) return false;
  var eff = e.status === '離職' ? e.retireDate : e.transferDate;
  var d = onDate || new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return !eff || d >= eff;
}

/**
 * 國定假日單次特例（使用者 2026-12-31）：聯鑫門市 2027 元旦，改成「12/31 晚班、夜班」與「1/1 早班」算國定假日上班
 * （工讀整班加給、正職與店長補休），1/1 晚班、夜班不算。看班上在哪家店；其他店照一般規則。
 * functions/schedule.js 有同語意的一份，兩份要一致（tools/check/holiday-hours-check.js 會比）。
 */
function holShiftException(date) {
  return date === '2027-01-01' ? { store: '聯鑫', prev: '2026-12-31', splitH: 15 } : null;
}
/** 排在 workDate 的這個班，算不算國定假日 holDate 上班（正職補休用；shift 已確定是上班） */
function holShiftCounts(holDate, store, workDate, shift) {
  var x = holShiftException(holDate);
  if (!x || x.store !== store) return workDate === holDate;
  var sp = shiftSpan(shift);
  if (!sp) return workDate === holDate;
  return (workDate === x.prev && sp.startH >= x.splitH) || (workDate === holDate && sp.startH < x.splitH);
}
