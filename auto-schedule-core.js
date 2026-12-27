/**
 * 自動排班核心 —— 設定資料模型、歷史推算（第 1 步），之後的草稿產生器（第 2 步）也放這裡。
 *
 * 設定存在 stores/{store}/config/autoSchedule：
 *   demand : { 週一: [{s:7, e:15, n:2}, …], …週日 }
 *            各時段需要幾個人。s/e 是「小時」，0.5 為單位；一天的軸從 07:00 到隔天 07:00，
 *            所以 s/e 落在 7～31 之間（23:00～隔天 07:00 存成 {s:23, e:31}）。
 *            可選 min＝最少人數（沒寫＝n）：人數在 min～n 之間只提醒、不開待補；少於 min 才開 🆘 待補。
 *              例：美德平日 7-8 點 n:2 min:1（偶爾一人可以），週一 n:2（盡量不要一人）。
 *            ⚠️ 不存「班別組合」：週六工讀排 8-15 還是 16-23 要看正職上哪班，組合寫死就表達不了。
 *   seasons: { summer:{from:'07-01', to:'08-31'}, winter:{from:'01-20', to:'02-20'} }  每年重複的 MM-DD
 *   staff  : { 員工名: { auto:true, term:['18-23',…], vacation:['15-23',…], note:'' } }
 *            term＝學期中、vacation＝寒暑假可上的班別，第一個＝主力。auto=false＝不自動排、由店長手動排（如楷岳）。
 *            maxDays / maxHours＝每週最多幾天／幾小時（null＝不限；正職另有 40 小時上限）。正職草稿不會超過；
 *              工讀只有「不超過就得開待補」時才會超過（本店人優先於待補，使用者 2026-10-21），預覽會提醒。
 *            termDays / vacationDays＝逐日例外：{ 週二:'off', 週三:['15-23'] }
 *              'off'＝那天不能上；陣列＝那天只能上這些班；沒寫的日子照整季的 term / vacation。
 *              （學生每學期課表不同，例：某工讀（學生）這學期週二、四不能上，週三只能 15-23）
 *
 * 依賴 shift-utils.js（parseShiftSegs / shiftWeekStr / shiftDateAdd），班別文法只認那一份。
 * 本檔只有 function 宣告、沒有頂層 const/let —— 任何頁面掛上來都不會撞名。
 */

function asDayNames() { return ['週一', '週二', '週三', '週四', '週五', '週六', '週日']; }
function asOffShifts() { return ['排休', '指休', '特休', '補休']; }
/** 一天的軸：07:00 → 隔天 07:00，0.5 小時一格共 48 格 */
function asAxisStart() { return 7; }
function asSlots() { return 48; }

function asDefaultConfig() {
  var demand = {};
  asDayNames().forEach(function (d) { demand[d] = []; });
  return {
    version: 1,
    demand: demand,
    seasons: { summer: { from: '07-01', to: '08-31' }, winter: { from: '01-20', to: '02-20' } },
    staff: {}
  };
}

/** 班別字串正規化：'07-15' → '7-15'、'23-07' → '23-7'；非時間班別回 ''。 */
function asNormShift(s) {
  var segs = parseShiftSegs(s);
  if (!segs.length) return '';
  return segs.map(function (g) {
    // 16-0 收在午夜，照店裡寫法存 '16-0'；但 7-24 這種長時段（正職寫的可上範圍）保留 24，存成 '7-0' 會看不懂
    var e = g.endH > 24 || (g.endH === 24 && g.durH < 12) ? g.endH - 24 : g.endH;
    return asFmtNum(g.startH) + '-' + asFmtNum(e);
  }).join(',');
}
function asFmtNum(h) { return String(Math.round(h * 100) / 100); }

/** 軸上的小時 → 顯示文字：7 → '07:00'、23.5 → '23:30'、31 → '隔天 07:00' */
function asHourLabel(h) {
  var next = h >= 24;
  var x = next ? h - 24 : h;
  var hh = Math.floor(x), mm = Math.round((x - hh) * 60);
  return (next && h > 24 ? '隔天 ' : '') + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

/** 週次 → 該週週一 'YYYY-MM-DD'（shiftWeekStr 的反函式；以 ISO 規則，與 schedule 的 week1MondayOf 同一套） */
function asWeekMonday(weekStr) {
  var p = String(weekStr).split('-W');
  var yr = +p[0], wk = +p[1];
  var a = new Date(yr, 0, 1), k = a.getDay();
  a.setDate(a.getDate() + (k <= 4 ? 1 - k : 8 - k) + (wk - 1) * 7);
  return a.getFullYear() + '-' + String(a.getMonth() + 1).padStart(2, '0') + '-' + String(a.getDate()).padStart(2, '0');
}
function asRecordDate(weekStr, dayName) {
  var i = asDayNames().indexOf(dayName);
  return i < 0 ? '' : shiftDateAdd(asWeekMonday(weekStr), i);
}

/** 寒暑假分季開關：先關閉（設定頁與草稿都只用「學期中」那一份可上班別） */
function asSeasonsEnabled() { return false; }

/** 某日期屬於學期中('term')還是寒暑假('vacation')。範圍可跨年（例 12-25～02-20）。 */
function asSeasonOf(dateStr, seasons) {
  // 寒暑假功能先全面隱藏（使用者 2026-09-22，含美德）：一律當學期中。設定裡的寒暑假資料保留，之後開啟再用
  if (!asSeasonsEnabled()) return 'term';
  var md = String(dateStr).slice(5);
  var s = seasons || {};
  var inRange = function (r) {
    if (!r || !r.from || !r.to) return false;
    return r.from <= r.to ? (md >= r.from && md <= r.to) : (md >= r.from || md <= r.to);
  };
  return (inRange(s.summer) || inRange(s.winter)) ? 'vacation' : 'term';
}

/**
 * 班別 → 當天軸上佔用的格子索引（0～47）。
 * 早於 07:00 開始的班（例 0-8）屬於前一晚的大夜，推到軸的尾端；超出軸的部分截掉。
 */
function asShiftSlots(shiftStr) {
  var out = [];
  parseShiftSegs(shiftStr).forEach(function (g) {
    var s = g.startH, e = g.endH;
    if (s < asAxisStart()) { s += 24; e += 24; }
    for (var h = s; h < e; h += 0.5) {
      var i = Math.round((h - asAxisStart()) * 2);
      if (i >= 0 && i < asSlots()) out.push(i);
    }
  });
  return out;
}

/**
 * 班別延伸到「隔天軸」的格子：23-8 這種大夜在隔天 07:00～08:00 仍在場，
 * 軸在 07:00 切日，這一段要算給隔天（否則隔天 7-8 點會少算一人——2026-09-22 踩到）。
 */
function asShiftSpillSlots(shiftStr) {
  var out = [];
  parseShiftSegs(shiftStr).forEach(function (g) {
    var s = g.startH, e = g.endH;
    if (s < asAxisStart()) { s += 24; e += 24; }
    var end = asAxisStart() + 24;
    for (var h = Math.max(s, end); h < e; h += 0.5) {
      var i = Math.round((h - end) * 2);
      if (i >= 0 && i < asSlots()) out.push(i);
    }
  });
  return out;
}

/** 需求時段 [{s,e,n}] → 48 格人數陣列 */
function asDemandToSlots(bands) {
  return asDemandSlots(bands).n; // 重疊相加（見 asDemandSlots）
}
/** 48 格人數陣列 → 需求時段（相鄰同人數合併；0 人不存） */
function asSlotsToDemand(arr) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var n = arr[i];
    if (!n) continue;
    var h = asAxisStart() + i / 2;
    var last = out[out.length - 1];
    if (last && last.n === n && last.e === h) last.e = h + 0.5;
    else out.push({ s: h, e: h + 0.5, n: n });
  }
  return out;
}

function asIsWorkShift(shift) {
  return !!shift && asOffShifts().indexOf(shift) < 0 && parseShiftSegs(shift).length > 0;
}
/** 支援別店的整日外派格（loc=支援X）是衍生顯示，不算本店人力 */
function asIsHomeRecord(r) {
  return !String((r && r.location) || '').startsWith('支援');
}

/**
 * 一天的需求時段 → 每半小時要幾人 { n:[48], min:[48] }。
 * ⚠️ 時段重疊時「相加」（2026-09-28）：聯鑫把週末班別一行一行填（07-16 一人、08-16 一人、09-17 一人…），
 *    原本取最大值 → 週末中午只算 1 人（實際排 3～4 人），草稿的工讀時數只有實際的四成。
 *    時段沒重疊的店（美德、錦花）相加＝取最大值，結果不變。
 * 產生草稿、設定頁供需檢查、劃休頁人力提醒都用這支，不要各自再算一份。
 */
function asDemandSlots(bands) {
  var n = new Array(asSlots()).fill(0), mn = new Array(asSlots()).fill(0);
  (bands || []).forEach(function (b) {
    var bn = +b.n || 0, bm = b.min == null ? bn : Math.min(+b.min || 0, bn);
    for (var h = b.s; h < b.e; h += 0.5) {
      var i = Math.round((h - asAxisStart()) * 2);
      if (i >= 0 && i < asSlots()) { n[i] += bn; mn[i] += bm; }
    }
  });
  return { n: n, min: mn };
}
/**
 * 草稿採用率（2026-09-28）：套用時記下的草稿格 vs 現在的班表
 * @param cells   { '名字|週X': 草稿填的班 }（stores/{店}/autoScheduleLog/{週}.cells）
 * @param records 該週現在的班表 records
 * @returns { total, kept, changed, swapped, cleared, byName:{名字:{total,kept}} }
 *   kept＝完全相同；changed＝都是上班但班別不同；swapped＝上班↔休假對調；cleared＝格子被清空
 */
// 23-7 與 23-07 是同一班；排休、指休、特休、補休都是休 → 不算被店長改掉（2026-12-27：大夜一直被誤算成有改）
function asShiftKey(x) {
  x = String(x || '').trim();
  var m = x.match(/^(\d+(?:\.5)?)-(\d+(?:\.5)?)$/);
  return m ? (+m[1]) + '-' + (+m[2]) : /休|假/.test(x) ? '休' : x;
}
function asDraftAdoption(cells, records) {
  var now = {};
  (records || []).forEach(function (r) { if (asIsHomeRecord(r)) now[r.name + '|' + r.day] = String(r.shift || '').trim(); });
  var out = { total: 0, kept: 0, changed: 0, swapped: 0, cleared: 0, byName: {} };
  Object.keys(cells || {}).forEach(function (k) {
    var d = String(cells[k] || '').trim(), c = now[k] || '';
    var name = k.split('|')[0];
    var b = out.byName[name] = out.byName[name] || { total: 0, kept: 0 };
    out.total++; b.total++;
    if (asShiftKey(c) === asShiftKey(d)) { out.kept++; b.kept++; }
    else if (!c) out.cleared++;
    else if (asIsWorkShift(c) && asIsWorkShift(d)) out.changed++;
    else out.swapped++;
  });
  return out;
}
/**
 * 學店長的修改（2026-12-27 使用者）：最近 8 次套用裡，草稿排 A、店長「幾乎每次」都改成 B → 建議改排班設定。
 * ⚠️ 一定要看比例，不能只數次數：某正職 7-15→7-16 改過 5 次，但原樣保留 31 次，不是習慣。
 *    也試過把過去班表當偏好加進計分：回測 9 週相同度只有 57%→58%，沒有用，所以不做。
 * 門檻：同一種改法 3 次以上，而且佔這個班的 6 成以上（改成休要 7.5 成，因為設成「不能上」影響比較大）。
 * 當天有劃休（含只休早上／晚上）的格子不看：那是配合劃休的個案，不是習慣（某工讀早班劃休那天才上 16-23；使用者 2026-12-27）。
 * 設定已經改好的不再提；特休、補休是請假，不算修改。
 * @param {Array} logs  autoScheduleLog 文件（{week, cells}）
 * @param {Object} weeks {週: records}
 * @returns [{key, name, day('' ＝每天), from, to('off' ＝那天不能上), n, total, extraH}]
 */
function asLearnFromEdits(logs, weeks, cfg, emps, beforeWeek, leaves) {
  var T = {}, out = [], lv = {};
  (leaves || []).forEach(function (l) { if (l.status !== 'cancelled' && l.status !== 'rejected') lv[l.empName + '|' + l.date] = 1; });
  var role = {}; (emps || []).forEach(function (e) { role[e.name] = e; });
  (logs || []).filter(function (l) { return l && l.week && l.week < beforeWeek && weeks[l.week]; })
    .sort(function (a, b) { return a.week < b.week ? 1 : -1; }).slice(0, 8).forEach(function (l) {
      var now = {}; weeks[l.week].forEach(function (r) { if (asIsHomeRecord(r)) now[r.name + '|' + r.day] = String(r.shift || '').trim(); });
      Object.keys(l.cells || {}).forEach(function (k) {
        var name = k.split('|')[0], day = k.split('|')[1], a = asNormShift(l.cells[k]), f = now[k] || '';
        if (!a || !f || f === '特休' || f === '補休' || lv[name + '|' + asRecordDate(l.week, day)]) return;
        var b = asNormShift(f) || (asShiftKey(f) === '休' ? 'off' : ''); if (!b) return;
        var st = (cfg.staff || {})[name]; if (!st || !st.auto || !role[name]) return;
        var own = Array.isArray((st.termDays || {})[day]) && st.termDays[day].length ? day : ''; // 那天有單獨設定 → 分開看
        var add = function (key, d, to) { var x = T[key] = T[key] || { name: name, day: d, from: a, total: 0, to: {} }; x.total++; if (to !== a) x.to[to] = (x.to[to] || 0) + 1; };
        if (b !== 'off') add(name + '|' + own + '|' + a, own, b);
        var o = T[name + '|' + day + '|off'] = T[name + '|' + day + '|off'] || { name: name, day: day, from: '', total: 0, to: {} };
        o.total++; if (b === 'off') o.to.off = (o.to.off || 0) + 1;
      });
    });
  Object.keys(T).forEach(function (k) {
    var x = T[k], st = cfg.staff[x.name];
    Object.keys(x.to).forEach(function (b) {
      var n = x.to[b]; if (n < 3 || n / x.total < (b === 'off' ? 0.75 : 0.6)) return;
      var e = role[x.name], pt = e.payAsPartTime || e.role === '工讀', extra = 0;
      if (b === 'off') { if ((st.termDays || {})[x.day] === 'off') return; }
      else {
        var list = (x.day ? (st.termDays || {})[x.day] : st.term) || [], norm = list.map(asNormShift), ia = norm.indexOf(x.from), ib = norm.indexOf(b);
        if (ib >= 0 && (ia < 0 || ib < ia)) return;                       // 已經設好了
        if (ia < 0 && !list.some(function (s) { return asShiftWithin(x.from, s); })) return; // 設定早就不排這個班了
        if (!pt) { extra = shiftTotalHours(b) - shiftTotalHours(x.from); if (shiftTotalHours(b) > 9) return; } // 正職超過 9 小時不自動排
      }
      out.push({ key: x.name + '|' + x.day + '|' + x.from + '|' + b, name: x.name, day: x.day, from: x.from, to: b, n: n, total: x.total, extraH: Math.max(0, extra) });
    });
  });
  return out.sort(function (a, b) { return b.n / b.total - a.n / a.total || b.n - a.n; });
}
/** 把一條建議套到某人的設定（回傳新的設定，不改原本的） */
function asApplyLearn(st, s) {
  var x = JSON.parse(JSON.stringify(st));
  if (s.to === 'off') { x.termDays = x.termDays || {}; x.termDays[s.day] = 'off'; return x; }
  var list = ((s.day ? x.termDays[s.day] : x.term) || []).filter(function (v) { return asNormShift(v) !== s.to; });
  var i = list.map(asNormShift).indexOf(s.from);
  if (i >= 0) list.splice(i, 1, s.to); else list.unshift(s.to);
  if (s.day) x.termDays[s.day] = list; else x.term = list;
  return x;
}

/**
 * 依所有時段的起訖點切成不重疊的段 [{s, e, n, min}]（人數＝重疊的相加）。
 * 時段沒重疊時＝原本那幾段；人數 0 的段不列。
 */
function asDemandSegments(bands) {
  var cut = {};
  (bands || []).forEach(function (b) { cut[b.s] = 1; cut[b.e] = 1; });
  var pts = Object.keys(cut).map(Number).sort(function (a, b) { return a - b; });
  var ds = asDemandSlots(bands), out = [];
  for (var k = 0; k < pts.length - 1; k++) {
    var i = Math.round((pts[k] - asAxisStart()) * 2);
    if (i < 0 || i >= asSlots() || !ds.n[i]) continue;
    out.push({ s: pts[k], e: pts[k + 1], n: ds.n[i], min: ds.min[i] });
  }
  return out;
}

/**
 * 從歷史班表推算設定。
 * @param {Object} weeks   { 'YYYY-Www': records[] }（本店 weeks 文件的 records）
 * @param {Array}  emps    本店在職員工 [{name, role, payAsPartTime, …}]
 * @param {Object} seasons 寒暑假範圍（決定每筆歷史算學期中還是寒暑假）
 * @param {Object} opt     { demandWeeks: 8 } 需求範本只看最近幾週
 * @returns {{demand, staff, stats}}
 */
function asInferFromHistory(weeks, emps, seasons, opt) {
  opt = opt || {};
  var days = asDayNames();
  var weekIds = Object.keys(weeks || {}).sort();

  // ── 需求：最近 N 週，每個星期幾、每半小時的上班人數取中位數（🆘 待補也算——那是店長認為需要的人）──
  var recent = weekIds.slice(-(opt.demandWeeks || 8));
  // 先按日期收集上班的班別（週一要看上週日延過來的大夜，所以不能只在同一週裡找）
  var byDate = {};
  weekIds.forEach(function (w) {
    (weeks[w] || []).forEach(function (r) {
      if (!asIsHomeRecord(r) || !asIsWorkShift(r.shift)) return;
      var dt = asRecordDate(w, r.day);
      if (dt) (byDate[dt] = byDate[dt] || []).push(r.shift);
    });
  });
  var demand = {};
  days.forEach(function (d, di) {
    var perWeek = recent.map(function (w) {
      var arr = new Array(asSlots()).fill(0);
      var dt = shiftDateAdd(asWeekMonday(w), di);
      (byDate[dt] || []).forEach(function (sh) { asShiftSlots(sh).forEach(function (i) { arr[i]++; }); });
      (byDate[shiftDateAdd(dt, -1)] || []).forEach(function (sh) { asShiftSpillSlots(sh).forEach(function (i) { arr[i]++; }); });
      return arr;
    }).filter(function (arr) { return arr.some(function (x) { return x > 0; }); }); // 還沒排的週不算
    var med = new Array(asSlots()).fill(0);
    for (var i = 0; i < asSlots(); i++) {
      var v = perWeek.map(function (a) { return a[i]; }).sort(function (a, b) { return a - b; });
      med[i] = v.length ? v[Math.floor((v.length - 1) / 2)] : 0; // 偶數取偏低的中位數：寧可少估，待補會補上
    }
    demand[d] = asSlotsToDemand(med);
  });

  // ── 人員：依季節分開統計常上的班別 ──
  var staff = {}, stats = {};
  (emps || []).forEach(function (e) {
    var cnt = { term: {}, vacation: {} }, tot = { term: 0, vacation: 0 };
    var hours = 0, recentWeeks = weekIds.slice(-12);
    weekIds.forEach(function (w) {
      (weeks[w] || []).forEach(function (r) {
        if (r.name !== e.name || !asIsHomeRecord(r) || !asIsWorkShift(r.shift)) return;
        var sh = asNormShift(r.shift);
        var season = asSeasonOf(asRecordDate(w, r.day), seasons);
        cnt[season][sh] = (cnt[season][sh] || 0) + 1;
        tot[season]++;
        if (recentWeeks.indexOf(w) >= 0) hours += shiftTotalHours(r.shift);
      });
    });
    var pick = function (season) {
      var c = cnt[season];
      return Object.keys(c)
        .filter(function (k) { return c[k] >= 5 || c[k] / tot[season] >= 0.1; }) // 偶爾代幾次班的不算
        .sort(function (a, b) { return c[b] - c[a]; });
    };
    var term = pick('term'), vac = pick('vacation');
    if (!term.length) term = vac.slice();   // 某一季沒有歷史 → 先沿用另一季，請店長修
    if (!vac.length) vac = term.slice();
    // 預設都自動排（使用者 2026-09-22：店長、加盟主也自動；手動的人由設定頁的開關個別關掉，如楷岳）
    staff[e.name] = { auto: true, term: term, vacation: vac, note: '' };
    stats[e.name] = {
      termCount: cnt.term, vacCount: cnt.vacation,
      weeklyHours: recentWeeks.length ? Math.round(hours / recentWeeks.length * 10) / 10 : 0
    };
  });

  return { demand: demand, staff: staff, stats: stats };
}

/**
 * 某人某天可上的班別（已套用季節與逐日例外）。回 [] ＝那天不能排。
 * @param {Object} st      staff[名] 設定
 * @param {string} dateStr 'YYYY-MM-DD'
 */
function asAvailableShifts(st, dateStr, seasons) {
  if (!st || !st.auto) return [];
  var season = asSeasonOf(dateStr, seasons);
  var ex = (st[season + 'Days'] || {})[shiftDayName(dateStr)];
  if (ex === 'off') return [];
  if (Array.isArray(ex) && ex.length) return ex.slice();
  return (st[season] || []).slice();
}

/* ════════════════════════════════════════════════════════════════════════════
 * 第 2 步：草稿產生器 asGenerateDraft
 *
 * 做法：把這週「空白格」的每個選項（排休、各可上班別）交給區域搜尋，
 *       最小化一個「成本」——缺人、法規、正職休假配額、工讀薪資……都換算成分數。
 *       不用 LLM：硬規則（11 小時間隔、七休一）必須保證不違反。
 *
 * 規則來源（2026-09-22 與使用者定案，見 memory project_auto_schedule）：
 *  - 店長已排的格子、手動排的人（auto=false，如楷岳）、🆘 待補都不動，只算進人力
 *  - 劃休（leaveRequests 未取消）一定照給：整天→指休；半天→那段不排
 *  - 正職：只排清單上的完整班別；以 40h 為主、不自動排加班（>8h/天或 >40h/週重罰）；
 *          當月應休＝該月六日數（只算排休/指休），平均攤到各週，跨月週按天數拆算；
 *          盡量不連上第 6 天；不要連續兩週都排連休（只看排休）；最後讓平日／假日休假輪流
 *  - 工讀：可排落在「單一」可上班別時間內的較短班（不延長、不合併），長度不限；
 *          每月盡量 ≤ 1.8 萬（按月份進度攤）；先顧成本、再讓時數接近
 *  - 補不到「最少人數」的時段 → 開該段 🆘 待補；介於最少與目標之間只提醒
 * ════════════════════════════════════════════════════════════════════════════ */

/** 班別 a 是否完全落在 b 的時間內（都用單段班判斷；兩頭班不拿來縮短） */
function asShiftWithin(a, b) {
  var sa = parseShiftSegs(a), sb = parseShiftSegs(b);
  if (sa.length !== 1 || sb.length !== 1) return a === b;
  var x = sa[0], y = sb[0];
  var xs = x.startH < asAxisStart() ? x.startH + 24 : x.startH, xe = xs + x.durH;
  var ys = y.startH < asAxisStart() ? y.startH + 24 : y.startH, ye = ys + y.durH;
  return xs >= ys && xe <= ye;
}

/** 軸上 [s,e) → 班別字串（31 → 7） */
function asRangeToShift(s, e) {
  var f = function (h) { return asFmtNum(h >= 24 ? h - 24 : h); };
  return f(s) + '-' + f(e);
}

/** 簡單可重現的亂數（同一份輸入每次排出一樣的草稿） */
function asRng(seed) {
  var x = seed >>> 0 || 1;
  return function () { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}

/**
 * @param {Object} inp
 *   weekStr   'YYYY-Www'
 *   cfg       autoSchedule 設定
 *   emps      [{name, role, payAsPartTime, wage, base}]  本店在職（role 用計薪身分判斷正職/工讀）
 *   weeks     { weekStr: records[] } 本店：本週、上週、以及本週涵蓋月份的所有週
 *   leaves    leaveRequests [{date, empName, type, shift, status}]
 *   holidays  國定假日 { 'YYYY-MM-DD': 名稱 }：工讀那天上班多算國定假日加給，草稿會優先排正職
 *   away      已核准的跨店支援 [{name, di, shift, store}]：那天去別店，本店不排；工時仍算進這個人（週工時、間隔、連上天數）
 *   catalog   門市可用班別（已正規化）
 *   opt       { restarts, seed, capMonthly }
 * @returns {{cells, gaps, soft, notes, perEmp, cost}}
 */
function asGenerateDraft(inp) {
  var opt = inp.opt || {};
  var isW = null, hrs = null, spanOf = null, slotsOf = null, spillOf = null; // 快取函式，下面建立
  var cfg = inp.cfg, days = asDayNames(), week = inp.weekStr;
  var mon = asWeekMonday(week);
  var dates = days.map(function (_, i) { return shiftDateAdd(mon, i); });
  var prevWeek = shiftWeekStr(shiftDateAdd(mon, -7));
  var weeks = inp.weeks || {};
  var cur = weeks[week] || [];
  var CAP = opt.capMonthly || 18000;
  var OFF = asOffShifts();
  var isOffShift = function (s) { return OFF.indexOf(s) >= 0; };
  var notes = [];

  // ── 人員 ──
  var staffCfg = cfg.staff || {};
  var P = []; // 草稿要排的人
  var manualNames = {};
  (inp.emps || []).forEach(function (e) {
    var st = staffCfg[e.name];
    if (!st || !st.auto) { manualNames[e.name] = true; return; }
    // 還沒到職／已經離職的日子不排（回測時幾位正職、工讀被排進到職前的週；實際上新人到職週也會錯）
    var from = e.startDate || '', to = e.departDate || '';
    if ((from && from > dates[6]) || (to && to < dates[0])) return;
    var partTime = e.payAsPartTime || e.role === '工讀';
    P.push({ name: e.name, pt: partTime, wage: +e.wage || 0, base: +e.base || 0, st: st, from: from, to: to });
  });

  // ── 本週現況：店長已排的格子鎖住 ──
  var locked = {}; // name|dayIdx → shift
  var fixedWork = []; // 不歸草稿管的上班（手動排的人、🆘、已鎖格） [{dayIdx, shift}]
  cur.forEach(function (r) {
    var di = days.indexOf(r.day);
    if (di < 0 || !asIsHomeRecord(r)) return;
    var sh = String(r.shift || '').trim();
    if (!sh) return;
    locked[r.name + '|' + di] = sh;
  });
  Object.keys(locked).forEach(function (k) {
    var p = k.split('|'), sh = locked[k];
    if (asIsWorkShift(sh)) fixedWork.push({ name: p[0], di: +p[1], shift: sh });
  });

  // ── 已核准的跨店支援（那天人在別店）──
  var awayBy = {};
  (inp.away || []).forEach(function (a) { if (asIsWorkShift(a.shift)) awayBy[a.name + '|' + a.di] = a; });

  // 其他週的跨店支援 [{week, name, day, shift, actualHours}]：那天本店格的「排休」只是佔位，換成支援班再算
  var pastAwayBy = {};
  (inp.pastAway || []).forEach(function (a) { if (asIsWorkShift(a.shift)) (pastAwayBy[a.week] = pastAwayBy[a.week] || {})[a.name + '|' + a.day] = a; });
  var personRecs = function (w) {
    var aw = pastAwayBy[w]; if (!aw) return weeks[w] || [];
    return Object.keys(aw).map(function (k) { return aw[k]; }).concat((weeks[w] || []).filter(function (r) { return !aw[r.name + '|' + r.day] || asIsWorkShift(r.shift); }));
  };

  // ── 劃休 ──
  var leaveBy = {}; // name|date → {full, parts:[早/晚/夜], comp}（時段可複選、含夜班，2026-12-07；判斷見 shift-utils.js leaveParts*）
  (inp.leaves || []).forEach(function (l) {
    if (l.status === 'cancelled' || l.status === 'rejected') return;
    var k = l.empName + '|' + l.date;
    var o = leaveBy[k] = leaveBy[k] || { parts: [] };
    if (l.type === 'comp') { o.comp = true; return; }
    var p = leavePartsOf(l.shift);
    if (!p.length) o.full = true; else p.forEach(function (x) { if (o.parts.indexOf(x) < 0) o.parts.push(x); });
    if (leavePartsKey(o.parts) === 'full') o.full = true;
  });

  // ── 上週尾巴（連續上班天數、11 小時間隔、延到週一早上的大夜）──
  var prevRecs = weeks[prevWeek] || [];
  var prevByName = {}; // name → [{di, shift}] 上週
  personRecs(prevWeek).forEach(function (r) {
    var di = days.indexOf(r.day);
    if (di < 0 || !asIsHomeRecord(r)) return;
    (prevByName[r.name] = prevByName[r.name] || []).push({ di: di, shift: String(r.shift || '').trim() });
  });
  var prevSundayWork = prevRecs.filter(function (r) { return r.day === '週日' && asIsHomeRecord(r) && asIsWorkShift(r.shift); })
    .map(function (r) { return r.shift; });

  // ── 月份資料：每個人在各月份「本週之前」的上班時數、排休數 ──
  // ⚠️ 只看本週之前：店長若已先排好後面幾週，那些休假不能拿來扣本週的應休（回測時正職被排成 6 天 48h 就是這樣）
  var monthsOfWeek = [];
  dates.forEach(function (d) { var m = d.slice(0, 7); if (monthsOfWeek.indexOf(m) < 0) monthsOfWeek.push(m); });
  var monthStat = {}; // name|ym → {hours, offs, wkOffs, weOffs}
  // 國定假日放假另外算，不當成例休（同薪資頁；使用者 2026-12-28）。國調過的人：原本那天變一般日子、調過去那天才是國定假日
  var swapBy = {};
  Object.keys(weeks).forEach(function (w) {
    (weeks[w] || []).forEach(function (r) {
      if (!r.holSwap || (r.shift !== '排休' && r.shift !== '指休')) return;
      var to = asRecordDate(w, r.day), o = swapBy[r.name] = swapBy[r.name] || {};
      if (to && to.slice(0, 7) === String(r.holSwap).slice(0, 7)) { o[r.holSwap] = false; o[to] = true; }
    });
  });
  var isHolFor = function (n, d) { var o = swapBy[n]; return o && o[d] !== undefined ? o[d] : !!(inp.holidays || {})[d]; };
  var ms = function (n, m) { var k = n + '|' + m; return monthStat[k] = monthStat[k] || { hours: 0, offs: 0, weOffs: 0, wdOffs: 0 }; };
  Object.keys(weeks).forEach(function (w) {
    if (w === week) return;
    personRecs(w).forEach(function (r) {
      var dt = asRecordDate(w, r.day);
      if (!dt || dt >= mon || monthsOfWeek.indexOf(dt.slice(0, 7)) < 0 || !asIsHomeRecord(r)) return;
      var o = ms(r.name, dt.slice(0, 7)), sh = String(r.shift || '').trim();
      if ((sh === '排休' || sh === '指休') && isHolFor(r.name, dt)) return;
      if (sh === '排休' || sh === '指休' || r.isHourly === true) {
        o.offs++;
        var wd = new Date(dt + 'T00:00:00').getDay();
        if (wd === 0 || wd === 6) o.weOffs++; else o.wdOffs++;
      } else if (asIsWorkShift(sh)) o.hours += parseFloat(r.actualHours) || shiftTotalHours(sh);
    });
  });
  // 本週之後、同月份的劃休：一定會休，先從應休額度扣掉
  var futureLeaveOffs = {}; // name|ym → n
  Object.keys(leaveBy).forEach(function (k) {
    var p = k.split('|'), dt = p[1];
    if (!leaveBy[k].full || isHolFor(p[0], dt) || dt <= dates[6] || monthsOfWeek.indexOf(dt.slice(0, 7)) < 0) return;
    futureLeaveOffs[p[0] + '|' + dt.slice(0, 7)] = (futureLeaveOffs[p[0] + '|' + dt.slice(0, 7)] || 0) + 1;
  });
  var daysInMonth = function (ym) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7); return new Date(y, m, 0).getDate(); };
  var weekendsIn = function (ym) {
    var n = 0, dm = daysInMonth(ym);
    for (var d = 1; d <= dm; d++) { var wd = new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, d).getDay(); if (wd === 0 || wd === 6) n++; }
    return n;
  };

  // ── 每個人每格的選項 ──
  var catalog = (inp.catalog || []).filter(function (s) { return parseShiftSegs(s).length === 1; });
  P.forEach(function (p) {
    p.cells = [];      // 7 格：{fixed:shift} 或 {opts:[...]}
    p.offTarget = 0;   // 正職：本週該休幾天（排休+指休）
    for (var di = 0; di < 7; di++) {
      var dt = dates[di], key = p.name + '|' + di;
      if (locked[key] != null) { p.cells.push({ fixed: locked[key] }); continue; }
      var aw = awayBy[key];
      if (aw) { p.cells.push({ fixed: aw.shift, away: aw.store, why: '支援' + aw.store }); continue; } // 使用者 2026-09-22：已核准支援的那天不排本店
      if ((p.from && dt < p.from) || (p.to && dt > p.to)) { p.cells.push({ fixed: '未在職', why: '未在職' }); continue; } // 標記值：不是班別也不算休假
      var lv = leaveBy[p.name + '|' + dt] || {};
      if (lv.full) { p.cells.push({ fixed: '指休', why: '劃休' }); continue; }
      if (lv.comp) { p.cells.push({ fixed: '補休', why: '申請補休' }); continue; }
      var avail = asAvailableShifts(p.st, dt, cfg.seasons);
      var opts = [];
      var add = function (s, pen, listed) {
        s = asNormShift(s); if (!s) return;
        for (var i = 0; i < opts.length; i++) if (opts[i].s === s) { opts[i].pen = Math.min(opts[i].pen, pen); opts[i].listed = opts[i].listed || !!listed; return; }
        opts.push({ s: s, pen: pen, listed: !!listed, h: shiftTotalHours(s), slots: asShiftSlots(s), spill: asShiftSpillSlots(s), span: shiftSpan(s) });
      };
      avail.forEach(function (s, i) {
        var dur = shiftTotalHours(s);
        if (!p.pt) {
          // 正職：完整班別。清單寫的是時間範圍（例：某正職週末寫 7-23）→ 取範圍內 8～9 小時的門市班別
          if (dur <= 9) add(s, i === 0 ? 0 : 20, true); // listed：清單明寫的 9 小時班（如某正職（大夜） 23-8）可以多 1 小時
          else catalog.forEach(function (c) { var h = shiftTotalHours(c); if (h >= 8 && h <= 9 && asShiftWithin(c, s)) add(c, 20); });
        } else {
          add(s, i === 0 ? 0 : 20); // 清單原班別，★ 主力最優先
          catalog.forEach(function (c) { if (c !== asNormShift(s) && asShiftWithin(c, s)) add(c, 40); }); // 範圍內的較短班
        }
      });
      // 部分時段劃休：碰到不能上的時段（早＝15:00 前、晚＝15～23、夜＝23 以後）的班都不排
      //   （某工讀早上劃休只能上 16-23 是他個人的情況，使用者定案由店長手動調整，不做成通用規則）
      if (lv.parts && lv.parts.length) opts = opts.filter(function (o) {
        var s = o.span.startH < asAxisStart() ? o.span.startH + 24 : o.span.startH, e = s + o.h;
        return !leavePartsBlockShift(leavePartsKey(lv.parts), s, e);
      });
      p.cells.push({ opts: opts, date: dt });
    }
    // 正職本週應休天數：當月應休（六日數）扣掉其他週已休的，按剩餘天數攤給本週
    if (!p.pt) {
      var target = 0;
      monthsOfWeek.forEach(function (m) {
        var o = ms(p.name, m);
        var q = weekendsIn(m) - o.offs - (futureLeaveOffs[p.name + '|' + m] || 0);
        var inWeek = dates.filter(function (d) { return d.slice(0, 7) === m; });
        var lastDay = m + '-' + String(daysInMonth(m)).padStart(2, '0');
        // 本週在該月的第一天到月底，還沒排的天數（未來週的格子都還沒排才算）
        var left = 0, dd = inWeek[0];
        while (dd <= lastDay) { left++; dd = shiftDateAdd(dd, 1); }
        left -= (futureLeaveOffs[p.name + '|' + m] || 0);
        // 一個月在這週只有幾天，就最多休幾天（例：8/31 只有一天在 8 月，8 月剩 2 天應休也只能休 1 天，其餘由薪資頁應休未休處理）
        target += left > 0 ? Math.min(inWeek.length, Math.max(0, q) * inWeek.length / left) : 0;
      });
      p.offTargetRaw = target;
      // 有國定假日的那週：例休至少 2 天（例假＋休息日，國定假日不能抵）。平常的週照月應休攤，不另外加（使用者 2026-12-28）
      var holWeek = dates.some(function (d) { return !!(inp.holidays || {})[d]; }) && !(p.from && p.from > dates[0]) && !(p.to && p.to < dates[6]);
      p.offTarget = Math.max(holWeek ? 2 : 1, Math.round(target));
    }
  });

  // ── 需求 ──
  var dem = days.map(function (d) { return asDemandSlots((cfg.demand || {})[d] || []); });
  // 固定人力（鎖住的格子，包含草稿人員自己的鎖格）
  var baseCov = days.map(function () { return new Array(asSlots()).fill(0); });
  var addCov = function (cov, di, shift, sign) {
    var sl = slotsOf ? slotsOf(shift) : asShiftSlots(shift), sp = spillOf ? spillOf(shift) : asShiftSpillSlots(shift);
    for (var i = 0; i < sl.length; i++) cov[di][sl[i]] += sign;
    if (di < 6) for (var j = 0; j < sp.length; j++) cov[di + 1][sp[j]] += sign;
  };
  fixedWork.forEach(function (f) { addCov(baseCov, f.di, f.shift, 1); });
  prevSundayWork.forEach(function (sh) { asShiftSpillSlots(sh).forEach(function (i) { baseCov[0][i]++; }); });

  // ── 快取：成本函式會被呼叫上萬次，班別解析、上週資料都先算好（W41 從 6.6 秒降下來）──
  var _mW = {}, _mH = {}, _mSp = {}, _mSl = {}, _mSpill = {};
  isW = function (sh) { return _mW[sh] !== undefined ? _mW[sh] : (_mW[sh] = asIsWorkShift(sh)); };
  hrs = function (sh) { return _mH[sh] !== undefined ? _mH[sh] : (_mH[sh] = shiftTotalHours(sh)); };
  spanOf = function (sh) { return _mSp[sh] !== undefined ? _mSp[sh] : (_mSp[sh] = shiftSpan(sh)); };
  slotsOf = function (sh) { return _mSl[sh] || (_mSl[sh] = asShiftSlots(sh)); };
  spillOf = function (sh) { return _mSpill[sh] || (_mSpill[sh] = asShiftSpillSlots(sh)); };
  P.forEach(function (p) {
    var prev = prevByName[p.name] || [];
    var row = days.map(function (_, k) { var x = prev.filter(function (y) { return y.di === k; })[0]; return x ? x.shift : ''; });
    var run = 0; for (var k = 6; k >= 0; k--) { if (isW(row[k])) run++; else break; }
    var pairIn = false; for (var q = 0; q < 6; q++) if (row[q] === '排休' && row[q + 1] === '排休') pairIn = true;
    var sp = isW(row[6]) ? spanOf(row[6]) : null;
    p.prev = { run: run, lastEnd: sp ? -24 + sp.endH : null, pair: pairIn, sunOff: row[6] === '排休' };
  });

  // ── 狀態：每人 7 格目前選的值（字串；鎖格就是鎖住的值）──
  // 權重（分數≈新台幣）：缺人以每半小時計；ot＝草稿不自動排加班，所以比任何缺人都貴——寧可開待補
  // offDev 比「缺一整班(16 格×1000)」還重：正職應休不拿來換人力，缺人就開待補
  // ptShift＝工讀每多上一班的固定成本（通勤），讓草稿偏好少人、較長的班，不排 14-15 這種碎班
  // capPerDollar：1.8 萬只當「差不多的人選先排工時少的」參考——每小時 196×1＋薪資 208 ≈ 400，永遠比缺人(每小時 600～2000)輕。
  //   使用者定案（2026-09-22）：先以人力排滿為主；工讀本月工時太高由店長人工判斷（先開跨店支援，沒人再換回），草稿只提醒
  // pairOff：正職連續兩週都被排「兩天相連的排休」→ 中間會連上很多天、一直覺得在上班（使用者 2026-09-22）。
  //   只看排休，員工自己劃的指休不算；比缺半小時人力(1000)輕，人力優先
  // gapSeg：每段待補的固定成本；softOT：正職清單明寫的班多 1 小時，加班費以外再加的偏好成本（不輕易用）
  // ptOverH / ptOverDay：工讀超過設定頁每週上限（每小時／每天）。本店人上班優先於待補（使用者 2026-10-21）：
  //   比缺人(每小時 2000＋每段 6000)輕 → 補得到「最少人數」就寧可超過；比「目標人數」(每小時 600)重 → 只是想多一個人不會超過
  var W = { min: 1000, tgt: 300, ot: 100000, offDev: 20000, sixth: 800, rot: 60, capPerDollar: 1, fair: 4, ptShift: 250, pairOff: 900, gapSeg: 6000, softOT: 200, gap2: 1500, gapDay: 12000, ptOverH: 1200, ptOverDay: 3000, crowd: 8000 };
  // keep：重排時每改動一格原本的草稿格扣的分（比缺半小時人力 1000 輕：要補人還是會改，但不會為了小事大洗牌）
  W.keep = 400;
  if (opt.weights) Object.keys(opt.weights).forEach(function (k) { W[k] = opt.weights[k]; }); // 調參／回測用
  var keepMap = opt.keep || {}; // { '名字|dayIdx': 原本的班 }（依最新劃休重排時傳入）
  var holidays = inp.holidays || {}; // { 'YYYY-MM-DD': 名稱 } 國定假日（呼叫端傳入 holidays.js 的 builtinHolidayMap）
  var rng = asRng(opt.seed || 20260922);

  var endAbs = function (di, shift) { var sp = shiftSpan(shift); return sp ? di * 24 + sp.endH : null; };
  var startAbs = function (di, shift) { var sp = shiftSpan(shift); return sp ? di * 24 + sp.startH : null; };

  // crowd：同一天休假的正職不要太多（使用者 2026-12-28）。只罰超過「平均一天幾人休」的部分，越多越重；
  //   特休、補休、劃休、去支援都算不在店裡，但那是固定的，草稿排的休要避開那幾天
  var ftP = []; P.forEach(function (p, pi) { if (!p.pt) ftP.push(pi); });
  function costOf(state, bd) {
    var cost = 0;
    var tag = function (t, v) { if (bd) bd[t] = (bd[t] || 0) + v; return v; };
    var cov = baseCov.map(function (a) { return a.slice(); });
    P.forEach(function (p, pi) {
      for (var di = 0; di < 7; di++) {
        var c = p.cells[di];
        if (c.fixed) continue; // 鎖格已在 baseCov
        var sh = state[pi][di];
        if (isW(sh)) addCov(cov, di, sh, 1);
      }
    });
    // 1) 人力：少於最少重罰、少於目標中罰；每多一段待補再加固定成本（1 小時的 8-9 待補找不到人補，寧可少開幾段）
    for (var di = 0; di < 7; di++) {
      var inGap = false, runs = 0;
      for (var i = 0; i < asSlots(); i++) {
        var have = cov[di][i], d = dem[di];
        // 需求時段交界（人數不同）就算新的一段：18-23 缺 1＋23-7 缺 1 首尾相連，但要兩個人來支援（10/10 實例）
        if (inGap && i > 0 && (d.n[i] !== d.n[i - 1] || d.min[i] !== d.min[i - 1])) inGap = false;
        if (have < d.min[i]) {
          cost += tag('W.min * (d.min[i] ', W.min * (d.min[i] - have));
          if (!inGap) { cost += tag('gapSeg', W.gapSeg); runs++; } inGap = true;
          // 同一時段缺 2 人以上：第 2 格起再加分——兩個支援的人同時在，都不熟門市（使用者 2026-09-22）
          if (d.min[i] - have >= 2) cost += tag('gap2', W.gap2 * (d.min[i] - have - 1));
        }
        else inGap = false;
        if (have < d.n[i]) cost += tag('W.tgt * (d.n[i] - ', W.tgt * (d.n[i] - Math.max(have, d.min[i])));
      }
      // 同一天第 2 段待補起再加分：一天來支援的人越少越好、待補列也越少（使用者 2026-09-22）
      if (runs > 1) cost += tag('gapDay', W.gapDay * (runs - 1));
    }
    // 2) 每個人
    var ptMonthHours = [];
    P.forEach(function (p, pi) {
      var row = state[pi];
      var wkH = 0, wkNormal = 0, offs = 0, overDay = 0;
      var workFlags = [];
      for (var di = 0; di < 7; di++) {
        var sh = row[di], c = p.cells[di];
        var o = c.fixed ? null : c.optMap[sh];
        if (o) cost += tag('o.pen', o.pen);
        if (!c.fixed) { var kv = keepMap[p.name + '|' + di]; if (kv !== undefined && kv !== sh) cost += tag('keep', W.keep); }
        if (isW(sh)) {
          var h = hrs(sh); wkH += h; wkNormal += Math.min(h, 8);
          if (h > 12) cost += tag('1e6', 1e6);                 // 單日 12 小時上限（硬）
          if (h > 8 && !c.fixed) {
            // 使用者 2026-09-22：7-8 點缺人時，寧可夜班多上 1 小時（某正職（大夜） 23-8）也不要開 8-9 這種碎待補。
            // 只有正職清單上明寫的班、多 1 小時以內才算軟加班（照加班費計）；其他仍不自動排加班
            if (!p.pt && o && o.listed && h - 8 <= 1) cost += tag('softOT', (h - 8) * (Math.ceil(p.base / 240) * 1.34 + W.softOT));
            else overDay += h - 8;
          }
          if (p.pt && !c.fixed) cost += tag('W.ptShift', W.ptShift);
          workFlags.push(true);
        } else { workFlags.push(false); if ((sh === '排休' || sh === '指休') && !isHolFor(p.name, dates[di])) offs++; }
      }
      cost += tag('W.ot * overDay', W.ot * overDay);
      if (wkNormal > 40) cost += tag('weekly40', W.ot * (wkNormal - 40)); // 正常工時一週 40；每天超過 8 的部分已算加班
      // 每人每週上限（設定頁填的）：正職不超過、要超過由店長手動；工讀只為了不開待補才超過（見 W.ptOverH）
      var mh = p.st.maxHours, md = p.st.maxDays;
      if (mh != null && mh !== '' && wkH > +mh) cost += tag('maxHours', (p.pt ? W.ptOverH : W.ot) * (wkH - mh));
      if (md != null && md !== '') { var wdn = workFlags.filter(Boolean).length; if (wdn > +md) cost += tag('maxDays', (p.pt ? W.ptOverDay : W.ot * 8) * (wdn - md)); }
      // 連續上班（接上週尾巴）：第 7 天硬擋、第 6 天軟擋
      var run = p.prev.run;
      for (var dj = 0; dj < 7; dj++) {
        if (workFlags[dj]) { run++; if (run >= 7) cost += tag('1e6', 1e6); else if (run === 6) cost += tag('W.sixth', W.sixth); } else run = 0;
      }
      // 11 小時間隔（含上週日 → 本週一）
      var lastEnd = p.prev.lastEnd;
      for (var dk = 0; dk < 7; dk++) {
        if (!isW(row[dk])) continue;
        var sp0 = spanOf(row[dk]), s0 = dk * 24 + sp0.startH;
        if (lastEnd != null && s0 - lastEnd > 0 && s0 - lastEnd < 11) cost += tag('1e6', 1e6);
        lastEnd = dk * 24 + sp0.endH;
      }
      if (!p.pt) {
        cost += tag('W.offDev * Math.ab', W.offDev * Math.abs(offs - p.offTarget));
        // 連續兩週都連休（只算排休；上週日＋本週一相連也算本週）
        if (p.prev.pair) {
          var pairNow = p.prev.sunOff && row[0] === '排休';
          for (var q = 0; q < 6 && !pairNow; q++) if (row[q] === '排休' && row[q + 1] === '排休') pairNow = true;
          if (pairNow) cost += tag('pairOff', W.pairOff);
        }
        // 平日／假日輪流：本月已休的假日比例越高，這週再休假日越貴
        var mo = ms(p.name, monthsOfWeek[0]);
        for (var dw = 0; dw < 7; dw++) {
          var ss = row[dw], cc = p.cells[dw];
          if (cc.fixed || !(ss === '排休')) continue;
          cost += tag('W.rot * (dw >= 5 ?', W.rot * (dw >= 5 ? mo.weOffs : mo.wdOffs));
        }
      } else {
        // 工讀：實際薪資成本、每月上限（按月份進度攤）
        var byMonth = {};
        for (var dm = 0; dm < 7; dm++) if (isW(row[dm])) { var mk = dates[dm].slice(0, 7); byMonth[mk] = (byMonth[mk] || 0) + hrs(row[dm]); }
        var pay = 0;
        // 國定假日上班：工讀多付 1 倍時薪（國定假日加給），正職是給補休 → 草稿優先排正職（使用者 2026-09-22）
        for (var dh = 0; dh < 7; dh++) if (holidays[dates[dh]] && isW(row[dh]) && !p.cells[dh].fixed) pay += hrs(row[dh]) * p.wage;
        Object.keys(byMonth).forEach(function (m) {
          var hrs = byMonth[m];
          pay += hrs * p.wage * 1.06;
          var soFar = ms(p.name, m).hours + hrs;
          var lastInMonth = dates.filter(function (d) { return d.slice(0, 7) === m; }).pop();
          var budget = CAP * (+lastInMonth.slice(8)) / daysInMonth(m);
          // 只罰「這週多排造成的超額」：之前幾週已經超過的是既成事實，不能算到這週的某一班頭上
          // （否則這週只要排他一班，前面的超額就整筆冒出來——某工讀（早晚皆可） W40 一班被算成 +3.2 萬）
          var pastPay = ms(p.name, m).hours * p.wage;
          var over = Math.max(0, soFar * p.wage - budget) - Math.max(0, pastPay - budget);
          if (over > 0) cost += tag('cap', W.capPerDollar * over);
        });
        cost += tag('pay', pay);
        ptMonthHours.push(ms(p.name, monthsOfWeek[monthsOfWeek.length - 1]).hours + wkH);
      }
    });
    if (ftP.length > 1) {
      var offDay = [0, 0, 0, 0, 0, 0, 0], offAll = 0;
      ftP.forEach(function (pi) { for (var d1 = 0; d1 < 7; d1++) if (!isW(state[pi][d1]) || P[pi].cells[d1].away) { offDay[d1]++; offAll++; } });
      var even = Math.ceil(offAll / 7);
      for (var d2 = 0; d2 < 7; d2++) if (offDay[d2] > even) cost += tag('crowd', W.crowd * (offDay[d2] - even) * (offDay[d2] - even));
    }
    // 3) 工讀時數接近（最後才考慮）
    if (ptMonthHours.length > 1) {
      var mean = ptMonthHours.reduce(function (a, b) { return a + b; }, 0) / ptMonthHours.length;
      ptMonthHours.forEach(function (h) { cost += tag('W.fair * (h - mean', W.fair * (h - mean) * (h - mean)); });
    }
    return cost;
  }

  // ── 初始解＋區域搜尋 ──
  P.forEach(function (p) {
    p.cells.forEach(function (c) {
      if (c.fixed) return;
      c.optMap = { '排休': { pen: 0 } };
      c.opts.forEach(function (o) { c.optMap[o.s] = o; });
      c.choices = ['排休'].concat(c.opts.map(function (o) { return o.s; }));
    });
  });
  var free = []; // [pi, di]
  P.forEach(function (p, pi) { p.cells.forEach(function (c, di) { if (!c.fixed) free.push([pi, di]); }); });

  function initState(randomize) {
    return P.map(function (p) {
      return p.cells.map(function (c, di) {
        if (c.fixed) return c.fixed;
        var kv = keepMap[p.name + '|' + di];
        if (!randomize && kv !== undefined && c.choices.indexOf(kv) >= 0) return kv; // 重排：從原本的班出發
        if (!randomize) return c.choices.length > 1 ? c.choices[1] : '排休';
        return c.choices[Math.floor(rng() * c.choices.length)];
      });
    });
  }
  function improve(state) {
    var best = costOf(state), changed = true, guard = 0;
    while (changed && guard++ < 40) {
      changed = false;
      // 單格換值
      for (var f = 0; f < free.length; f++) {
        var pi = free[f][0], di = free[f][1], ch = P[pi].cells[di].choices, orig = state[pi][di];
        for (var j = 0; j < ch.length; j++) {
          if (ch[j] === orig) continue;
          state[pi][di] = ch[j];
          var c = costOf(state);
          if (c < best - 1e-9) { best = c; orig = ch[j]; changed = true; } else state[pi][di] = orig;
        }
      }
      // 同一人兩天對調（移動休假日，不改變休假天數）
      for (var a = 0; a < free.length; a++) for (var b = a + 1; b < free.length; b++) {
        if (free[a][0] !== free[b][0]) continue;
        var p0 = free[a][0], x = free[a][1], y = free[b][1];
        var vx = state[p0][x], vy = state[p0][y];
        if (vx === vy) continue;
        var cx = P[p0].cells[x].choices, cy = P[p0].cells[y].choices;
        if (cy.indexOf(vx) < 0) {
          // 對方那天不能上同一班 → 休假換過去，班別改成那天的主力
          if (vx !== '排休' && vy !== '排休') continue;
        }
        var nx = vy, ny = cy.indexOf(vx) >= 0 ? vx : (cy[1] || '排休');
        if (cx.indexOf(nx) < 0) nx = vy === '排休' ? '排休' : (cx[1] || '排休');
        state[p0][x] = nx; state[p0][y] = ny;
        var c2 = costOf(state);
        if (c2 < best - 1e-9) { best = c2; changed = true; } else { state[p0][x] = vx; state[p0][y] = vy; }
      }
    }
    return best;
  }

  // 每個起點都做完整收尾（同日兩人交換＋換休重排）再比較：只對最佳起點收尾時，輸入差一點點
  // （例：班別目錄多一個 7-16）就會停在較差的排法（W41 某正職週二休、7 格待補；2026-09-22）
  var polishAll = function (st, c) { c = polishPairs(st, c); c = polishSwapRepair(st, c); return polishPairs(st, c); };
  var bestState = initState(false), bestCost = polishAll(bestState, improve(bestState));
  var restarts = opt.restarts == null ? 4 : opt.restarts;
  for (var r = 0; r < restarts; r++) {
    var s = initState(true), c = polishAll(s, improve(s));
    if (c < bestCost) { bestCost = c; bestState = s; }
  }

  // ── 收尾：同一天兩個人一起換 ──
  // 一次只動一格會卡在「要兩人同時換才補得到」的情況。
  // 例：週六某正職改早班＋某工讀補 15-23 才能補滿 8-15，單獨任何一步都不划算，區域搜尋走不過去。
  function polishPairs(bestState, bestCost) {
    for (var round = 0; round < 3; round++) {
      var improved = false;
      for (var di = 0; di < 7; di++) {
        var dayFree = free.filter(function (f) { return f[1] === di; });
        for (var a = 0; a < dayFree.length; a++) for (var b = a + 1; b < dayFree.length; b++) {
          var pa = dayFree[a][0], pb = dayFree[b][0];
          var ca = P[pa].cells[di].choices, cb = P[pb].cells[di].choices;
          var va = bestState[pa][di], vb = bestState[pb][di];
          for (var i = 0; i < ca.length; i++) for (var j = 0; j < cb.length; j++) {
            if (ca[i] === va && cb[j] === vb) continue;
            bestState[pa][di] = ca[i]; bestState[pb][di] = cb[j];
            var c = costOf(bestState);
            if (c < bestCost - 1e-9) { bestCost = c; va = ca[i]; vb = cb[j]; improved = true; }
            else { bestState[pa][di] = va; bestState[pb][di] = vb; }
          }
        }
      }
      if (improved) bestCost = improve(bestState); else break;
    }
    return bestCost;
  }

  // ── 收尾 2：換休假日＋重排那兩天其他人 ──
  // 例（使用者 2026-09-22，W41）：某正職週二上 15-23、改休週三；週三由兩位工讀 15-23、18-23 補上 → 週二兩格待補都消失。
  // 光把那位正職的休假從週二換到週三，缺口只是搬到週三（看起來沒變好），要連同那兩天其他人一起重排才看得出來。
  function polishSwapRepair(st, bestCost) {
    var bestState = st;
    var snapshot = function () { return bestState.map(function (r) { return r.slice(); }); };
    for (var round = 0; round < 3; round++) {
      var improved = false;
      P.forEach(function (p, pi) {
        for (var x = 0; x < 7; x++) for (var y = x + 1; y < 7; y++) {
          var cx = p.cells[x], cy = p.cells[y];
          if (cx.fixed || cy.fixed) continue;
          var vx = bestState[pi][x], vy = bestState[pi][y];
          if ((vx === '排休') === (vy === '排休')) continue; // 只換「休⇄上班」
          var saved = snapshot();
          // 休假換過去；上班那天改成那天能上的班（原班別優先）
          // ⚠️ 2026-09-22 修：原本把「現在休的那天」「現在上班的那天」寫反，等於原地不動，換休從沒生效過
          var work = vx === '排休' ? vy : vx;           // 原本上的班
          var offNow = vx === '排休' ? x : y;           // 現在休的那天 → 改上班
          var workNow = vx === '排休' ? y : x;          // 現在上班的那天 → 改休
          var chOff = p.cells[offNow].choices;
          bestState[pi][workNow] = '排休';
          bestState[pi][offNow] = chOff.indexOf(work) >= 0 ? work : (chOff[1] || '排休');
          // 重排那兩天其他人：逐格試所有選項，留最好的（一輪）
          var cur = costOf(bestState);
          [x, y].forEach(function (d) {
            P.forEach(function (q, qi) {
              if (qi === pi || q.cells[d].fixed) return;
              var orig = bestState[qi][d];
              q.cells[d].choices.forEach(function (v) {
                if (v === bestState[qi][d]) return;
                var keep = bestState[qi][d];
                bestState[qi][d] = v;
                var c = costOf(bestState);
                if (c < cur - 1e-9) cur = c; else bestState[qi][d] = keep;
              });
            });
          });
          if (cur < bestCost - 1e-9) { bestCost = cur; improved = true; }
          else { for (var ri = 0; ri < saved.length; ri++) bestState[ri] = saved[ri]; }
        }
      });
      if (improved) bestCost = improve(bestState); else break;
    }
    return bestCost;
  }

  // ── 產出 ──
  var cells = [];
  P.forEach(function (p, pi) {
    p.cells.forEach(function (c, di) {
      if (c.fixed && locked[p.name + '|' + di] != null) return; // 店長已排的不輸出
      if (c.why === '未在職' || c.away) return; // 未在職、去別店支援的格子不寫進本店班表
      var sh = c.fixed || bestState[pi][di];
      var why = c.why || '';
      if (!c.fixed && asIsWorkShift(sh)) {
        var o = c.optMap[sh];
        why = o && o.pen === 0 ? '主力班別' : (o && o.pen >= 40 ? '可上時段內的較短班' : '可上班別');
      }
      cells.push({ name: p.name, day: days[di], di: di, shift: sh, why: why });
    });
  });
  // 最終人力 → 待補與提醒
  var cov = baseCov.map(function (a) { return a.slice(); });
  P.forEach(function (p, pi) { p.cells.forEach(function (c, di) { if (!c.fixed && asIsWorkShift(bestState[pi][di])) addCov(cov, di, bestState[pi][di], 1); }); });
  var gaps = [], soft = [];
  // 連續 >0 的格子 → [{s,e}]；在需求時段交界切開（週五 8-15 早班＋15-18 下午都缺，是兩個人的事，不合成一格 8-18）
  var segs = function (arr, d) {
    var out = [];
    arr.forEach(function (v, i) {
      if (!v) return;
      var h = asAxisStart() + i / 2, last = out[out.length - 1];
      var sameBand = i > 0 && d.n[i] === d.n[i - 1] && d.min[i] === d.min[i - 1];
      if (last && last.e === h && sameBand) last.e = h + 0.5; else out.push({ s: h, e: h + 0.5 });
    });
    return out;
  };
  for (var di2 = 0; di2 < 7; di2++) {
    var lack = [], lackT = [];
    for (var i2 = 0; i2 < asSlots(); i2++) {
      lack.push(Math.max(0, dem[di2].min[i2] - cov[di2][i2]));
      lackT.push(Math.max(0, dem[di2].n[i2] - Math.max(cov[di2][i2], dem[di2].min[i2])));
    }
    // 一層一層切：缺 2 人的時段開兩格
    for (var layer = 1; layer <= 5; layer++) {
      segs(lack.map(function (v) { return v >= layer ? 1 : 0; }), dem[di2]).forEach(function (g) {
        gaps.push({ day: days[di2], di: di2, shift: asRangeToShift(g.s, g.e), s: g.s, e: g.e });
      });
    }
    segs(lackT.map(function (v) { return v > 0 ? 1 : 0; }), dem[di2]).forEach(function (g) {
      soft.push({ day: days[di2], di: di2, s: g.s, e: g.e, label: asHourLabel(g.s) + '～' + asHourLabel(g.e) });
    });
  }
  // 缺口旁若正職延長 1～2 小時就能補 → 建議（系統不自動排加班，由店長決定）
  var suggestions = [];
  var ptW = P.filter(function (p) { return p.pt && p.wage > 0; });
  var ptAvgWage = ptW.length ? ptW.reduce(function (a, p) { return a + p.wage; }, 0) / ptW.length : 0;
  gaps.concat(soft).forEach(function (g, gi) {
    var len = g.e - g.s;
    if (len > 2) return;
    P.forEach(function (p, pi) {
      if (p.pt) return;
      var sh = bestState[pi][g.di];
      var sp = asIsWorkShift(sh) ? shiftSpan(sh) : null;
      var viaPrev = false;
      if (!sp && g.di > 0 && asIsWorkShift(bestState[pi][g.di - 1])) {
        var pp = shiftSpan(bestState[pi][g.di - 1]);
        if (pp.endH - 24 === g.s - 0 || pp.endH === g.s) { sp = { startH: pp.startH, endH: pp.endH - 24 }; viaPrev = true; }
      }
      if (!sp) return;
      var sS = sp.startH < asAxisStart() ? sp.startH + 24 : sp.startH, sE = sS + (sp.endH - sp.startH);
      if (viaPrev) { sE = sp.endH; sS = null; }
      var touches = (sE === g.s) || (sS === g.e) || (viaPrev && sp.endH === g.s - 0);
      if (!touches) return;
      var otRate = Math.ceil(p.base / 240) * 1.34;
      var ptRate = ptAvgWage * 1.06;
      // 打勾套用用（使用者 2026-11-28）：要改哪一天的哪一格、改成什麼班；從待補缺口來的記 gapIdx（套用就不開那格待補）
      var tdi = g.di, newShift;
      if (viaPrev) {
        tdi = g.di - 1;
        var ps = shiftSpan(bestState[pi][tdi]);
        newShift = asRangeToShift(ps.startH < asAxisStart() ? ps.startH + 24 : ps.startH, g.e + 24);
      } else newShift = (sE === g.s) ? asRangeToShift(sS, g.e) : asRangeToShift(g.s, sE);
      suggestions.push({ day: g.day, name: p.name, hours: len, label: asHourLabel(g.s) + '～' + asHourLabel(g.e),
        save: Math.round((ptRate - otRate) * len), otCost: Math.round(otRate * len), viaPrev: viaPrev,
        tdi: tdi, tday: days[tdi], fromShift: bestState[pi][tdi], newShift: newShift, gapIdx: gi < gaps.length ? gi : null });
    });
  });

  var perEmp = {};
  P.forEach(function (p, pi) {
    var h = 0, offs = 0;
    bestState[pi].forEach(function (sh, di) { if (asIsWorkShift(sh)) h += shiftTotalHours(sh); else if ((sh === '排休' || sh === '指休') && !isHolFor(p.name, dates[di])) offs++; });
    // 工讀本月薪資提醒：本週之前＋這週草稿，超過 1.8 萬（或照月份進度已超前）就提醒店長考慮開跨店支援
    if (p.pt && p.wage > 0) {
      monthsOfWeek.forEach(function (m) {
        var wkH = 0;
        bestState[pi].forEach(function (sh, di) { if (dates[di].slice(0, 7) === m && asIsWorkShift(sh)) wkH += shiftTotalHours(sh); });
        var pay = Math.round((ms(p.name, m).hours + wkH) * p.wage);
        var lastInMonth = dates.filter(function (d) { return d.slice(0, 7) === m; }).pop();
        var elapsed = +lastInMonth.slice(8), dim = daysInMonth(m);
        var proj = Math.round(pay * dim / elapsed); // 照目前速度推到月底
        // 月初只排了幾天就推算會失真（10 月第一週排兩班就「超標」），過了 10 天才看推算
        var warn = pay > CAP ? '，已超過 1.8 萬' : (elapsed >= 10 && proj > CAP ? '，照目前速度月底約 $' + proj.toLocaleString() : '');
        if (wkH > 0 && warn) {
          notes.push({ type: 'cap', name: p.name, month: m, pay: pay, proj: proj,
            msg: p.name + ' ' + (+m.slice(5)) + ' 月到這週 $' + pay.toLocaleString() + warn + '——可考慮先開放跨店支援' });
        }
      });
    }
    // 工讀超過設定頁每週上限（為了不開待補）→ 預覽提醒店長
    if (p.pt) {
      var omh = p.st.maxHours, omd = p.st.maxDays, odays = bestState[pi].filter(asIsWorkShift).length, over = [];
      if (omh != null && omh !== '' && h > +omh) over.push('排 ' + h + ' 小時（上限 ' + omh + '）');
      if (omd != null && omd !== '' && odays > +omd) over.push('排 ' + odays + ' 天（上限 ' + omd + '）');
      if (over.length) notes.push({ type: 'over', name: p.name, msg: p.name + ' 這週' + over.join('、') + '——超過設定上限，為了不開待補；不行的話改掉這格會開回待補' });
    }
    perEmp[p.name] = { away: p.cells.map(function (c) { return c.away ? { store: c.away, shift: c.fixed } : null; }), pt: p.pt, hours: h, offs: offs, offTarget: p.pt ? null : p.offTarget, offTargetRaw: p.offTargetRaw,
      monthHours: monthsOfWeek.map(function (m) { return { m: m, before: ms(p.name, m).hours }; }) };
  });

  var out = { cells: cells, gaps: gaps, soft: soft, suggestions: suggestions, perEmp: perEmp, cost: bestCost, notes: notes, state: bestState, people: P.map(function (p) { return p.name; }) };
  if (opt.debug) { out.costOf = costOf; out.P = P; }
  return out;
}

/**
 * 門市可用班別：班別設定＋歷史上用過至少 minUse 次的（偶爾一次的怪班如 14-15、10-18 不收）
 * @param {Array} cfgShifts  stores/{store}/config/shifts.shifts
 * @param {Object} weeks     { weekStr: records[] }
 */
function asBuildCatalog(cfgShifts, weeks, minUse) {
  var cnt = {}, out = [];
  (cfgShifts || []).forEach(function (s) { var n = asNormShift(s); if (n && out.indexOf(n) < 0) out.push(n); });
  Object.keys(weeks || {}).forEach(function (w) {
    (weeks[w] || []).forEach(function (r) { var n = asNormShift(r.shift); if (n) cnt[n] = (cnt[n] || 0) + 1; });
  });
  Object.keys(cnt).forEach(function (n) { if (cnt[n] >= (minUse || 3) && out.indexOf(n) < 0) out.push(n); });
  return out;
}

/**
 * 推算結果太零碎就別預填（使用者 2026-09-22：複雜的店先顯示空白，讓店長自己填，比修一堆碎時段好）
 *  - 需求：任一天有半點交界或超過 6 段 → 整份需求清空
 *  - 個人：可上班別超過 3 種或含半點班 → 那個人的清單清空
 * @returns {{demandBlank:boolean, blankStaff:string[]}}
 */
function asBlankIfComplex(inf) {
  var half = function (h) { return Math.round(h * 2) % 2 !== 0; };
  var demandBlank = asDayNames().some(function (d) {
    var b = inf.demand[d] || [];
    return b.length > 6 || b.some(function (x) { return half(x.s) || half(x.e); });
  });
  if (demandBlank) asDayNames().forEach(function (d) { inf.demand[d] = []; });
  var blankStaff = [];
  Object.keys(inf.staff).forEach(function (n) {
    var st = inf.staff[n];
    var messy = function (list) {
      return list.length > 3 || list.some(function (sh) { return parseShiftSegs(sh).some(function (g) { return half(g.startH) || half(g.endH); }); });
    };
    if (messy(st.term) || messy(st.vacation)) { st.term = []; st.vacation = []; blankStaff.push(n); }
  });
  return { demandBlank: demandBlank, blankStaff: blankStaff };
}
