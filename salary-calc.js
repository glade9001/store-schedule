// ===== 薪資計算共用模組（單一真相）=====
// 供 salary.html / my-salary.html / analytics.html 共用，以 salary.html 現行版為唯一基準。
// 未來調整薪資公式只改這裡，三檔自動一致，根絕「三檔各抄一份」的飄移。
// schedule 相依的函式吃 ctx = { scheduleData, currentMonth }。
window.SalaryCalc = (function(){
  const ROLE_PART = '工讀';
  const DAY = ['週一','週二','週三','週四','週五','週六','週日'];
  const n = v => parseFloat(v || 0);

  function getWeekDatesFromStr(weekStr){
    const [yr, wk] = weekStr.split('-W').map(Number);
    const d = new Date(yr, 0, 1);
    const day = d.getDay();
    d.setDate(d.getDate() + (wk-1)*7);
    const offset = day <= 4 ? 1-day : 8-day;
    d.setDate(d.getDate() + offset);
    const res = [];
    for(let i=0;i<7;i++){ res.push(`${d.getMonth()+1}/${d.getDate()}`); d.setDate(d.getDate()+1); }
    return res;
  }

  // 一筆排班是否屬於某員工：本名出勤，或以支援身分（supportEmp='{homeStore}-{empName}'）出勤
  function recBelongsTo(r, empName){
    if(r.name === empName) return true;
    if(r.supportEmp){
      const i = r.supportEmp.indexOf('-');
      if(i >= 0 && r.supportEmp.substring(i+1) === empName) return true;
    }
    return false;
  }

  function hourlyRate(rec){
    return (n(rec.baseSalary) + n(rec.fullAttendBase) + n(rec.otherBase)) / 30 / 8;
  }

  function calcDeduct(rec){
    // insExtraDeduct：員工自願提高投保級距時，公司多付的差額（只有部分工時月薪的人會有，其他人是 0）
    return n(rec.laborInsurance) + n(rec.healthInsurance) + n(rec.dependentInsurance) + n(rec.laborPension) + n(rec.otherDeduction) + n(rec.insExtraDeduct);
  }

  // 本月正常工時（跳過休假/isHourly；跨店以 recBelongsTo 認人；按日去重）。ctx={scheduleData,currentMonth}
  function calcEmpHours(empName, ctx){
    let totalH = 0, otH = 0;
    const cm = parseInt((ctx.currentMonth||'').split('-')[1], 10);
    const counted = new Set();
    Object.entries(ctx.scheduleData || {}).forEach(([ws, weekRecs]) => {
      (weekRecs || []).forEach(r => {
        if(!recBelongsTo(r, empName)) return;
        const h = n(r.actualHours);
        if(r.shift === '排休' || r.shift === '指休' || r.shift === '特休' || r.shift === '補休' || !r.shift || r.isHourly) return;
        const wDates = getWeekDatesFromStr(ws);
        const dIdx = DAY.indexOf(r.day);
        if(dIdx < 0) return;
        const dateStr = wDates[dIdx];
        if(!dateStr) return;
        const [dm, dd] = dateStr.split('/').map(Number);
        if(dm !== cm) return;
        const dayKey = `${dm}/${dd}`;
        if(counted.has(dayKey)) return;
        counted.add(dayKey);
        totalH += h;
        if(r.isOT || h > 8) otH += Math.max(0, h - 8);
      });
    });
    return { totalH: Math.round(totalH*10)/10, otH: Math.round(otH*10)/10 };
  }

  // 本月時薪另計（isHourly=true）時數。ctx={scheduleData,currentMonth}
  function calcHourlySupportHours(empName, ctx){
    const cm = parseInt((ctx.currentMonth||'').split('-')[1], 10);
    let total = 0;
    const counted = new Set();
    Object.entries(ctx.scheduleData || {}).forEach(([ws, weekRecs]) => {
      (weekRecs || []).forEach(r => {
        if(!recBelongsTo(r, empName) || !r.isHourly) return;
        const wDates = getWeekDatesFromStr(ws);
        const dIdx = DAY.indexOf(r.day);
        if(dIdx < 0) return;
        const dateStr = wDates[dIdx];
        if(!dateStr) return;
        const [dm, dd] = dateStr.split('/').map(Number);
        if(dm !== cm) return;
        const key = `${dm}/${dd}`;
        if(counted.has(key)) return;
        counted.add(key);
        total += n(r.actualHours);
      });
    });
    return Math.round(total * 10) / 10;
  }

  // ===== 夜班津貼（2026-11-19）=====
  // 發法 rec.nightMode：'' 或沒有＝舊資料（nightAllowance 是手填的固定金額）／'none' 沒有／
  //   'fixed' 固定每月 nightRate／'perNight' 每晚 nightRate／'perHour' 每小時 nightRate（只算 23:00–07:00）
  // 夜班認定用 shift-utils.js 的 shiftNightInfo（整段蓋住凌晨 0–6 點才算一晚）。
  // 跨店支援的夜班也算進本人（recBelongsTo），同一天只算一次。ctx={scheduleData,currentMonth}
  const NIGHT_MODES = { none: '沒有', fixed: '固定每月', perNight: '每晚', perHour: '每小時' };
  function nightInfoOf(shift){
    return (typeof shiftNightInfo === 'function') ? shiftNightInfo(shift) : { isNight: false, nightH: 0 };
  }
  function calcNightShifts(empName, ctx){
    const cm = parseInt((ctx.currentMonth||'').split('-')[1], 10);
    const byDay = {};
    Object.entries(ctx.scheduleData || {}).forEach(([ws, weekRecs]) => {
      (weekRecs || []).forEach(r => {
        if(!recBelongsTo(r, empName)) return;
        // 去別店支援的班要已核准才算（同成本頁 getSupportOut 的條件）
        if(r.name !== empName && r.supportEmp && r.approvalStatus !== 'approved') return;
        const info = nightInfoOf(r.shift);
        if(!info.isNight) return;
        const dIdx = DAY.indexOf(r.day);
        if(dIdx < 0) return;
        const dateStr = getWeekDatesFromStr(ws)[dIdx];
        if(!dateStr) return;
        const [dm] = dateStr.split('/').map(Number);
        if(dm !== cm) return;
        // 同一天同一晚有兩筆（舊式「支援X」顯示格＋對方店正式格）只算一次，取夜間時數較多的。
        // 00-08 這種凌晨開始的班是「前一晚」，跟當天 23-07 是不同的兩晚，key 要分開（Codex 審查 2026-11-19）。
        // 月份仍照班表那一天歸（與工時、薪資同一把尺）。
        const segs = (typeof parseShiftSegs === 'function') ? parseShiftSegs(r.shift) : [];
        const early = segs.length && segs[0].startH < 7 && segs[0].endH <= 24;
        const key = dateStr + (early ? '<' : '>');
        if(!byDay[key] || info.nightH > byDay[key].h)
          byDay[key] = { date: dateStr, store: r._store || '', shift: r.shift, h: info.nightH };
      });
    });
    const list = Object.values(byDay).sort((a, b) => {
      const [am, ad] = a.date.split('/').map(Number), [bm, bd] = b.date.split('/').map(Number);
      return am - bm || ad - bd;
    });
    return { days: list.length, hours: Math.round(list.reduce((s, x) => s + x.h, 0) * 100) / 100, list };
  }
  // 依發法算金額；舊資料（沒有 nightMode）照原本手填的金額
  function nightAmount(rec, info){
    const mode = rec.nightMode, rate = n(rec.nightRate);
    if(!mode) return n(rec.nightAllowance);
    if(mode === 'fixed') return Math.round(rate);
    if(mode === 'perNight') return Math.round(rate * n(info && info.days));
    if(mode === 'perHour') return Math.round(rate * n(info && info.hours));
    return 0;
  }
  // 單一班的夜班津貼（跨店支援成本歸上班那店用）：固定每月的人不因單一班多花錢
  function nightCostOfShift(rec, shift){
    if(!rec) return 0;
    const info = nightInfoOf(shift);
    if(!info.isNight) return 0;
    if(rec.nightMode === 'perNight') return Math.round(n(rec.nightRate));
    if(rec.nightMode === 'perHour') return Math.round(n(rec.nightRate) * info.nightH);
    return 0;
  }
  // 薪資單／明細的文字說明
  function nightLabel(rec){
    const mode = rec.nightMode, rate = n(rec.nightRate);
    if(mode === 'perNight') return `夜班津貼（${n(rec.nightDays)} 晚 × $${rate}）`;
    if(mode === 'perHour') return `夜班津貼（${n(rec.nightHours)} 小時 × $${rate}）`;
    return '夜班津貼';
  }

  // 純算術：給定 role / totalH / hourlySupportAmt / rph → 應發薪資（與 salary.html calcGross 逐字一致）
  function grossFromParts(rec, parts){
    const { role, totalH, hourlySupportAmt, rph, ptmParts } = parts || {};
    if(rec.ptm && ptmParts) return ptmBreakdown(rec, ptmParts).gross; // 部分工時月薪：照合約另算（見下方 ptmBreakdown）
    const isPart = role === ROLE_PART;
    if(isPart){
      const wage = n(rec.wage);
      // 夜班津貼：只有設定過發法的人才算進來（2026-11-19 新功能）。舊資料維持原本公式，已發布月份重算不變。
      const night = rec.nightMode ? n(rec.nightAllowance) : 0;
      // 特補休折現：轉工讀結清延到工讀月份、工讀特休到期結算都會寫在工讀紀錄上，原本公式漏算（2026-12-05 補）
      const encash = n(rec.annualLeaveEncash) + n(rec.compLeaveEncash);
      const gross = Math.round(wage * (n(totalH) + n(rec.extraHours)) + wage * n(rec.holidayHours) * 1 + n(rec.roleBonus) + night + encash);
      return Math.max(0, gross - Math.abs(n(rec.personalSickLeave)));
    } else {
      const base = n(rec.baseSalary), attend = n(rec.fullAttendBonus);
      const mgmt = ['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s,k)=>s+n(rec[k]),0);
      const laborAllow = n(rec.laborAllowance), perf = n(rec.performance), night = n(rec.nightAllowance);
      const roleBonus = n(rec.roleBonus), otherBonus = n(rec.otherBonus);
      const annualEncash = n(rec.annualLeaveEncash), compEncash = n(rec.compLeaveEncash);
      const hasCustomOt = rec.customOtEnabled === true;
      const otRate = hasCustomOt ? n(rec.customOtRate) : Math.ceil(n(rph));
      const otMult = hasCustomOt ? (rec.customOtX134 !== false ? 1.34 : 1) : 1.34;
      const wdOtAmt = Math.ceil(otRate * otMult * n(rec.otHours));
      const restOtAmt = n(rec.restDayOtPay), holOtAmt = n(rec.holidayOtPay);
      const additions = base + attend + mgmt + laborAllow + perf + night + roleBonus + otherBonus + annualEncash + compEncash + wdOtAmt + restOtAmt + holOtAmt + n(hourlySupportAmt);
      const lateDeduct = Math.round(n(rph)/60 * n(rec.lateMinutes));
      return Math.max(0, additions - lateDeduct - Math.abs(n(rec.personalSickLeave)));
    }
  }

  // ===== 2026-10-16 整理第 3 階段：以下從 salary-page.js 搬來（薪資頁版本為準），my-salary 共用 =====
  // ctx = { scheduleData, currentMonth, holidays }（holidays＝頁面的國定假日表，已跟系統設定同步）
  const WEEKDAY = DAY;

  // 計薪職稱：payAsPartTime（例：店長職稱但領時薪）一律以工讀計
  function effSalaryRole(emp, rec){
    const flag = (emp && emp.payAsPartTime) || (rec && rec.payAsPartTime);
    return flag ? ROLE_PART : ((emp && emp.role) || (rec && rec.role) || '');
  }

  // 某月的國定假日
  function monthHolidays(ym, holidays){
    return Object.entries(holidays || {})
      .filter(([k]) => k.startsWith(ym))
      .map(([k, v]) => ({ date: k, name: v, day: parseInt(k.split('-')[2]) }));
  }

  // ISO 週次（週一為一週開始）
  function week1MondayOf(yr){
    const d = new Date(yr, 0, 1), day = d.getDay();
    d.setDate(d.getDate() + (day <= 4 ? 1 - day : 8 - day));
    return d;
  }
  function weekStrOfDate(dt){
    const mon = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()); // 去掉時間，避免小數天數進位
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));               // 退到該日所屬的週一
    let yr = mon.getFullYear();
    if(mon < week1MondayOf(yr)) yr--; else if(mon >= week1MondayOf(yr + 1)) yr++;  // 跨年首尾週
    const w = Math.round((mon - week1MondayOf(yr)) / 604800000) + 1;
    return `${yr}-W${String(w).padStart(2,'0')}`;
  }
  // 某月份涵蓋的所有週次（逐日掃描，確保不漏週）
  function monthWeeks(ym){
    const [y, m] = ym.split('-').map(Number);
    const weeks = new Set();
    const daysInMonth = new Date(y, m, 0).getDate();
    for(let day = 1; day <= daysInMonth; day++) weeks.add(weekStrOfDate(new Date(y, m-1, day)));
    return [...weeks];
  }

  // 排班列的實際日期 → [月, 日]；對不到回 null
  function recMonthDay(ws, r){
    const wDates = getWeekDatesFromStr(ws);
    const dIdx = WEEKDAY.indexOf(r.day);
    if(dIdx < 0) return null;
    const dateStr = wDates[dIdx];
    if(!dateStr) return null;
    return dateStr.split('/').map(Number);
  }
  const isWorkShift = r => r.shift && r.shift !== '排休' && r.shift !== '指休' && r.shift !== '特休' && r.shift !== '補休';

  // 本月已休（例休：排休／指休；時薪另計視為休假）。只看本人名字的列（支援別店的班不算本店的休）
  // 2026-12 起（使用者 2026-12-27）：
  //   ① 國定假日另外算，不佔六日應休（那天休＝「國」，不列入這裡的天數）
  //   ② 去別店支援的日子本店記「排休」，其實有上班 → 不算休
  // 更早的月份照原本算法：已發布的薪資不動、也不重算出不一樣的數字。
  const REST_V2_FROM = '2026-12';
  /** 逐日狀態：{ 'YYYY-MM-DD': 'work'|'off'|'hourly'|'annual'|'comp' }；同一天有上班就算上班（含已核准的跨店支援） */
  function empDayStates(empName, ctx){
    const rank = { work: 5, hourly: 4, annual: 3, comp: 2, off: 1 }, out = {};
    Object.entries(ctx.scheduleData || {}).forEach(([ws, recs]) => {
      const [y, w] = ws.split('-W').map(Number), mon = week1MondayOf(y);
      mon.setDate(mon.getDate() + (w - 1) * 7);
      (recs || []).forEach(r => {
        const di = WEEKDAY.indexOf(r.day);
        if(di < 0 || !(r.name === empName || (r.approvalStatus === 'approved' && recBelongsTo(r, empName)))) return;
        const st = r.isHourly === true ? 'hourly' : r.shift === '排休' || r.shift === '指休' ? 'off' : r.shift === '特休' ? 'annual' : r.shift === '補休' ? 'comp' : /\d/.test(r.shift || '') ? 'work' : '';
        if(!st) return;
        const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + di);
        const k = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        if(!out[k] || rank[st] > rank[out[k]]) out[k] = st;
      });
    });
    return out;
  }
  /**
   * 國調（國定假日調移，2026-12-28）：這個人實際適用的國定假日 { 日期: 名稱 }。
   * 班表格子是排休＋holSwap（原本的國定假日）→ 原本那天拿掉、換成這天。限同月、一個假日只調一次、那天真的有休才算。
   * 規則同 schedule-v2-holswap.js、functions/schedule.js holSwapsOf
   */
  const HOLSWAP_FROM = '2027-01';
  function empHolidays(empName, ctx){
    const base = ctx.holidays || {}, out = { ...base }, used = {}, list = [];
    Object.entries(ctx.scheduleData || {}).forEach(([ws, recs]) => (recs || []).forEach(r => {
      if(!r || !r.holSwap || r.name !== empName || !(r.shift === '排休' || r.shift === '指休')) return;
      const di = WEEKDAY.indexOf(r.day); if(di < 0) return;
      const [y, w] = ws.split('-W').map(Number), d = week1MondayOf(y); d.setDate(d.getDate() + (w - 1) * 7 + di);
      list.push([`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`, r.holSwap]);
    }));
    if(!list.length) return out;
    const st = empDayStates(empName, ctx);
    list.sort((a, b) => a[0].localeCompare(b[0])).forEach(([to, from]) => {
      if(from.slice(0, 7) !== to.slice(0, 7) || to.slice(0, 7) < HOLSWAP_FROM || !base[from] || base[to] || used[from] || st[to] !== 'off') return;
      used[from] = 1; delete out[from]; out[to] = base[from];
    });
    return out;
  }
  /** 國定假日那幾天：放假幾天、上班幾天、請特補休幾天 */
  function holidayRest(empName, ym, ctx){
    const st = empDayStates(empName, ctx), o = { total: 0, off: 0, work: 0, leave: 0 };
    monthHolidays(ym, empHolidays(empName, ctx)).forEach(h => {
      const s = st[h.date]; if(!s) return;   // 未在職、還沒排
      o.total++;
      if(s === 'off') o.off++; else if(s === 'annual' || s === 'comp') o.leave++; else o.work++;
    });
    return o;
  }
  function calcMonthOffDays(empName, ym, ctx){
    if(ym >= REST_V2_FROM){
      const st = empDayStates(empName, ctx), hol = empHolidays(empName, ctx);
      return Object.keys(st).filter(d => d.startsWith(ym) && (st[d] === 'off' || st[d] === 'hourly') && !hol[d]).length;
    }
    const cm = Number(ym.split('-')[1]);
    let offDays = 0;
    Object.entries(ctx.scheduleData).forEach(([ws, recs]) => {
      recs.forEach(r => {
        if(r.name !== empName) return;
        const isRegOff = r.shift === '排休' || r.shift === '指休';
        const isHourlyOff = r.isHourly === true; // 時薪另計視為休假
        if(!isRegOff && !isHourlyOff) return;
        const md = recMonthDay(ws, r);
        if(md && md[0] === cm) offDays++;
      });
    });
    return offDays;
  }

  // 國定假日有上班的日子：本人或跨店支援（recBelongsTo）；排休／指休／特休／補休不算上班
  // ⚠️ 原本 my-salary 那份只看本人名字、而且把特休／補休當上班（員工端會看到「國定假日上班」其實是請特休），2026-10-16 統一成這份
  function detectHolidayWork(empName, ym, ctx){
    const worked = [];
    monthHolidays(ym, empHolidays(empName, ctx)).forEach(h => {
      const hm = Number(h.date.slice(5, 7)), hd = Number(h.date.slice(8, 10)), exc = holShiftExc(h.date);
      let hasWork = false, by = '';   // by＝單次特例算到哪一班（畫面備註用）
      Object.entries(ctx.scheduleData).forEach(([ws, recs]) => {
        recs.forEach(r => {
          if(!recBelongsTo(r, empName)) return;
          if(exc && exc.store === r._store){ if(isWorkShift(r) && holShiftCounts(h.date, r._store, recYmd(ws, r), r.shift)){ hasWork = true; by = `${mdText(recYmd(ws, r))} ${r.shift}`; } return; }
          const md = recMonthDay(ws, r);
          if(md && md[0] === hm && md[1] === hd && isWorkShift(r)) hasWork = true;
        });
      });
      if(hasWork) worked.push(by ? { ...h, by } : h);
    });
    return worked;
  }

  // 排班列的實際日期 'YYYY-MM-DD'（跨年週也對）
  function recYmd(ws, r){
    const di = WEEKDAY.indexOf(r.day); if(di < 0) return '';
    const [y, w] = ws.split('-W').map(Number), d = week1MondayOf(y); d.setDate(d.getDate() + (w - 1) * 7 + di);
    return ymdOf(d);
  }
  const ymdOf = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const mdText = s => `${+s.slice(5, 7)}/${+s.slice(8, 10)}`;
  // 單次特例的門市（規則在 shift-utils.js；沒載入的檢查環境就當沒有特例）
  const holShiftExc = d => typeof holShiftException === 'function' ? holShiftException(d) : null;

  /**
   * 工讀國定假日出勤時數（同一天只算一次）
   * 2027-01 起（使用者 2026-12-31，三店）：只算國定假日當天 00:00–24:00 的時數，跨夜班切開；前一天跨進來的也算。
   * 更早的月份照原本：班排在國定假日那格就整班算（已送出、已發布的薪資不變）。
   */
  const HOL_MIDNIGHT_FROM = '2027-01';
  function calcEmpHolidayHours(empName, ctx){
    if((ctx.currentMonth || '') >= HOL_MIDNIGHT_FROM) return Math.round(holidayHourParts(empName, ctx).reduce((s, x) => s + x.h, 0) * 100) / 100;
    let autoH = 0;
    const counted = new Set(); // 已經算過的日期，避免重複加總
    monthHolidays(ctx.currentMonth, ctx.holidays).forEach(h => {
      const hm = Number(h.date.slice(5, 7)), hd = Number(h.date.slice(8, 10));
      Object.entries(ctx.scheduleData).forEach(([ws, weekRecs]) => {
        (weekRecs || []).forEach(r => {
          if(!recBelongsTo(r, empName)) return;
          const md = recMonthDay(ws, r);
          if(md && md[0] === hm && md[1] === hd && isWorkShift(r)) {
            const dayKey = `${md[0]}/${md[1]}`;
            if(counted.has(dayKey)) return;
            counted.add(dayKey);
            autoH += parseFloat(r.actualHours || 0);
          }
        });
      });
    });
    return Math.round(autoH * 10) / 10;
  }

  /** 2027-01 起逐班明細 [{ day:'12/31', shift, h, exc:是不是單次特例 }]（加總與畫面備註同一份） */
  function holidayHourParts(empName, ctx){
    const hols = monthHolidays(ctx.currentMonth, ctx.holidays), counted = new Set(), out = [];
    Object.entries(ctx.scheduleData || {}).forEach(([ws, recs]) => (recs || []).forEach(r => {
      if(!recBelongsTo(r, empName) || !isWorkShift(r)) return;
      const ymd = recYmd(ws, r); if(!ymd || counted.has(ymd)) return;
      const segs = parseShiftSegs(r.shift), total = segs.reduce((s, x) => s + x.durH, 0), act = parseFloat(r.actualHours || 0);
      const [y, m, d] = ymd.split('-').map(Number), next = ymdOf(new Date(y, m - 1, d + 1));
      let h = 0, isExc = false;
      hols.forEach(({ date }) => {
        const exc = holShiftExc(date);
        if(exc && exc.store === r._store){ if(holShiftCounts(date, r._store, ymd, r.shift)){ h += act; isExc = true; } return; }   // 特例：整班算
        const from = date === ymd ? 0 : date === next ? 24 : null; if(from === null) return;
        if(!total){ if(from === 0) h += act; return; }   // 不是時間班別（例：作帳）：沒有時刻可切，照排班那天算
        const part = segs.reduce((s, x) => s + Math.max(0, Math.min(x.endH, from + 24) - Math.max(x.startH, from)), 0);
        h += act * part / total;   // 店長改過實際時數的，按比例
      });
      if(h){ counted.add(ymd); out.push({ ymd, day: mdText(ymd), shift: r.shift, h: Math.round(h * 100) / 100, exc: isExc }); }
    }));
    return out.sort((a, b) => a.ymd.localeCompare(b.ymd));
  }

  // ===== 部分工時月薪（2026-11 新增）=====
  // 合約：每月約定 N 天（例 15 天）×8 小時，月薪固定；日薪＝月薪÷N，時薪＝日薪÷8。
  // 多上一天加一日薪、少一天扣一日薪（店家自己沒排滿的天數店長可標「不扣」）；
  // 特休、補休當天算出勤；病假、事假照合約跟沒上班一樣扣。
  // 一天超過 8 小時：第 9～10 小時 × 4/3，第 11～12 小時 × 5/3；國定假日出勤另加一日薪。
  // 主檔設定 emp.ptMonthly = { agreedDays: 15, monthly: [{ from: 'YYYY-MM', amount }] }；
  // 每月薪資紀錄存 rec.ptm = { monthly, agreedDays, waiveDays }，發布後不再跟主檔連動（歷史不可變）。

  // 某月適用的月薪：monthly 依生效月份排，取最後一筆 from <= ym
  function ptmMonthlyFor(cfg, ym){
    const list = ((cfg && cfg.monthly) || []).filter(x => x && x.from && x.from <= ym).sort((a, b) => a.from.localeCompare(b.from));
    return list.length ? n(list[list.length - 1].amount) : 0;
  }

  // 本月出勤明細（跨店支援也算；同一天只算一次；時薪另計的班不算）。ctx={scheduleData,currentMonth,holidays}
  function calcPtmParts(empName, ctx){
    const cm = Number((ctx.currentMonth || '').split('-')[1]);
    const dayH = new Map(), leave = new Set();
    Object.entries(ctx.scheduleData || {}).forEach(([ws, recs]) => {
      (recs || []).forEach(r => {
        const md = recMonthDay(ws, r);
        if(!md || md[0] !== cm) return;
        const key = `${md[0]}/${md[1]}`;
        if((r.shift === '特休' || r.shift === '補休') && r.name === empName) { leave.add(key); return; }
        if(!recBelongsTo(r, empName) || !isWorkShift(r) || r.isHourly) return;
        if(!dayH.has(key)) dayH.set(key, n(r.actualHours));
      });
    });
    let workH = 0, ot1 = 0, ot2 = 0;
    dayH.forEach(h => {
      workH += Math.min(h, 8);
      ot1 += Math.min(Math.max(h - 8, 0), 2);
      ot2 += Math.min(Math.max(h - 10, 0), 2);
    });
    leave.forEach(k => { if(dayH.has(k)) leave.delete(k); }); // 同一天又上班又請假，以上班算
    const holidayDays = detectHolidayWork(empName, ctx.currentMonth, ctx).length;
    const r1 = x => Math.round(x * 10) / 10;
    return { workDays: dayH.size, workH: r1(workH), leaveDays: leave.size, ot1: r1(ot1), ot2: r1(ot2), holidayDays };
  }

  // 依合約算出每一項（給薪資頁、薪資單、員工端顯示用；gross 就是這些加總）
  function ptmBreakdown(rec, parts){
    const p = parts || {};
    const cfg = rec.ptm || {};
    const monthly = n(cfg.monthly), agreed = n(cfg.agreedDays) || 15;
    const dayRate = monthly / agreed, hourRate = dayRate / 8;
    const creditH = n(p.workH) + n(p.leaveDays) * 8;            // 算出勤的時數
    const extraH = Math.max(0, creditH - agreed * 8);
    const shortH = Math.max(0, agreed * 8 - creditH);
    const waiveH = Math.min(shortH, n(cfg.waiveDays) * 8);       // 店家沒排、不扣
    const items = [
      { key: 'monthly', label: `月薪（約定 ${agreed} 天）`, amt: monthly },
      extraH > 0 && { key: 'extra', label: `多出勤 ${r1d(extraH / 8)} 天`, amt: Math.round(extraH * hourRate) },
      shortH - waiveH > 0 && { key: 'short', label: `少出勤 ${r1d((shortH - waiveH) / 8)} 天`, amt: -Math.round((shortH - waiveH) * hourRate) },
      n(p.ot1) > 0 && { key: 'ot1', label: `延長工時 ${p.ot1}h × 4/3`, amt: Math.round(n(p.ot1) * hourRate * 4 / 3) },
      n(p.ot2) > 0 && { key: 'ot2', label: `延長工時 ${p.ot2}h × 5/3`, amt: Math.round(n(p.ot2) * hourRate * 5 / 3) },
      n(p.holidayDays) > 0 && { key: 'holiday', label: `國定假日出勤 ${p.holidayDays} 天加給`, amt: Math.round(n(p.holidayDays) * dayRate) },
      n(rec.extraHours) !== 0 && { key: 'manual', label: `手動調整 ${rec.extraHours}h`, amt: Math.round(n(rec.extraHours) * hourRate) },
    ].filter(Boolean);
    // 其他加項（津貼、獎金、休息日加班、特補休結算）照表單填的金額
    [['roleBonus', '職務津貼'], ['laborAllowance', '勞務津貼'], ['performance', '績效津貼'], ['nightAllowance', nightLabel(rec)],
     ['otherBonus', rec.otherBonusNote ? `其他獎金/津貼（${rec.otherBonusNote}）` : '其他獎金/津貼'], ['restDayOtPay', '休息日加班'],
     ['annualLeaveEncash', '特休折現'], ['compLeaveEncash', '補休折現']]
      .forEach(([k, label]) => { if(n(rec[k]) > 0) items.push({ key: k, label, amt: Math.round(n(rec[k])) }); });
    if(n(rec.personalSickLeave) !== 0) items.push({ key: 'sick', label: '事病假扣款', amt: -Math.abs(Math.round(n(rec.personalSickLeave))) });
    const gross = Math.max(0, items.reduce((s, x) => s + x.amt, 0));
    return { items, gross, dayRate: Math.round(dayRate * 100) / 100, hourRate: Math.round(hourRate * 100) / 100,
      agreed, creditDays: r1d(creditH / 8), shortDays: r1d(shortH / 8), waivedDays: r1d(waiveH / 8), parts: p };
  }
  function r1d(x){ return Math.round(x * 10) / 10; }

  // 勞健保自願提高級距：公司因此多付的（勞保＋健保＋勞退）差額由員工負擔（合約第 6 條第 3 款）
  function insExtraFor(chosen, base){
    if(!chosen || !base) return 0;
    const er = g => n(g.laborEr) + n(g.healthEr) + n(g.pension);
    return Math.max(0, Math.round(er(chosen) - er(base)));
  }

  // ===== 薪資比上月多／少的原因（使用者 2026-12-27）=====
  // list = [{ rec, role, gross }]；每一項都是「金額差」，全部相加必等於兩個月應發的差
  const COST_CAUSES = [['ft','正職人員增減'],['ptm','部分工時月薪'],['base','正職底薪與全勤'],['mgmt','管理獎金'],['allow','津貼與獎金'],['ot','正職加班'],
    ['ptHours','工讀時數'],['ptWage','工讀時薪'],['hol','國定假日上班'],['night','夜班津貼'],['encash','結算特補休'],['other','其他（遲到、事病假等）']];
  function costPartsOf(x){
    const { rec, role } = x, gross = n(x.gross), p = {}, encash = n(rec.annualLeaveEncash) + n(rec.compLeaveEncash);
    p.encash = encash;
    if(rec.ptm) return { kind: 'ptm', parts: { ptm: gross - encash, encash } };
    if(role === ROLE_PART){
      const wage = n(rec.wage);
      p.hol = Math.round(wage * n(rec.holidayHours));
      p.night = rec.nightMode ? n(rec.nightAllowance) : 0;
      p.allow = n(rec.roleBonus);
      p.other = -Math.abs(n(rec.personalSickLeave));
      const pay = gross - p.encash - p.hol - p.night - p.allow - p.other;   // 用實發倒推，才跟當時發的一致
      return { kind: 'pt', parts: p, pay, wage, hours: wage ? pay / wage : 0 };
    }
    p.base = n(rec.baseSalary) + n(rec.fullAttendBonus);
    p.mgmt = ['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s, k) => s + n(rec[k]), 0);
    p.allow = n(rec.laborAllowance) + n(rec.performance) + n(rec.roleBonus) + n(rec.otherBonus);
    p.night = n(rec.nightAllowance);
    p.hol = n(rec.holidayOtPay);
    const custom = rec.customOtEnabled === true, rate = custom ? n(rec.customOtRate) : Math.ceil(hourlyRate(rec));
    p.ot = Math.ceil(rate * (custom && rec.customOtX134 === false ? 1 : 1.34) * n(rec.otHours)) + n(rec.restDayOtPay);
    p.other = gross - Object.values(p).reduce((s, v) => s + v, 0);
    return { kind: 'ft', parts: p };
  }
  function explainCost(prevList, curList){
    const sum = {}, who = {}, hours = { prev: 0, cur: 0 }, ft = { prev: 0, cur: 0 };
    const add = (k, name, v) => { v = Math.round(v); if(!v) return; sum[k] = (sum[k] || 0) + v; (who[k] = who[k] || []).push({ name, amt: v }); };
    const key = l => Object.fromEntries((l || []).filter(x => x.rec && x.rec.empName).map(x => [x.rec.empName, { ...costPartsOf(x), gross: n(x.gross), er: n(x.rec.laborEr) + n(x.rec.healthEr) + n(x.rec.pensionEr) }]));
    const A = key(prevList), B = key(curList), er = [];
    [...new Set([...Object.keys(A), ...Object.keys(B)])].forEach(name => {
      const a = A[name], b = B[name];
      if(a && a.kind === 'pt') hours.prev += a.hours;
      if(b && b.kind === 'pt') hours.cur += b.hours;
      if(a && a.kind === 'ft') ft.prev++;
      if(b && b.kind === 'ft') ft.cur++;
      const dEr = (b ? b.er : 0) - (a ? a.er : 0);
      if(dEr) er.push({ name, amt: dEr });
      const enc = (b ? b.parts.encash : 0) - (a ? a.parts.encash : 0);
      add('encash', name, enc);
      if(a && b && a.kind === b.kind){
        const before = Object.values(sum).reduce((s, v) => s + v, 0);
        Object.keys({ ...a.parts, ...b.parts }).filter(k => k !== 'encash' && k !== 'other').forEach(k => add(k, name, n(b.parts[k]) - n(a.parts[k])));
        if(a.kind === 'pt'){ add('ptHours', name, (b.hours - a.hours) * a.wage); add('ptWage', name, (b.wage - a.wage) * b.hours); }
        const done = Object.values(sum).reduce((s, v) => s + v, 0) - before;
        add('other', name, (b.gross - a.gross) - enc - done);   // 四捨五入的零頭也收在這裡
        return;
      }
      // 到職、離職、正職與工讀互轉：正職整筆算「正職人數」，工讀拆成時數與加給
      [[a, -1], [b, 1]].forEach(([x, sg]) => {
        if(!x) return;
        if(x.kind !== 'pt') return add(x.kind, name, sg * (x.gross - x.parts.encash));
        let rest = x.gross - x.parts.encash;
        ['hol', 'night', 'allow', 'other'].forEach(k => { add(k, name, sg * x.parts[k]); rest -= Math.round(x.parts[k]); });
        add('ptHours', name, sg * rest);
      });
    });
    const total = (l => l.reduce((s, x) => s + n(x.gross), 0));
    return { diff: total(curList || []) - total(prevList || []), hours, ft, er: { diff: er.reduce((s, x) => s + x.amt, 0), who: er },
      causes: COST_CAUSES.filter(([k]) => sum[k]).map(([k, label]) => ({ key: k, label, amt: sum[k], who: who[k] })).sort((x, y) => Math.abs(y.amt) - Math.abs(x.amt)) };
  }

  return { ROLE_PART, NIGHT_MODES, calcNightShifts, nightAmount, nightCostOfShift, nightLabel, getWeekDatesFromStr, recBelongsTo, hourlyRate, calcDeduct, calcEmpHours, calcHourlySupportHours, grossFromParts,
    effSalaryRole, monthHolidays, week1MondayOf, weekStrOfDate, monthWeeks, calcMonthOffDays, REST_V2_FROM, empDayStates, empHolidays, holidayRest, detectHolidayWork, calcEmpHolidayHours, holidayHourParts, HOL_MIDNIGHT_FROM,
    ptmMonthlyFor, calcPtmParts, ptmBreakdown, insExtraFor, costPartsOf, explainCost };
})();
