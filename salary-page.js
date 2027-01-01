// ===== 台灣國定假日 2026-2027 =====
// 國定假日：全專案唯一來源在 holidays.js（原本各頁一份拷貝、五份互相矛盾且全錯）
if (typeof hpClearLeaveCache === 'function') hpClearLeaveCache();   // 這頁可能改到特補休 → 首頁提醒重算（2026-12-07）
const TW_HOLIDAYS = builtinHolidayMap();

// 取得某月的國定假日
function getMonthHolidays(ym) { return SalaryCalc.monthHolidays(ym, TW_HOLIDAYS); } // 規則在 salary-calc.js

// 計算當月六日天數（應休基準）
function getMonthWeekendDays(ym) {
  const [y, m] = ym.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  let sat = 0, sun = 0;
  for(let d = 1; d <= daysInMonth; d++) {
    const wd = new Date(y, m-1, d).getDay();
    if(wd === 6) sat++;
    if(wd === 0) sun++;
  }
  return { sat, sun, total: sat + sun };
}

// 從排班記錄偵測國定假日是否有上班
function detectHolidayWork(empName, ym) { return SalaryCalc.detectHolidayWork(empName, ym, { scheduleData, holidays: TW_HOLIDAYS }); } // salary-calc.js

// 計算當月已休天數（從排班記錄）
// ✅ Bug4修正：「已休」只計排休/指休（例休），不含特休/補休
// 特休/補休是員工另外請的假，不應抵銷週末例休義務
// ✅ Bug5修正：時薪另計視為當日休假，計入已休
function calcMonthOffDays(empName, ym) { return SalaryCalc.calcMonthOffDays(empName, ym, { scheduleData, holidays: TW_HOLIDAYS }); } // salary-calc.js

// ===== 狀態 =====
let currentUser = null;
let appConfig = { stores: [] };
let currentMonth = ''; // YYYY-MM
let currentStore = '';
let leaveDataMap = {}; // { empName: { annualDays, usedAnnual, earnedComp, usedComp } }
let displayNameMap = {}; // { empName: displayName }
let pendingTransferMap = {}; // { empName: { pendingStore, transferDate } } — 帳號調店尚未生效的員工

// ✅ 取得顯示名字（有 displayName 用新名，否則用原名）
function getDisplayName(empName) {
  return displayNameMap[empName] || empName;
}

let batchDataMap = {}; // { empName: [batch,...] }
let compLogMap = {}; // ✅ Bug6：補休發放批次清單 { empName: [{grantDate, source, note, days, remaining},...] }

// ===== 讀取當月員工特補休資料 =====
let compDataMap = {}; // { empName: { current:{earned,used}, carried:{remaining} } }
async function loadLeaveData() {
  const year = currentMonth.split('-')[0];
  const prevYear = String(parseInt(year)-1);
  leaveDataMap = {};
  batchDataMap = {};
  compDataMap = {};
  compLogMap = {};
  leaveLoadFail = new Set();
  try {
    await Promise.all(empList.map(async emp => {
      const [leaveSnap, batchSnap, compSnap, compPrevSnap, leaveLogSnap, compUseSnap, annUseSnap] = await Promise.all([
        lvLeavesSnap(emp.name, year).catch(()=>null),
        window.db.collection('employees').doc(emp.name).collection('leaveBatches').get().catch(()=>null),
        window.db.collection('employees').doc(emp.name).collection('comp').doc(year).get().catch(()=>null),
        window.db.collection('employees').doc(emp.name).collection('comp').doc(prevYear).get().catch(()=>null),
        // ✅ Bug6：讀取全年 leaveLog，用於建立補休發放批次清單
        window.db.collection('employees').doc(emp.name).collection('leaveLog').get().catch(()=>null),
        // 🌟 方案C：補休使用日期化帳本（消耗發放批次用）
        window.db.collection('employees').doc(emp.name).collection('compUsage').get().catch(()=>null),
        // 特休逐日帳本：到期結算的天數以帳本為準（批次 used 是快取）
        window.db.collection('employees').doc(emp.name).collection('annualUsage').get().catch(()=>null)
      ]);
      if(annUseSnap) { const ds = []; annUseSnap.forEach(d => ds.push((d.data()||{}).date || d.id)); annualUseMap[emp.name] = ds; }
      else delete annualUseMap[emp.name];
      if(leaveSnap?.exists) leaveDataMap[emp.name] = leaveSnap.data();
      let batches = [];
      if(batchSnap) batchSnap.forEach(d => batches.push({id:d.id,...d.data()}));
      batchDataMap[emp.name] = batches.sort((a,b)=>(a.grantDate||'').localeCompare(b.grantDate||''));
      // comp 結構
      const cd = compSnap?.exists ? compSnap.data() : { earned:0, used:0 };
      const cpd = compPrevSnap?.exists ? compPrevSnap.data() : {};
      const carriedRem = cpd.carried && !cpd.settled ? Math.max(0,(cpd.earned||0)-(cpd.used||0)-(cpd.carriedUsed||0)) : 0;
      compDataMap[emp.name] = {
        current: { earned: cd.earned||0, used: cd.used||0, remaining: Math.max(0,(cd.earned||0)-(cd.used||0)), settled: cd.settled||false,
          carriedOut: cd.carried===true && !cd.settled },   // 已遞延到明年底 → 不列入到期結算（2026-12-30）
        carried: carriedRem > 0 ? { remaining: carriedRem, year: prevYear, settled: cpd.settled||false } : null,
        overdue: !cpd.carried && !cpd.settled && (cpd.earned||0) > (cpd.used||0) ? { year: prevYear, remaining: (cpd.earned||0)-(cpd.used||0) } : null,
        totalRemaining: Math.max(0,(cd.earned||0)-(cd.used||0)) + carriedRem
      };

      // ✅ Bug6 / 🌟方案C：從 leaveLog 建立補休發放批次(comp_earn/comp_cancel)，使用量改由 compUsage 帳本 FIFO 消耗
      const earnBatches = [];
      if(leaveLogSnap) {
        const allRecords = [];
        leaveLogSnap.forEach(d => {
          (d.data().records || []).forEach(r => allRecords.push({ ...r, _ym: d.id }));
        });
        allRecords.sort((a,b)=>(a.date||'').localeCompare(b.date||''));
        allRecords.forEach(r => {
          if(r.type === 'comp_earn') {
            earnBatches.push({
              date: r.date, source: r.source||'', note: r.note||'',
              days: parseFloat(r.days)||0, used: 0, _ym: r._ym
            });
          }
          if(r.type === 'comp_cancel') {
            // 撤回最新的 earn
            let toCancel = parseFloat(r.days)||0;
            for(let i = earnBatches.length-1; i >= 0 && toCancel > 0; i--) {
              const canCancel = Math.min(earnBatches[i].days - earnBatches[i].used, toCancel);
              if(canCancel > 0) { earnBatches[i].days -= canCancel; toCancel -= canCancel; }
            }
          }
        });
      }
      // 🌟 方案C：補休使用天數 = compUsage 帳本筆數，FIFO 從最舊發放批次扣抵
      let toConsume = 0;
      if(compUseSnap) compUseSnap.forEach(()=>{ toConsume++; });
      for(const b of earnBatches) {
        if(toConsume <= 0) break;
        const canUse = Math.min(b.days - b.used, toConsume);
        if(canUse > 0) { b.used += canUse; toConsume -= canUse; }
      }
      compSettleSeq[emp.name] = { [year]: compSettleCount(leaveLogSnap, year), [prevYear]: compSettleCount(leaveLogSnap, prevYear) };
      if([leaveSnap, batchSnap, compSnap, compPrevSnap, leaveLogSnap, compUseSnap, annUseSnap].some(s => !s)) leaveLoadFail.add(emp.name);
      compLogMap[emp.name] = earnBatches.filter(b => b.days > 0);
    }));
  } catch(e) { console.warn('特補休讀取失敗:', e); }

}

// ===== 離職擇優結算 =====
// 週年制總天數 vs 實際在職月數比例計算，取高者
function calcRetireSettlement(empName) {
  const emp = empList.find(e=>e.name===empName);
  const batches = batchDataMap[empName] || [];
  const hireDate = batches[0]?.grantDate ? dateAddMonths(batches[0].grantDate,-6) : null;
  if(!hireDate) return null;

  const retireDate = emp?.retireDate || today();
  const totalMonths = monthsDiffSalary(hireDate, retireDate);

  // 週年制：已實際發放的所有批次天數
  const weeklyTotal = batches.reduce((a,b)=>a+(b.days||0),0);
  const weeklyUsed  = batches.reduce((a,b)=>a+(b.used||0),0);
  const weeklyRemain = Math.max(0, weeklyTotal - weeklyUsed);

  // 比例制：依實際在職月數計算當年應得天數（不重複計算已給的）
  const rule = annualLeaveRuleSalary(totalMonths);
  const proportional = totalMonths > 0 ? Math.ceil(rule.days * (totalMonths % 12 || 12) / 12) : 0;

  // 擇優（取高者）
  const finalRemain = Math.max(weeklyRemain, proportional);

  const rec = getSalaryRecord(empName);
  const monthWage = parseFloat(rec?.baseSalary||0) + parseFloat(rec?.fullAttendBonus||0);
  const dailyWage = Math.round(monthWage/30);

  return {
    hireDate, retireDate, totalMonths,
    weeklyTotal, weeklyUsed, weeklyRemain,
    proportional, finalRemain,
    dailyWage, amount: finalRemain * dailyWage,
    basis: finalRemain === proportional ? '比例制（較高）' : '週年制（較高）'
  };
}

// 輔助：月數差
function monthsDiffSalary(from, to) {
  const f=new Date(from), t=new Date(to);
  return (t.getFullYear()-f.getFullYear())*12+(t.getMonth()-f.getMonth());
}
function dateAddMonths(s, months) {
  const d=new Date(s); d.setMonth(d.getMonth()+months); return d.toISOString().split('T')[0];
}
function annualLeaveRuleSalary(totalMonths) { return { days: lvAnnualDays(totalMonths) }; } // 規則在 leave-rules.js
function today(){ return lvLocalYmd(); } // leave-rules.js
// ===== 特補休結清（離職／身份轉換共用）=====
// 用戶 2026-08-28 定案：
//  ① 目標薪資月＝生效日 1 號→上個月、2 號以後→當月（settleTargetMonth，見 leave-settle.js）
//  ② 目標月已 submitted → 自動收回為草稿，提醒重送
//  ③ 目標月已 published → **不自動動它**（歷史不可變鐵則），改問要算哪個月：
//     選該月＝要求先自行退回薪資才能繼續；選下個月＝改列入下月
//  ④ 身份轉換（正職→工讀）採「折發後歸零」，與離職共用同一套流程
//  ⑤ 沒有餘額也要留痕 → 金額 0 一樣可確認，只是不動薪資

/**
 * 本月「應休未休補休」是否尚未處理
 * 條件與送審前檢查（submitSalary）完全相同，抽出來共用避免兩份實作漂掉。
 * 工讀（含以工讀計薪）沒有六日應休，一律跳過。
 * @returns {number} 尚未處理的應休未休天數；0＝已處理或不適用
 */
function unworkedPendingDays(empName) {
  const emp = empList.find(e => e.name === empName);
  if(!emp || effSalaryRole(emp) === ROLE_PART) return 0;
  const rec = getSalaryRecord(empName);
  if(!rec) return 0;
  const shortRest = Math.max(0, getMonthWeekendDays(currentMonth).total - calcMonthOffDays(empName, currentMonth));
  return (shortRest > 0 && !rec.unworkedAction) ? shortRest : 0;
}

/** 這位員工本月是否該結清（離職／轉工讀生效，且當月正是目標薪資月） */
function settleCaseOf(emp) {
  if(!emp) return null;
  if(emp.leaveSettledAt) return null;                       // 已結清過
  // ⚠️ 目標月（或它的下個月）都要出現（2026-11-19 修死路）：
  //    目標月薪資已發布時，結清視窗會叫人「切到下個月再結清」，但原本下個月不出現橫幅／按鈕
  //    → 永遠結不了（某正職 11/1 轉工讀，10 月已發布，11 月找不到結清入口）。
  const hit = t => t === currentMonth || settleNextMonth(t) === currentMonth;
  if(emp.status === '離職' && emp.retireDate) {
    const t = settleTargetMonth(emp.retireDate);
    if(hit(t)) return { kind:'離職', effectDate:emp.retireDate, targetMonth:t };
  }
  // 轉工讀：pendingRole 已生效或 payAsPartTime 生效日落在本月目標
  if(emp.partTimeFrom) {
    const t = settleTargetMonth(emp.partTimeFrom);
    if(hit(t)) return { kind:'轉工讀', effectDate:emp.partTimeFrom, targetMonth:t };
  }
  return null;
}

/** 頂部橫幅：列出本月需要結清的人 */
function renderLeaveSettleBanner() {
  const box = document.getElementById('leaveSettleBanner');
  if(!box) return;
  const rows = [];
  empList.forEach(emp => {
    const c = settleCaseOf(emp);
    if(c) rows.push({ emp, c });
  });
  if(!rows.length || !canEditSalary()) { box.style.display='none'; box.innerHTML=''; return; }
  box.innerHTML = `<div style="font-size:13px;font-weight:900;color:#b91c1c;margin-bottom:8px;">🧾 本月有 ${rows.length} 位需辦理特補休結清</div>`
    + rows.map(({emp,c}) => {
        const pend = unworkedPendingDays(emp.name);
        return `<div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-top:1px solid #fecaca;">
        <div style="flex:1;font-size:13px;font-weight:700;">${getDisplayName(emp.name)}<span style="font-size:12px;color:var(--text-muted);font-weight:600;"> · ${c.kind} ${c.effectDate} 生效</span>${
          pend > 0 ? `<div style="font-size:12px;color:#b91c1c;font-weight:800;margin-top:2px;">🚫 需先處理應休未休補休（${pend} 天）</div>` : ''}</div>
        <button onclick="openLeaveSettleModal('${emp.name.replace(/'/g,"\\'")}')" style="background:${pend>0?'#94a3b8':'var(--danger)'};color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:800;cursor:pointer;">${pend>0?'查看':'前往結清'}</button>
      </div>`; }).join('');
  box.style.display = 'block';
}

/** 試算（把薪資頁已載入的資料餵給 leave-settle.js 的純計算層） */
function buildSettleCalc(empName) {
  const emp = empList.find(e => e.name === empName);
  const c = settleCaseOf(emp);
  // 日薪用「舊身分最後一個月」的薪資：延到下個月結清時，本月已經是新身分（例：轉工讀後沒有底薪），
  // 要改讀上個月（＝目標月）那筆，否則日薪算成 0 或工讀基準。
  const late = c && c.targetMonth && c.targetMonth !== currentMonth;
  const rec = late ? (prevSalaryData.find ? prevSalaryData.find(r => r.empName === empName) : null) : getSalaryRecord(empName);
  const monthWage = parseFloat(rec?.baseSalary||0) + parseFloat(rec?.fullAttendBonus||0);
  const comp = compDataMap[empName];
  return calcLeaveSettle({
    batches: batchDataMap[empName] || [],
    annualUseDates: annualUseMap[empName],   // 特休逐日帳本（reloadLeaveDataFor 讀；讀不到是 undefined → 舊算法並標示）
    compRemaining: comp ? comp.totalRemaining : 0,
    monthWage,
    hireDate: ((leaveDataMap[emp?.name] || {}).firstHireDate && leaveDataMap[emp.name].hireDate) || emp?.startDate || null,   // 轉正的人從轉正日算
    effectDate: c ? c.effectDate : today(),
  });
}

/**
 * 重讀單一員工的特補休資料（特休批次＋補休餘額），直接更新 compDataMap／batchDataMap
 * ⚠️ 2026-08-29：結清 Modal 原本只讀記憶體，只要任何一條發放/撤回路徑忘了同步
 *    （或同步被 if(compDataMap[emp]) 跳過），Modal 就顯示舊數字——使用者實際踩到
 *    「補發後點進去仍是 0」。與其逐條補同步（今天已經漏過三次），不如在開啟時重讀：
 *    Modal 一次結清只開一兩次，多兩個讀取換掉一整類 bug。
 */
async function reloadLeaveDataFor(empName) {
  const year = currentMonth.split('-')[0], prevYear = String(parseInt(year) - 1);
  const [batchSnap, compSnap, compPrevSnap, annUseSnap] = await Promise.all([
    window.db.collection('employees').doc(empName).collection('leaveBatches').get().catch(()=>null),
    window.db.collection('employees').doc(empName).collection('comp').doc(year).get().catch(()=>null),
    window.db.collection('employees').doc(empName).collection('comp').doc(prevYear).get().catch(()=>null),
    window.db.collection('employees').doc(empName).collection('annualUsage').get().catch(()=>null)
  ]);
  // 結清試算的「已使用」以逐日帳本為準（批次上的 used 是快取，會是 0）
  if(annUseSnap) { const ds = []; annUseSnap.forEach(d => ds.push(d.id)); annualUseMap[empName] = ds; }
  else delete annualUseMap[empName];
  const batches = [];
  if(batchSnap) batchSnap.forEach(d => batches.push({ id:d.id, ...d.data() }));
  batchDataMap[empName] = batches.sort((a,b)=>(a.grantDate||'').localeCompare(b.grantDate||''));
  const cd = compSnap?.exists ? compSnap.data() : { earned:0, used:0 };
  const cpd = compPrevSnap?.exists ? compPrevSnap.data() : {};
  const carriedRem = (cpd.carried && !cpd.settled)
    ? Math.max(0,(cpd.earned||0)-(cpd.used||0)-(cpd.carriedUsed||0)) : 0;
  compDataMap[empName] = {
    current: { earned: cd.earned||0, used: cd.used||0, remaining: Math.max(0,(cd.earned||0)-(cd.used||0)), settled: cd.settled||false },
    carried: carriedRem > 0 ? { remaining: carriedRem, year: parseInt(prevYear), settled: cpd.settled||false } : null,
    totalRemaining: Math.max(0,(cd.earned||0)-(cd.used||0)) + carriedRem
  };
}

let _lsEmp = null, _lsCalc = null, _lsCase = null;
const annualUseMap = {};   // 員工 → 特休使用日期（annualUsage 文件 id），只給結清試算用
async function openLeaveSettleModal(empName) {
  const emp = empList.find(e => e.name === empName);
  if(!emp) { showToast('找不到員工'); return; }
  showLoading('讀取特補休資料…');
  if(!await alignBeforeSettle()) return;
  try { await reloadLeaveDataFor(empName); } catch(e) { /* 讀不到就用記憶體現有值 */ }
  hideLoading();
  _lsEmp = empName; _lsCase = settleCaseOf(emp); _lsCalc = buildSettleCalc(empName);
  const st = salaryData.status || 'draft';
  const nextYM = settleNextMonth(currentMonth);
  document.getElementById('lsTitle').textContent =
    `${_lsCase ? _lsCase.kind : ''}結清 — ${getDisplayName(empName)}`;

  // 薪資狀態處理
  let statusBlock = '';
  if(st === 'submitted') {
    statusBlock = `<div style="background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:12px;color:#9a3412;font-weight:700;">
      ⚠️ ${currentMonth} 薪資已送審。確認結清會<b>自動收回為草稿</b>，請記得重新送出。</div>`;
  } else if(st === 'published') {
    statusBlock = `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:12px;color:#b91c1c;font-weight:700;line-height:1.7;">
      🔒 ${currentMonth} 薪資<b>已發布</b>，系統不會自動更動已發布的薪資。請選擇要計入哪個月：
      <div style="margin-top:8px;display:flex;flex-direction:column;gap:6px;font-weight:600;color:#7f1d1d;">
        <label style="display:flex;gap:6px;align-items:flex-start;cursor:pointer;"><input type="radio" name="lsTarget" value="this" style="margin-top:3px;"><span>計入 <b>${currentMonth}</b>（需先自行「退回薪資」，退回後才能繼續）</span></label>
        <label style="display:flex;gap:6px;align-items:flex-start;cursor:pointer;"><input type="radio" name="lsTarget" value="next" checked style="margin-top:3px;"><span>計入下個月 <b>${nextYM}</b>（不動已發布的薪資）</span></label>
      </div></div>`;
  }

  const c = _lsCalc;
  const zero = c.totalDays <= 0;

  // 🚫 硬擋：應休未休沒處理就不能結清。
  //    當月的補休是在薪資頁手動發放的（_doGrantUnworked），你按下發放前那幾天根本不存在，
  //    先結清就會少折發，而且結清後餘額歸零、不可自動復原 → 錢就這樣少給了。
  //    只提示不夠（原本是灰字說明），必須擋住。
  const unworkedPend = unworkedPendingDays(empName);

  let warnBlock = '';
  if(c.totalDays > 0 && c.dailyWage <= 0) {
    // 日薪＝底薪＋全勤÷30。薪資記錄還沒建或底薪為 0 時，天數再多也會算成 0 元 → 靜靜少付。
    warnBlock += `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:12px;color:#b91c1c;font-weight:700;line-height:1.7;">
      ⚠️ 有 ${c.totalDays} 天可結清，但日薪算出來是 0（本月底薪＋全勤為 0）。<br>
      請先確認這位員工本月的薪資欄位已填寫，否則結清金額會是 0 元。</div>`;
  }
  if(c.notGranted > 0) {
    // 2026-11-20 使用者定案：批次沒發放的天數不自動計入，只提示，由人決定要不要先建批次。
    warnBlock += `<div style="background:#f1f5f9;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:12px;color:#475569;font-weight:700;line-height:1.7;">
      依年資可得 ${c.statutory} 天特休，其中 ${c.notGranted} 天批次未發放，不計入結清。<br>
      要結算這 ${c.notGranted} 天，請先到「員工特補休」建立批次再回來。</div>`;
  }
  document.getElementById('lsBody').innerHTML = `
    <div class="modal-sub">${_lsCase ? `${_lsCase.kind}生效日 ${_lsCase.effectDate}` : ''}　結清應計入 <b>${currentMonth}</b> 薪資</div>
    <div style="background:#f8fafc;border-radius:10px;padding:12px;font-size:13px;line-height:1.9;">
      <div style="display:flex;justify-content:space-between;"><span>特休可結清（${c.basis}）</span><b>${c.annualDays} 天</b></div>
      <div style="display:flex;justify-content:space-between;"><span>補休剩餘</span><b>${c.compDays} 天</b></div>
      <div style="display:flex;justify-content:space-between;border-top:1px solid #e2e8f0;margin-top:6px;padding-top:6px;"><span>合計</span><b>${c.totalDays} 天 × 日薪 ${c.dailyWage.toLocaleString()}</b></div>
    </div>
    ${unworkedPend > 0 ? `<div style="background:#fef2f2;border:1.5px solid var(--danger);border-radius:10px;padding:12px;margin:12px 0;font-size:12.5px;color:#b91c1c;font-weight:800;line-height:1.8;">
      🚫 無法結清：本月「應休未休補休」尚未處理（應休未休 ${unworkedPend} 天）。<br>
      <span style="font-weight:600;">當月補休是在薪資頁手動發放的，發放前那幾天不存在。先結清會少折發，而且結清後餘額歸零、不可自動復原。</span><br>
      請先在下方員工卡片完成「應休未休三選一」（發放／部分發放／不發放），再回來結清。</div>` : ''}
    ${warnBlock}
    ${zero ? `<div style="background:#f1f5f9;border-radius:10px;padding:10px 12px;margin:12px 0;font-size:12px;color:var(--text-muted);font-weight:700;">
      無未休特休／補休，結清金額 0 元。仍請確認一次留痕。</div>` : statusBlock}
    <div class="salary-row" style="margin-top:12px;">
      <span class="salary-row-label">結清金額（可修改）</span>
      <input id="lsAmount" type="number" class="salary-input" value="${c.amount}">
    </div>
    <details style="margin-top:10px;">
      <summary style="font-size:12px;color:var(--text-muted);font-weight:700;cursor:pointer;">計算方式</summary>
      <div style="font-size:12px;color:var(--text-muted);line-height:1.9;margin-top:6px;padding-left:4px;">
        ${c.explain.map(l=>`· ${l}`).join('<br>')}
      </div>
    </details>
    ${unworkedPend > 0
      ? `<button disabled style="width:100%;padding:12px;background:#e2e8f0;color:#94a3b8;border:none;border-radius:10px;font-size:14px;font-weight:800;margin-top:16px;cursor:not-allowed;">請先處理應休未休補休</button>`
      : `<button onclick="confirmLeaveSettle()" style="width:100%;padding:12px;background:var(--danger);color:white;border:none;border-radius:10px;font-size:14px;font-weight:800;margin-top:16px;cursor:pointer;">確認結清${zero?'（0 元）':''}</button>`}
    <button onclick="closeModal('leaveSettleModal')" style="width:100%;padding:10px;background:#f1f5f9;color:var(--text);border:none;border-radius:10px;font-size:13px;font-weight:700;margin-top:8px;cursor:pointer;">取消</button>`;
  openModal('leaveSettleModal');
}

// ⚠️ 防重複結清（2026-10-26）：某正職轉工讀的特休折現被加了兩次（$1,093 → $2,186，兩次寫入隔 47 分鐘），
//    折現是「加上去」（rec.annualLeaveEncash += …）不是覆寫，按兩次就付兩次。三層擋：
//    ① 執行中鎖住（連點）② 寫入前重讀主檔 leaveSettledAt 與帳本同生效日的結清紀錄（別的視窗／記憶體舊資料）
//    ③ 薪資記錄記 leaveSettleFor＝生效日（帳本紀錄被刪掉時②擋不住，那次就是這樣）
let _lsBusy = false;
async function confirmLeaveSettle() {
  if(_lsBusy) return;
  _lsBusy = true;
  try { await _confirmLeaveSettle(); } finally { _lsBusy = false; }
}
/**
 * 這個人這次（同一種類＋同一生效日）是不是已經結清過；是的話回傳說明文字
 * ⚠️ 要連「種類」一起比（2026-11-28 修）：某正職先辦離職（生效 12/01）並結清，後來改成轉工讀、生效日也是 12/01，
 *    只比生效日會把轉工讀當成同一次而擋掉，永遠結不了。
 *    已結清的批次與補休都已歸零，第二次只會結清之後新增的部分，不會重複付錢。
 */
async function leaveSettledAlready(empName, effectDate, kind) {
  const rec = getSalaryRecord(empName);
  // leaveSettleFor 新格式「種類 生效日」；舊資料只有生效日（不知道種類，照舊擋）
  if(effectDate && rec && (rec.leaveSettleFor === effectDate || (kind && rec.leaveSettleFor === `${kind} ${effectDate}`))) return `${currentMonth} 薪資已經計入這次結清的金額`;
  const empSnap = await window.db.collection('stores').doc(currentStore).collection('employees').doc(empName).get();
  const ed = empSnap.exists ? empSnap.data() : {};
  if(ed.leaveSettledAt) return `${ed.leaveSettledAt} 已經結清過（計入 ${ed.leaveSettledMonth||'—'} 薪資）`;
  if(effectDate) {
    const logSnap = await window.db.collection('employees').doc(empName).collection('leaveLog').get();
    let hit = null;
    logSnap.forEach(d => (d.data().records||[]).forEach(r => {
      if(r && r.type==='settle' && String(r.note||'').includes(kind ? `${kind}特補休結清（生效日 ${effectDate}）` : `生效日 ${effectDate}`)) hit = r;
    }));
    if(hit) return `${hit.date} 已經辦過這次（${kind||''}生效日 ${effectDate}）的結清`;
  }
  return '';
}
async function _confirmLeaveSettle() {
  const empName = _lsEmp, c = _lsCalc;
  if(!empName || !c) return;
  try {
    const done = await leaveSettledAlready(empName, _lsCase && _lsCase.effectDate, _lsCase && _lsCase.kind);
    if(done) { await uiAlert(`不能重複結清：${getDisplayName(empName)} ${done}。\n\n如果金額有誤或要補發，請聯絡管理員調整（薪資畫面上的特休折現、補休折現不能直接改），不要再結清一次。`); return; }
  } catch(e) { showToast('❌ 讀不到結清紀錄，請稍後再試：' + e.message); return; }
  const amount = Math.round(parseFloat(document.getElementById('lsAmount').value) || 0);
  const st = salaryData.status || 'draft';

  // 硬擋（UI 已停用按鈕，這裡再擋一次，避免 console 直接呼叫繞過）
  const _pend = unworkedPendingDays(empName);
  if(_pend > 0) {
    await uiAlert(`無法結清：${getDisplayName(empName)} 本月「應休未休補休」尚未處理（應休未休 ${_pend} 天）。\n\n請先完成「應休未休三選一」再回來結清，否則會少折發。`);
    return;
  }

  // 已發布：依選擇決定。選「計入本月」但尚未退回 → 擋住，不代為更動已發布薪資。
  // ⚠️ 金額 0 例外：0 元不會動到薪資記錄，只寫 leaveLog 留痕，沒有更動已發布薪資的問題，
  //    不該被擋住（否則「確認無未休特補休」這個留痕動作在已發布的月份永遠做不了）。
  if(st === 'published' && amount > 0) {
    const pick = (document.querySelector('input[name=lsTarget]:checked')||{}).value || 'next';
    if(pick === 'this') {
      await uiAlert(`${currentMonth} 薪資仍為「已發布」。\n\n請先由加盟主在本頁按「退回」，退回後再回來結清。\n（系統不會自行更動已發布的薪資）`);
      return;
    }
    await uiAlert(`請切換到 ${settleNextMonth(currentMonth)} 月薪資後再執行結清，金額會計入該月。`);
    return;
  }

  // 金額低於系統試算 → 需填原因並留痕。
  // 系統的預設值是依勞基法 §38／施行細則 §24 算出的法定應得；調降是雇主的決定，
  // 責任也在雇主，所以要把「系統算多少、實際給多少、誰改的、為什麼」一起存起來。
  // （調整未必是少給：底薪＋全勤以外可能有其他應計入平均工資的項目、或部分已另行給付。）
  let diffReason = '';
  const diff = c.amount - amount;
  if(diff > 0) {
    diffReason = await uiPrompt(
      `⚠️ 你填的金額比系統試算少 $${diff.toLocaleString()}。\n\n`
      + `系統試算 $${c.amount.toLocaleString()}（特休 ${c.annualDays} 天＋補休 ${c.compDays} 天 × 日薪 ${c.dailyWage.toLocaleString()}）\n`
      + `實際結清 $${amount.toLocaleString()}\n\n`
      + `請填寫調整原因（會連同差額一併存檔備查）：`, '');
    if(diffReason === null) return;
    if(!diffReason.trim()) { await uiAlert('調降金額必須填寫原因。'); return; }
  }

  if(!(await uiConfirm(`確認為 ${getDisplayName(empName)} 結清特補休？\n\n特休 ${c.annualDays} 天、補休 ${c.compDays} 天，金額 $${amount.toLocaleString()}\n${diff>0?`（系統試算 $${c.amount.toLocaleString()}，差額 $${diff.toLocaleString()} 已記錄原因）\n`:''}${amount>0?'金額將計入本月薪資的「特休折現／補休折現」。\n':''}結清後餘額歸零，且不可自動復原。`))) return;

  showLoading('結清中...');
  try {
    const now = today();
    const note = `${_lsCase?_lsCase.kind:'結清'}特補休結清（生效日 ${_lsCase?_lsCase.effectDate:now}）`;
    // 1) 特休批次標記已結清
    for(const item of c.items) {
      await window.db.collection('employees').doc(empName).collection('leaveBatches').doc(item.batchId).update({
        settled:true, settledAt:now, settledDays:item.days,
        settlePay: c.totalDays>0 ? Math.round(amount * item.days / c.totalDays) : 0,
        settledNote:`${currentMonth} ${note}`
      });
    }
    // 2) 補休折發後要真的從餘額扣掉
    // ⚠️ 不能只在 comp/{年} 標 settled（2026-08-29 修）：全系統有 8 處在算補休餘額，
    //    公式都是 earned - used、**都不看 settled**（只有「遞延」那段才看）。
    //    只標旗標的話員工端餘額不變 → 領了折發工資還能拿那天去劃休＝重複給付。
    //    正解是走既有的帳本模型：寫一筆 comp_cancel（來源 settle）再 recalcComp()，
    //    earned 自然下降，那 8 個讀取端一行都不用改。
    //    （comp_cancel 在 leave-page.js 的顯示對照表本來就叫「補休結算」，語意吻合；
    //      unworkedGrantedNet() 只認 source==='unworked_revoke'，不會誤判成應休未休撤回。）
    if(c.compDays > 0) {
      const year = currentMonth.split('-')[0];
      const curRem = compDataMap[empName]?.current?.remaining || 0;
      const carried = compDataMap[empName]?.carried;
      if(curRem > 0) {
        await window.db.collection('employees').doc(empName).collection('leaveLog').doc(currentMonth).set({
          records: firebase.firestore.FieldValue.arrayUnion({ ts: Date.now(),
            date: now, type:'comp_cancel', source:'settle', days: curRem,
            note: `${note}：補休 ${curRem} 天折發工資`,
            savedBy: currentUser.displayName || currentUser.empName
          })
        }, { merge:true });
        await recalcComp(empName, year);   // 會重算並寫回 comp/{年}.earned/used
      }
      // 遞延年度：記在去年 12/31 的帳本（見 settleCarriedComp）。原本是標 comp/{去年}.settled，
      //    但那會把「今年已經從遞延扣掉的天數」改算成扣今年的 → 今年補休被少算（2026-10-26 修）
      if(carried && carried.remaining > 0) await settleCarriedComp(empName, carried.year, carried.remaining, `${note}：去年遞延補休 ${carried.remaining} 天折發工資`);
      // 稽核旗標（earned/used 已由 recalcComp 寫好，這裡不可再覆蓋）
      await window.db.collection('employees').doc(empName).collection('comp').doc(year)
        .set({ settled:true, settledAt:now, settledDays:c.compDays }, { merge:true });
    }
    // 3) leaveLog 留痕（金額 0 也要留）
    await window.db.collection('employees').doc(empName).collection('leaveLog').doc(currentMonth).set({
      records: firebase.firestore.FieldValue.arrayUnion({ ts: Date.now(),
        date:now, type:'settle', days:c.totalDays,
        note:`${note}：特休 ${c.annualDays} 天（${c.basis}）、補休 ${c.compDays} 天，計 $${amount.toLocaleString()}`
          + (c.notGranted>0 ? `｜另有 ${c.notGranted} 天批次未發放、未計入` : '')
          + (diff>0 ? `｜系統試算 $${c.amount.toLocaleString()}，調整 -$${diff.toLocaleString()}：${diffReason.trim()}` : ''),
        calcAmount: c.amount, actualAmount: amount, diffAmount: diff,
        diffReason: diff>0 ? diffReason.trim() : '',
        calcAnnualDays: c.annualDays, calcCompDays: c.compDays, calcDailyWage: c.dailyWage,
        notGrantedDays: c.notGranted || 0,
        savedBy: currentUser.displayName || currentUser.empName
      })
    }, { merge:true });
    // 4) 員工主檔記結清時間（避免重複結清）
    const empRef = window.db.collection('stores').doc(currentStore).collection('employees').doc(empName);
    // ⚠️ 這份文件員工端讀得到（my-salary.html 會整包撈 stores/{店}/employees），
    //    所以只放「有沒有結清過、哪個月」這種判重用的最小資訊。
    //    試算金額／差額／調整原因／經手人一律只寫 leaveLog（員工端不讀）。
    await empRef.set({ leaveSettledAt:now, leaveSettledMonth:currentMonth }, { merge:true });
    const _e = empList.find(e=>e.name===empName); if(_e) _e.leaveSettledAt = now;

    // 5) 金額寫進薪資（0 元不動薪資）；已送審則自動收回
    if(amount > 0) {
      let rec = getSalaryRecord(empName);
      if(!rec){ rec = buildDefaultRecord(_e); salaryData.records.push(rec); }
      // ⚠️ 折現金額要進專屬欄位，不是「其他獎金」（2026-08-29 修，用戶指正）：
      //    薪資表單本來就有唯讀的「特別假津貼」與「補休結算金額」兩列，提示寫著
      //    「請先至特補休系統結算才會匯入」——就是為這件事準備的；
      //    薪資單也會印成獨立的「特休折現」「補休折現」兩列（salary-page.js:1288/1290），
      //    而既有的年度折現流程（:964）本來就是這樣寫。我照 confirmCarrySettle 抄成
      //    otherBonus 是錯的，會讓折現混進雜項、匯出與分析也分不出來。
      //    金額若被手動調整過，依天數比例拆分到兩個欄位。
      const _annualAmt = (c.annualDays > 0 && c.totalDays > 0)
        ? Math.round(amount * c.annualDays / c.totalDays) : 0;
      const _compAmt = amount - _annualAmt;
      if(_annualAmt > 0) rec.annualLeaveEncash = (parseFloat(rec.annualLeaveEncash||0)) + _annualAmt;
      if(_compAmt   > 0) rec.compLeaveEncash   = (parseFloat(rec.compLeaveEncash||0))   + _compAmt;
      if(_lsCase && _lsCase.effectDate) rec.leaveSettleFor = `${_lsCase.kind} ${_lsCase.effectDate}`;   // 防重複第③層（種類＋生效日）
      if(st === 'submitted') {
        salaryData.status = 'draft';
        salaryData.recalledAt = new Date().toISOString();
        salaryData.recalledBy = currentUser.displayName || currentUser.empName;
        salaryData.recallReason = '特補休結清後金額異動，需重新送出';
      }
      // ⚠️ 不能用 triggerAutoSave()（2026-08-29 修）：它是 2 秒 debounce，
      //    而下面緊接著 await loadSalaryData() 會從 Firestore 重載並覆蓋 salaryData，
      //    記憶體裡剛加上去的 otherBonus 還沒寫出去就被丟掉 →
      //    leaveLog／補休餘額都正確更新了，只有薪資金額停在 0（用戶回報）。
      //    改成清掉 debounce、同步等寫入完成再重載。
      clearTimeout(autoSaveTimer);
      await autoSaveDraft();
    }
    hideLoading();
    closeModal('leaveSettleModal');
    await loadSalaryData();
    showToast(amount>0
      ? (st==='submitted' ? `✅ 已結清 $${amount.toLocaleString()}，薪資已收回為草稿，請重新送出` : `✅ 已結清 $${amount.toLocaleString()}，已計入本月「特休／補休折現」`)
      : '✅ 已確認無未休特補休（0 元），已留存紀錄');
  } catch(e) { hideLoading(); showToast('❌ 結清失敗：' + e.message); }
}

// ===== 特補休到期結算（2026-10-26）=====
// 特休批次到期（含遞延過、隔年到期的）、補休年底到期（12 月薪資）：在這裡辦理，金額直接寫進當月「特休折現／補休折現」。
// 原本：特補休頁的「結算」只把批次標成已結算、跳一句「請在薪資系統中手動計入」→ 忘了加就少發，畫面上卻顯示已結算；
//      1 月的「遞延假結算」只有一條橫幅、沒有任何按鈕（confirmCarrySettle 從沒被呼叫），天數還讀批次 used 快取。
// 天數：特休用存摺（leave-passbook.js）算的「到期那天還剩幾天」；補休用 compDataMap（後端依帳本自動校正的統計欄）。
// 本月要辦轉工讀／離職結清的人不列在這裡——那邊會一次結清全部，兩邊都列會付兩次。
function expiryMonthEnd() {
  const [y, m] = currentMonth.split('-').map(Number);
  return `${currentMonth}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}
/** 薪資單特休三個數字（算到本薪資月最後一天）；沒批次回 null */
function payslipAnnual(empName) {
  if(typeof pbPayslipAnnual !== 'function') return null;
  return pbPayslipAnnual(batchDataMap[empName] || [], annualUseMap[empName] || [], expiryMonthEnd());
}
// 同一年的補休可以結算不只一次：結算後才發的國定假日補休（例：12/9 結算、12/18 發布班表又發 12/25 那天）。
// 原本整年只有一把 key「comp:年」，結算過就再也不列 → 剩的天數換不了錢（2026-12-30 店長回報）。
// 第 2 次起 key 加序號；序號看帳本已結算幾次，兩個視窗同時辦會拿到同一把 key，仍然擋得住重複付款。
let compSettleSeq = {};          // 員工 → { 年: 帳本已結算幾次 }
let leaveLoadFail = new Set();   // 特補休資料沒讀齊的人：不給結算（少讀使用紀錄會多付）
function compSettleCount(leaveLogSnap, year) {
  const keys = new Set();
  if(leaveLogSnap) leaveLogSnap.forEach(d => (d.data().records || []).forEach(r => {
    if(r && r.type === 'comp_cancel' && r.expiryKey && String(r.expiryKey).split('#')[0] === `comp:${year}`) keys.add(r.expiryKey);
  }));
  return keys.size;
}
function compSettleKey(year, seq) { return seq > 0 ? `comp:${year}#${seq + 1}` : `comp:${year}`; }
function expiryItemsOf(empName) {
  const emp = empList.find(e => e.name === empName);
  if(!emp || settleCaseOf(emp) || emp.leaveSettledAt) return [];
  // 加盟主本人不列（使用者定案：加盟主本人特休不折現；老闆儀表板未休假估算同樣排除）
  if(String(emp.role || '').includes('加盟主')) return [];
  const items = [], end = expiryMonthEnd(), year = currentMonth.slice(0, 4);
  const batches = batchDataMap[empName] || [];
  if(batches.length && typeof pbAnnualBook === 'function') {
    const bk = pbAnnualBook({ batches, usage: (annualUseMap[empName] || []).map(d => ({ date: d })), logs: [], schedule: [], today: today() });
    batches.forEach(b => {
      const exp = pbExpireOf(b);
      if(b.settled || !exp || exp > end) return;
      const days = bk.remAtExpire[b.id] != null ? bk.remAtExpire[b.id] : (bk.batchRem[b.id] || 0);
      if(days > 0) items.push({ key: `batch:${b.id}`, kind: 'annual', batchId: b.id, days, label: `特休「${b.label || b.note || '批次'}」${exp.slice(5).replace('-', '/')} 到期${b.carried ? '（遞延過）' : ''}` });
    });
  }
  // 去年補休沒結算也沒遞延：跨年後每個月都列，直到處理（2026-12-30）
  const od = compDataMap[empName]?.overdue;
  if(od) items.push({ key: compSettleKey(od.year, compSettleSeq[empName]?.[od.year] || 0), kind: 'comp', year: od.year, days: od.remaining, label: `${od.year} 年補休 12/31 已到期（逾期）` });
  if(currentMonth.endsWith('-12')) {
    const cd = compDataMap[empName];
    if(cd && cd.carried && cd.carried.remaining > 0)
      items.push({ key: `compCarried:${cd.carried.year}`, kind: 'compCarried', year: cd.carried.year, days: cd.carried.remaining, label: `去年遞延補休 12/31 到期（不能再遞延）` });
    if(cd && cd.current && !cd.current.settled && !cd.current.carriedOut && cd.current.remaining > 0)
      items.push({ key: compSettleKey(year, compSettleSeq[empName]?.[year] || 0), kind: 'comp', year, days: cd.current.remaining, label: `${year} 年補休 12/31 到期` });
  }
  const rec = getSalaryRecord(empName), done = (rec && rec.expirySettled) || [];
  return items.filter(it => !done.includes(it.key));
}

/**
 * 送出／發布前：本月（含）以前到期的特休、補休一定要先結算或遞延（使用者 2026-12-30 定案，直接擋下）。
 * 重讀正式資料再判斷；讀不完整也擋，不能當成沒有。回 true＝可以繼續。
 */
async function expiryAllHandled(action) {
  showLoading('檢查特補休到期…');
  try { await loadLeaveData(); } catch(e) { leaveLoadFail.add('*'); }
  hideLoading();
  if(leaveLoadFail.size) { await uiAlert(`❌ 特補休資料沒讀完整，薪資先不能${action}，請確認網路後再試一次。`); return false; }
  renderExpirySettleBanner();
  const rows = empList.map(e => ({ n: getDisplayName(e.name), its: expiryItemsOf(e.name) })).filter(r => r.its.length);
  if(!rows.length) return true;
  await uiAlert(`⏰ 有 ${rows.length} 位的特休／補休到期還沒處理，薪資不能${action}：\n\n`
    + rows.map(r => `• ${r.n}：${r.its.map(i => `${i.label}，剩 ${i.days} 天`).join('；')}`).join('\n')
    + `\n\n每一筆都要選一種：\n・折發工資 → 這頁上方橘色區塊按「結算」\n・遞延 → 到特補休頁按「遞延」`);
  document.getElementById('expirySettleBanner')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  return false;
}

function renderExpirySettleBanner() {
  const box = document.getElementById('expirySettleBanner');
  if(!box) return;
  const rows = [];
  empList.forEach(emp => { const its = expiryItemsOf(emp.name); if(its.length) rows.push({ emp, its }); });
  if(!rows.length || !canEditSalary()) { box.style.display = 'none'; box.innerHTML = ''; return; }
  box.innerHTML = `<div style="font-size:13px;font-weight:900;color:#b45309;margin-bottom:4px;">⏰ 本月有 ${rows.length} 位特補休到期要結算</div>
    <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">按「結算」金額會自動計入本月特休／補休折現；要遞延的請到特補休頁</div>`
    + rows.map(({ emp, its }) => `<div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-top:1px solid #fde68a;">
        <div style="flex:1;font-size:13px;font-weight:700;">${getDisplayName(emp.name)}<div style="font-size:12px;color:var(--text-muted);font-weight:600;">${its.map(i => `${i.label}・剩 ${i.days} 天`).join('<br>')}</div></div>
        <button onclick="openExpirySettleModal('${emp.name.replace(/'/g, "\\'")}')" style="background:var(--warn);color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:800;cursor:pointer;">結算</button>
      </div>`).join('');
  box.style.display = 'block';
}

let _exEmp = null, _exItems = null, _exBusy = false;
async function openExpirySettleModal(empName) {
  showLoading('讀取特補休資料…');
  if(!await alignBeforeSettle()) return;
  try { await loadLeaveData(); } catch(e) { /* 讀不到就用記憶體現有值 */ }
  hideLoading();
  if(leaveLoadFail.has(empName)) { await uiAlert('特補休資料沒讀完整，先不能結算，請確認網路後再試一次。'); return; }
  const items = expiryItemsOf(empName);
  if(!items.length) { showToast('已經沒有要結算的項目'); renderExpirySettleBanner(); return; }
  const rec = getSalaryRecord(empName), emp = empList.find(e => e.name === empName);
  // 工讀沒有底薪：日薪＝時薪×8（同老闆儀表板未休假估算）；正職＝(底薪＋全勤)÷30（同轉工讀結清）
  const isPT = lvIsPayPartTime(rec || emp);
  const dailyWage = isPT ? Math.round((parseFloat(rec?.wage || emp?.wage || 0)) * 8)
    : settleDailyWage(parseFloat(rec?.baseSalary || 0) + parseFloat(rec?.fullAttendBonus || 0));
  _exEmp = empName; _exItems = items;
  const total = items.reduce((a, i) => a + i.days, 0), amount = Math.round(total * dailyWage);
  document.getElementById('lsTitle').textContent = `特補休到期結算：${getDisplayName(empName)}`;
  document.getElementById('lsBody').innerHTML = `
    ${items.map(i => `<div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0;border-bottom:1px solid var(--border);"><span>${i.label}</span><b>${i.days} 天</b></div>`).join('')}
    <div style="font-size:12px;color:var(--text-muted);margin-top:8px;">日薪 ${dailyWage.toLocaleString()}（${isPT ? '時薪 × 8' : '底薪＋全勤 ÷ 30'}）× ${total} 天</div>
    <div style="margin-top:10px;"><label style="font-size:12px;font-weight:700;">結算金額</label>
      <input id="exAmount" type="number" class="salary-input" value="${amount}" data-calc="${amount}"></div>
    <button onclick="confirmExpirySettle()" style="width:100%;padding:12px;background:var(--warn);color:white;border:none;border-radius:10px;font-size:14px;font-weight:800;margin-top:16px;cursor:pointer;">確認結算 $<span id="exAmtShow">${amount.toLocaleString()}</span></button>
    <button onclick="closeModal('leaveSettleModal')" style="width:100%;padding:10px;background:#f1f5f9;color:var(--text);border:none;border-radius:10px;font-size:13px;font-weight:700;margin-top:8px;cursor:pointer;">取消</button>`;
  const inp = document.getElementById('exAmount');
  if(inp) inp.oninput = () => { document.getElementById('exAmtShow').textContent = (Math.round(parseFloat(inp.value) || 0)).toLocaleString(); };
  openModal('leaveSettleModal');
}

// 防重複：執行中鎖住；寫入前重讀批次／帳本確認還沒結算；薪資記錄記 expirySettled（同 confirmLeaveSettle 的做法）
async function confirmExpirySettle() {
  if(_exBusy) return;
  _exBusy = true;
  try { await _confirmExpirySettle(); } finally { _exBusy = false; }
}
async function _confirmExpirySettle() {
  const empName = _exEmp, items = _exItems;
  if(!empName || !items || !items.length) return;
  const st = salaryData.status || 'draft';
  if(st === 'published') { await uiAlert(`${currentMonth} 薪資已發布，系統不會自行更動。\n\n請切換到下個月薪資辦理（到期項目會一直列著），或先由加盟主「退回」本月。`); return; }
  const inp = document.getElementById('exAmount');
  const amount = Math.round(parseFloat(inp?.value) || 0), calc = parseFloat(inp?.dataset.calc) || 0;
  if(amount < 0) { await uiAlert('金額不能是負數'); return; }
  let diffReason = '';
  if(amount < calc) {
    diffReason = await uiPrompt(`你填的金額比試算少 $${(calc - amount).toLocaleString()}，請填原因（會存檔備查）：`, '');
    if(diffReason === null) return;
    if(!diffReason.trim()) { await uiAlert('調降金額必須填寫原因。'); return; }
  }
  const _done = (getSalaryRecord(empName)?.expirySettled) || [];
  const _hit = items.find(i => _done.includes(i.key));
  if(_hit) { await uiAlert(`不能重複結算：${_hit.label} 已經計入 ${currentMonth} 薪資。`); return; }
  const empRef = window.db.collection('employees').doc(empName);
  // 重讀：別的視窗可能已經結算過
  try {
    for(const it of items) {
      if(it.kind === 'annual') {
        const b = await empRef.collection('leaveBatches').doc(it.batchId).get();
        if(!b.exists || b.data().settled) { await uiAlert(`不能重複結算：${it.label} 已經結算過（或已刪除），請重新整理。`); return; }
      }
    }
    // 補休：依帳本重算後天數要跟視窗上的一樣、而且沒有被遞延（統計欄慢一步或別的視窗改過，會多付）
    for(const it of items) {
      if(it.kind !== 'comp') continue;
      await recalcComp(empName, it.year);
      const c = await empRef.collection('comp').doc(String(it.year)).get(), cd = c.exists ? c.data() : {};
      if(cd.carried === true && !cd.settled) { await uiAlert(`${it.year} 年補休已經遞延到明年，不能結算。\n\n要改成折發工資，請先到特補休頁「取消遞延」。`); return; }
      if((cd.earned || 0) - (cd.used || 0) !== it.days) { await uiAlert('補休天數剛剛有變動，請關掉這個視窗再按一次「結算」。'); return; }
    }
    const logs = await empRef.collection('leaveLog').get();
    let dup = null;
    logs.forEach(d => (d.data().records || []).forEach(r => { if(r && r.expiryKey && items.some(i => i.key === r.expiryKey)) dup = r; }));
    if(dup) { await uiAlert(`不能重複結算：${dup.date} 已經辦過（${dup.note || ''}），請重新整理。`); return; }
  } catch(e) { showToast('❌ 讀不到結算紀錄，請稍後再試：' + e.message); return; }

  const total = items.reduce((a, i) => a + i.days, 0);
  if(!(await uiConfirm(`確認結算 ${getDisplayName(empName)}：\n${items.map(i => `・${i.label} ${i.days} 天`).join('\n')}\n\n共 $${amount.toLocaleString()}，計入 ${currentMonth} 薪資。\n結算後不可自動復原。`))) return;
  showLoading('結算中...');
  try {
    const now = today(), who = currentUser.displayName || currentUser.empName, year = currentMonth.slice(0, 4);
    const pay = it => total > 0 ? Math.round(amount * it.days / total) : 0;
    let annualAmt = 0, compAmt = 0;
    for(const it of items) {
      const p = pay(it);
      if(it.kind === 'annual') {
        annualAmt += p;
        await empRef.collection('leaveBatches').doc(it.batchId).update({
          settled: true, settledAt: now, settledDays: it.days, settlePay: p, settledBy: who, settledNote: `${currentMonth} 到期結算（折發工資）` });
      } else if(it.kind === 'comp') {
        compAmt += p;
        // 補休要真的從餘額扣掉：記 comp_cancel（來源 settle），各頁算餘額都看帳本（同 confirmLeaveSettle 的做法）。
        // 12 月薪資常在隔年 1 月初做 → 日期不能超過該年 12/31，否則記到隔年去
        const d = now <= `${it.year}-12-31` ? now : `${it.year}-12-31`;
        await empRef.collection('leaveLog').doc(d.slice(0, 7)).set({ records: firebase.firestore.FieldValue.arrayUnion({
          ts: Date.now(), date: d, type: 'comp_cancel', source: 'settle', days: it.days, expiryKey: it.key,
          note: `補休年度結算（${it.year}）：${it.days} 天折發工資 $${p.toLocaleString()}`, savedBy: who }) }, { merge: true });
        await recalcComp(empName, it.year);
      } else if(it.kind === 'compCarried') {
        compAmt += p;
        await settleCarriedComp(empName, it.year, it.days, `去年遞延補休結算（${it.year} 年度）：${it.days} 天折發工資 $${p.toLocaleString()}`, it.key);
      }
    }
    // 留痕（金額、試算、調整原因、經手人）：只寫 leaveLog（員工端薪資頁讀不到），同 confirmLeaveSettle
    await empRef.collection('leaveLog').doc(currentMonth).set({ records: firebase.firestore.FieldValue.arrayUnion({
      ts: Date.now() + 1, date: now, type: 'expiry_settle', days: total, expiryKeys: items.map(i => i.key),
      note: `${currentMonth} 特補休到期結算：${items.map(i => `${i.label} ${i.days} 天`).join('、')}，計 $${amount.toLocaleString()}` + (diffReason ? `｜試算 $${calc.toLocaleString()}，調整原因：${diffReason.trim()}` : ''),
      calcAmount: calc, actualAmount: amount, savedBy: who }) }, { merge: true });

    let rec = getSalaryRecord(empName);
    if(!rec) { rec = buildDefaultRecord(empList.find(e => e.name === empName)); salaryData.records.push(rec); }
    if(annualAmt > 0) rec.annualLeaveEncash = (parseFloat(rec.annualLeaveEncash || 0)) + annualAmt;
    if(compAmt > 0)   rec.compLeaveEncash   = (parseFloat(rec.compLeaveEncash || 0)) + compAmt;
    rec.expirySettled = [...new Set([...(rec.expirySettled || []), ...items.map(i => i.key)])];   // 防重複第③層
    if(st === 'submitted') {
      salaryData.status = 'draft';
      salaryData.recalledAt = new Date().toISOString();
      salaryData.recalledBy = who;
      salaryData.recallReason = '特補休到期結算後金額異動，需重新送出';
    }
    clearTimeout(autoSaveTimer);
    await autoSaveDraft();
    hideLoading();
    closeModal('leaveSettleModal');
    await loadSalaryData();
    showToast(st === 'submitted' ? `✅ 已結算 $${amount.toLocaleString()}，薪資已收回為草稿，請重新送出` : `✅ 已結算 $${amount.toLocaleString()}，已計入本月特休／補休折現`);
  } catch(e) { hideLoading(); showToast('❌ 結算失敗：' + e.message); }
}

// 去年遞延的補休結算：在「去年 12/31」記一筆 comp_cancel（carrySettle），後端依帳本重算 comp/{去年}.earned → 遞延剩餘自動扣掉。
// 不用 comp/{去年}.settled 旗標：那會把今年已經從遞延扣的天數改算成扣今年的（今年補休少算）。
async function settleCarriedComp(empName, carriedYear, days, note, key) {
  const y = String(carriedYear), d = `${y}-12-31`;
  await window.db.collection('employees').doc(empName).collection('leaveLog').doc(`${y}-12`).set({ records: firebase.firestore.FieldValue.arrayUnion({
    ts: Date.now(), date: d, type: 'comp_cancel', source: 'settle', carrySettle: true, settledAt: today(), days,
    note, savedBy: currentUser.displayName || currentUser.empName, ...(key ? { expiryKey: key } : {}) }) }, { merge: true });
  await recalcComp(empName, y);
  await recalcComp(empName, String(parseInt(y) + 1));
}

// ===== 應休未休換薪資（2026-12-13）=====
// 一天＝休息日上 8 小時：前 2 小時 ×1.34、第 3～8 小時 ×1.67（照平日加班 ×1.34 的寫法），
// 合計 12.70 小時。時薪＝加班費計算基礎 ⌈(底薪＋全勤基準＋其他基準)÷240⌉＝法定平日每小時工資額；
// 平日加班的「自訂」時薪不套用（使用者 2026-12-13 定案：自訂沒勾 ×1.34 時可能已含加成，再乘會多算）。
// 「另再加給」：月薪已含休息日不上班的那天工資，上班要再全額加 12.70 小時，不扣當天本薪。
// 金額加進 restDayOtPay（休息日加班費），應發／匯出／儀表板都已經算這欄；取消時扣回。
const UNWORKED_PAY_HOURS_X100 = 2*134 + 6*167;   // 1270＝12.70 小時（用整數避免浮點讓無條件進位多 1 元）
function unworkedPayRate(rec) {
  return Math.ceil(hourlyRate(rec));
}
function unworkedPayAmount(rec, days) {
  return Math.ceil(Math.round(unworkedPayRate(rec) * UNWORKED_PAY_HOURS_X100 * days) / 100);
}
/** 把換薪資的金額從休息日加班費扣回（取消重選／撤回時用）；手填在同一欄的其他金額保留 */
function undoUnworkedPay(rec) {
  const amt = parseFloat(rec.unworkedPayAmt) || 0, d = parseFloat(rec.unworkedPayDays) || 0;
  if(amt > 0) rec.restDayOtPay = Math.max(0, (parseFloat(rec.restDayOtPay)||0) - amt);
  if(d > 0) rec.restDayOtHours = Math.max(0, (parseFloat(rec.restDayOtHours)||0) - d*8);
  rec.unworkedPayDays = 0;
  rec.unworkedPayAmt = 0;
}
/** 休息日加班費的算式（一行一步），按鈕輸入框與結果區塊共用 */
function unworkedPayFormulaLines(rec, days) {
  const r = unworkedPayRate(rec);
  const f = x => (Math.round(x*100)/100).toLocaleString();
  const lines = [];
  const b = parseFloat(rec.baseSalary)||0, fa = parseFloat(rec.fullAttendBase)||0, o = parseFloat(rec.otherBase)||0;
  lines.push(`時薪＝加班費計算基礎（底薪 ${b.toLocaleString()}＋全勤基準 ${fa.toLocaleString()}＋其他基準 ${o.toLocaleString()}）÷ 240`);
  lines.push(`　　＝ ${f((b + fa + o) / 240)} → 無條件進位 $${r}`);
  if(rec.customOtEnabled === true) lines.push('（平日加班的「自訂」時薪不套用在休息日加班費）');
  const a1 = r*1.34*2, a2 = r*1.67*6;
  lines.push(`前 2 小時：${f(r)} × 1.34 × 2 ＝ ${f(a1)}`);
  lines.push(`第 3～8 小時：${f(r)} × 1.67 × 6 ＝ ${f(a2)}`);
  lines.push(`每天 ${f(a1+a2)}${days > 1 ? ` × ${days} 天 ＝ ${f((a1+a2)*days)}` : ''} → 無條件進位 $${unworkedPayAmount(rec, days).toLocaleString()}`);
  return lines;
}


function applyUnworkedPay(rec, days) {
  undoUnworkedPay(rec);   // 防重複加
  const amt = unworkedPayAmount(rec, days);
  rec.restDayOtPay = (parseFloat(rec.restDayOtPay)||0) + amt;
  rec.restDayOtHours = (parseFloat(rec.restDayOtHours)||0) + days*8;
  rec.unworkedPayDays = days;
  rec.unworkedPayAmt = amt;
  return amt;
}

// ===== 應休未休處理（發補休／部分／換薪資／不發）=====
function cancelUnworkedAction(empName) {
  const rec = getSalaryRecord(empName);
  if(!rec) return;
  // 若已實際寫入補休，先執行撤回（撤回成功時會一併扣回換薪資的金額）
  if(rec.unworkedCompGranted) {
    confirmCompEarned(empName); // 撤回模式
    return;
  }
  undoUnworkedPay(rec);
  rec.unworkedAction = null;
  rec.unworkedCompDays = 0;
  rec.unworkedCompGranted = false;
  triggerAutoSave();
  const emp = empList.find(e => e.name === empName);
  if(emp) {
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
  }
}

async function doUnworkedAction(empName, action, maxDays) {
  const rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName);
  if(!rec || !emp) return;

  if(action === 'none') {
    // 不發放：直接標記
    if(!(await uiConfirm(`確認 ${getDisplayName(empName)} 本月應休未休 ${maxDays} 天「不發放補休」？`))) return;
    rec.unworkedAction = 'none';
    rec.unworkedCompDays = 0;
    rec.unworkedCompGranted = false;
    triggerAutoSave();
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
    showToast('已標記為不發放');
    return;
  }

  if(action === 'pay') {
    // 換薪資：可跟補休混用（X 天換薪資，剩下的發補休或不發）
    if(unworkedPayRate(rec) <= 0) { await uiAlert('加班費計算基礎是 0，請先填底薪或設定加班費計算基礎'); return; }
    // 按鈕上的天數是畫面開著時算的；排班若之後改過（補排休），以現在重算的為準，避免多發
    maxDays = Math.min(maxDays, Math.max(0, getMonthWeekendDays(currentMonth).total - calcMonthOffDays(empName, currentMonth)));
    if(maxDays <= 0) { showToast('排班已更新，本月已無應休未休'); return; }
    const input = await uiPrompt(`要發休息日加班費幾天？（1～${maxDays} 天）\n\n每天的算法：\n${unworkedPayFormulaLines(rec,1).join('\n')}`, maxDays);
    if(input === null) return;
    const payDays = parseInt(input);
    if(isNaN(payDays) || payDays <= 0 || payDays > maxDays) { await uiAlert(`天數必須介於 1 ~ ${maxDays} 天`); return; }
    const rest = maxDays - payDays;
    const amt = unworkedPayAmount(rec, payDays);
    if(rest > 0) {
      const giveComp = await uiConfirm(`${getDisplayName(empName)}：${payDays} 天發休息日加班費 +$${amt.toLocaleString()}\n\n剩下 ${rest} 天要發補休嗎？`, { ok: `發 ${rest} 天補休`, cancel: '剩下的不發放', must: true, back: '先不要，回上一步' });
      if(giveComp === null) return;
      if(giveComp) {
        rec.unworkedAction = 'pay';
        rec.unworkedCompDays = rest;
        await _doGrantUnworked(empName, rec, emp, rest);
        if(!rec.unworkedCompGranted) {   // 補休沒發成功（取消或失敗）→ 整個不算
          rec.unworkedAction = null; rec.unworkedCompDays = 0;
          return;
        }
        applyUnworkedPay(rec, payDays);
        clearTimeout(autoSaveTimer);
        await autoSaveDraft();
        document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
        switchModalTab(currentModalTab, false);
        showToast(`✅ ${payDays} 天發休息日加班費 +$${amt.toLocaleString()}、${rest} 天發補休`);
        return;
      }
    } else if(!(await uiConfirm(`確認 ${getDisplayName(empName)} 應休未休 ${payDays} 天全部發休息日加班費？\n休息日加班費 +$${amt.toLocaleString()}`))) return;
    rec.unworkedAction = 'pay';
    rec.unworkedCompDays = 0;
    rec.unworkedCompGranted = false;
    applyUnworkedPay(rec, payDays);
    clearTimeout(autoSaveTimer);
    await autoSaveDraft();
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
    showToast(`✅ ${payDays} 天發休息日加班費 +$${amt.toLocaleString()}`);
    return;
  }

  if(action === 'partial') {
    // 部分發放：彈出輸入框
    const input = await uiPrompt(`請輸入發放天數（最多 ${maxDays} 天）：`, maxDays);
    if(input === null) return;
    const days = parseInt(input);
    if(isNaN(days) || days <= 0 || days > maxDays) {
      await uiAlert(`發放天數必須介於 1 ~ ${maxDays} 天`);
      return;
    }
    action = 'partial';
    rec.unworkedAction = 'partial';
    rec.unworkedCompDays = days;
    await _doGrantUnworked(empName, rec, emp, days);
    return;
  }

  // action === 'granted'：全部發放
  rec.unworkedAction = 'granted';
  rec.unworkedCompDays = maxDays;
  await _doGrantUnworked(empName, rec, emp, maxDays);
}

// ⚠️ leaveLog 的每筆紀錄都要帶 ts（2026-08-29）：Firestore 的 arrayUnion **不會加入
//    已存在的相同元素**。「發放→撤回→再發放」產生的 comp_earn 每個欄位都與第一筆一模一樣，
//    會被靜默判定為重複而不加入 → 函式回報成功、帳本卻沒變、餘額停在 0。
//    （實際踩到：使用者撤回後補發，畫面顯示「✅ 已發放」但補休仍是 0 天。）
//    加上毫秒時間戳讓每筆天然唯一。
/**
 * 本月「應休未休補休」目前的淨發放天數（發放 − 撤回）
 * ⚠️ 不能只看「有沒有 comp_earn」（2026-08-28 回報：收回後再發放，系統仍說已發放過）：
 *    撤回是**追加一筆 comp_cancel**、不是刪掉原本的 comp_earn，
 *    所以撤回之後那筆 earn 還在，只查 earn 會永遠判定成已發放而擋住重發。
 * @returns {Promise<number>} >0＝目前仍在發放狀態
 */
async function unworkedGrantedNet(empName) {
  const snap = await window.db.collection('employees').doc(empName)
    .collection('leaveLog').doc(currentMonth).get().catch(() => null);
  if(!snap || !snap.exists) return 0;
  let net = 0;
  (snap.data().records || []).forEach(r => {
    const d = parseFloat(r.days) || 0;
    if(r.type === 'comp_earn'   && r.source === 'unworked')        net += d;
    if(r.type === 'comp_cancel' && r.source === 'unworked_revoke') net -= d;
  });
  return net;
}

async function _doGrantUnworked(empName, rec, emp, days) {
  // 查 leaveLog 確認未重複發放
  try {
    if(await unworkedGrantedNet(empName) > 0) { showToast('⚠️ 本月已發放過應休未休補休'); return; }
  } catch(e) {}

  const weekends = getMonthWeekendDays(currentMonth);
  const actualOff = calcMonthOffDays(empName, currentMonth);
  if(!(await uiConfirm(`確認發放 ${getDisplayName(empName)} ${days} 天應休未休補休？
（應休 ${weekends.total} 天，已休 ${actualOff} 天）`))) {
    rec.unworkedAction = null;
    rec.unworkedCompDays = 0;
    return;
  }

  showLoading('發放補休中...');
  try {
    const year = currentMonth.split('-')[0];
    const logRef = window.db.collection('employees').doc(empName).collection('leaveLog').doc(currentMonth);
    await logRef.set({ records: firebase.firestore.FieldValue.arrayUnion({ ts: Date.now(),
      date: currentMonth + '-01', type: 'comp_earn', source: 'unworked', days,
      note: `${currentMonth.replace('-','年')}月 應休未休補休（應休${weekends.total}天，已休${actualOff}天，補休${days}天）`,
      savedBy: currentUser.displayName || currentUser.empName
    })}, { merge: true });

    const leaveRef = window.db.collection('employees').doc(empName).collection('leaves').doc(year);
    const leaveSnap = await leaveRef.get();
    const existing = leaveSnap.exists ? leaveSnap.data() : {};
    // 🌟 方案C：usedAnnual/usedComp 一律取自日期化帳本（annualUsage/compUsage）；earned 仍取 leaveLog
    const [logSnaps2, annUseSnap2, compUseSnap2] = await Promise.all([
      window.db.collection('employees').doc(empName).collection('leaveLog').get(),
      window.db.collection('employees').doc(empName).collection('annualUsage').get(),
      window.db.collection('employees').doc(empName).collection('compUsage').get()
    ]);
    let usedAnnual = 0, earnedComp = 0, usedComp = 0;
    annUseSnap2.forEach(d => { const dt=(d.data().date)||d.id; if(String(dt).startsWith(year)) usedAnnual++; });
    compUseSnap2.forEach(d => { const dt=(d.data().date)||d.id; if(String(dt).startsWith(year)) usedComp++; });
    logSnaps2.forEach(d => {
      if(!d.id.startsWith(year)) return;
      (d.data().records || []).forEach(r => {
        const rd = parseFloat(r.days) || 0;
        if(r.type === 'comp_earn')   earnedComp += rd;
        if(r.type === 'comp_cancel') earnedComp = Math.max(0, earnedComp - rd);
      });
    });
    const updatedLeave = { ...existing, usedAnnual, earnedComp, usedComp, updatedAt: new Date().toISOString() };
    await leaveRef.set(updatedLeave, { merge: true });
    await window.db.collection('employees').doc(empName).collection('comp').doc(year)
      .set({ earned: earnedComp, used: usedComp }, { merge: true });
    // 記憶體同步：不能包在 if(compDataMap[empName]) 裡——沒有這個 key 就整段跳過，
    // 發放完 UI（結清橫幅／Modal）仍讀到舊的 0。缺就補一個空殼再寫。
    if(!compDataMap[empName]) compDataMap[empName] = { current:{}, carried:null, totalRemaining:0 };
    compDataMap[empName].current = { earned: earnedComp, used: usedComp, remaining: earnedComp - usedComp };
    compDataMap[empName].totalRemaining = earnedComp - usedComp + (compDataMap[empName].carried?.remaining||0);
    rec.unworkedCompGranted = true;
    leaveDataMap[empName] = updatedLeave;
      // ⚠️ 同步存檔，不能用 triggerAutoSave() 的 2 秒 debounce（2026-08-29 修）：
      //    這條路已經直接寫了 leaveLog／comp/{年} 到 Firestore，薪資記錄上的
      //    unworkedAction／unworkedCompGranted 卻走 debounce。使用者若在 2 秒內
      //    重整或離開，就會變成「帳本說撤回了、薪資記錄說還在發放中」的不一致狀態，
      //    結清的硬擋也跟著失效（實際踩到：Modal 顯示補休 0 天卻沒被擋住）。
    clearTimeout(autoSaveTimer);
    await autoSaveDraft();
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
    showToast(`✅ 已發放 ${getDisplayName(empName)} ${days} 天應休未休補休`);
  } catch(e) { showToast('❌ 失敗：' + e.message); }
  hideLoading();
}

/** 應休明細：2026-12 起六日與國定假日分開列 */
function restDetailRows(empName, actOff) {
  const we = getMonthWeekendDays(currentMonth).total;
  const row = (l, v) => `<div class="salary-row"><span class="salary-row-label">${l}</span><span class="salary-row-val">${v}</span></div>`;
  if(currentMonth < SalaryCalc.REST_V2_FROM) return row('應休天數（六日）', `${we} 天`) + row('已休天數', `${actOff} 天`);
  const h = SalaryCalc.holidayRest(empName, currentMonth, { scheduleData, holidays: TW_HOLIDAYS });
  return row('應休', `${we + h.total} 天`)
    + `<div style="font-size:12px;color:var(--text-muted);text-align:right;margin-top:-4px;">六日 ${we}${h.total ? `＋國定假日 ${h.total}` : ''}</div>`
    + row('例休已休', `${actOff} 天`)
    + (h.off ? row('國定假日放假', `${h.off} 天`) : '')
    + (h.work ? row('國定假日上班（另給補休）', `${h.work} 天`) : '')
    + (h.leave ? row('國定假日排了特休／補休', `<span style="color:#b45309;">${h.leave} 天，應改排休</span>`) : '');
}

async function confirmCompEarned(empName) {
  const rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName);
  if(!rec || !emp) return;

  const weekends = getMonthWeekendDays(currentMonth);
  const actualOff = calcMonthOffDays(empName, currentMonth);
  const shortage = Math.max(0, weekends.total - actualOff);

  // 撤回邏輯（方案C：允許負數）
  if(rec.unworkedCompGranted) {
    // 檢查薪資狀態
    if((salaryData.status||'draft') !== 'draft') {
      showToast('⚠️ 薪資已送審，無法撤回');
      return;
    }
    if(!(await uiConfirm(`撤回 ${getDisplayName(empName)} 本月 ${rec.unworkedCompDays||0} 天應休未休補休？\n\n若員工已使用部分，餘額可能變為負數，下次發放時自動抵銷。`))) return;
    showLoading('撤回補休中...');
    try {
      const year = currentMonth.split('-')[0];
      const logRef = window.db.collection('employees').doc(empName).collection('leaveLog').doc(currentMonth);
      const days = rec.unworkedCompDays || 0;
      await logRef.set({ records: firebase.firestore.FieldValue.arrayUnion({ ts: Date.now(),
        date: currentMonth + '-01', type: 'comp_cancel', source: 'unworked_revoke', days,
        note: `${currentMonth.replace('-','年')}月 應休未休補休撤回（${days}天）`,
        savedBy: currentUser.displayName || currentUser.empName
      })}, { merge: true });
      // 重算 comp
      await recalcComp(empName, year);
      rec.unworkedCompGranted = false;
      rec.unworkedCompDays = 0;
      // 撤回＝這個月的應休未休又回到「還沒決定」，必須重新做三選一。
      // 不清掉 unworkedAction 的話，unworkedPendingDays() 會判成已處理 →
      // 結清的硬擋不會鎖回去，等於撤回後還能結清一個少算的金額（2026-08-28 回報）。
      rec.unworkedAction = null;
      undoUnworkedPay(rec);   // 混用時換薪資的金額也一起扣回，重新選
      // ⚠️ 同步存檔，不能用 triggerAutoSave() 的 2 秒 debounce（2026-08-29 修）：
      //    這條路已經直接寫了 leaveLog／comp/{年} 到 Firestore，薪資記錄上的
      //    unworkedAction／unworkedCompGranted 卻走 debounce。使用者若在 2 秒內
      //    重整或離開，就會變成「帳本說撤回了、薪資記錄說還在發放中」的不一致狀態，
      //    結清的硬擋也跟著失效（實際踩到：Modal 顯示補休 0 天卻沒被擋住）。
      clearTimeout(autoSaveTimer);
      await autoSaveDraft();
      const compCur = compDataMap[empName]?.current;
      showToast(`✅ 已撤回，目前補休餘額 ${compCur?.remaining ?? '--'} 天`);
      const empObj = empList.find(e=>e.name===empName);
      if(empObj) { document.getElementById('empModalBody').innerHTML = renderSalaryForm(empObj, rec, 0, isReadonly()); switchModalTab(currentModalTab, false); }
    } catch(e) { showToast('❌ 撤回失敗：' + e.message); }
    hideLoading();
    return;
  }

  // 發放前確認（方案C雙重保護：先查 leaveLog）
  if(shortage <= 0) { showToast('✅ 本月無應休未休，不需發補休'); return; }

  // 方案C：查 leaveLog 確認未重複發放
  try {
    if(await unworkedGrantedNet(empName) > 0) { showToast('⚠️ 本月已發放過應休未休補休'); return; }
  } catch(e) {}

  if(!(await uiConfirm(`確認發放 ${getDisplayName(empName)} ${shortage} 天應休未休補休？\n（應休 ${weekends.total} 天，已休 ${actualOff} 天）`))) return;

  try {
    const year = currentMonth.split('-')[0];
    const logRef = window.db.collection('employees').doc(empName).collection('leaveLog').doc(currentMonth);
    // 寫入應休未休補休（含 source 標記防重複）
    await logRef.set({ records: firebase.firestore.FieldValue.arrayUnion({ ts: Date.now(),
      date: currentMonth + '-01', type: 'comp_earn', source: 'unworked', days: shortage,
      note: `${currentMonth.replace('-','年')}月 應休未休補休（應休${weekends.total}天，已休${actualOff}天，補休${shortage}天）`,
      savedBy: currentUser.displayName || currentUser.empName
    })}, { merge: true });

    // 從 leaveLog 重新加總 leaves 總帳
    const leaveRef = window.db.collection('employees').doc(empName).collection('leaves').doc(year);
    const leaveSnap = await leaveRef.get();
    const existing = leaveSnap.exists ? leaveSnap.data() : {};
    // leaveLog 重新加總 leaves 總帳
    // 🌟 方案C：usedAnnual/usedComp 一律取自日期化帳本（annualUsage/compUsage）；earned 仍取 leaveLog
    const [logSnaps2, annUseSnap2, compUseSnap2] = await Promise.all([
      window.db.collection('employees').doc(empName).collection('leaveLog').get(),
      window.db.collection('employees').doc(empName).collection('annualUsage').get(),
      window.db.collection('employees').doc(empName).collection('compUsage').get()
    ]);
    let usedAnnual = 0, earnedComp = 0, usedComp = 0;
    annUseSnap2.forEach(d => { const dt=(d.data().date)||d.id; if(String(dt).startsWith(year)) usedAnnual++; });
    compUseSnap2.forEach(d => { const dt=(d.data().date)||d.id; if(String(dt).startsWith(year)) usedComp++; });
    logSnaps2.forEach(d => {
      if(!d.id.startsWith(year)) return;
      (d.data().records || []).forEach(r => {
        const rd = parseFloat(r.days) || 0;
        if(r.type === 'comp_earn')   earnedComp += rd;
        if(r.type === 'comp_cancel') earnedComp = Math.max(0, earnedComp - rd);
      });
    });
    const updatedLeave = { ...existing, usedAnnual, earnedComp, usedComp, updatedAt: new Date().toISOString() };
    await leaveRef.set(updatedLeave, { merge: true });

    // 同步 comp/{year}（用統一的 recalcComp：先扣遞延再扣當年度，並更新 carriedUsed / in-memory 快取）
    await recalcComp(empName, year);

    rec.unworkedCompGranted = true;
    rec.unworkedCompDays = shortage;
    leaveDataMap[empName] = updatedLeave;
    clearTimeout(autoSaveTimer);
    await autoSaveDraft();   // 同步存檔，理由同 _doGrantUnworked／撤回分支
    const empObj2 = empList.find(e=>e.name===empName);
    if(empObj2) { document.getElementById('empModalBody').innerHTML = renderSalaryForm(empObj2, rec, 0, isReadonly()); switchModalTab(currentModalTab, false); }
    showToast(`✅ 已發放 ${getDisplayName(empName)} ${shortage} 天應休未休補休`);
  } catch(e) { showToast('❌ 失敗：' + e.message); }
  hideLoading();
}

// 重算 comp/{year} 總帳（同時同步 leaves/{year} 與 in-memory leaveDataMap，避免補休撤回後顯示舊值）
async function recalcComp(empName, year) {
  const y = String(year), prevY = String(parseInt(y) - 1);
  // 🌟 方案C：earned 取自 leaveLog、used 取自 compUsage 日期化帳本
  const [logSnaps, compUseSnap] = await Promise.all([
    window.db.collection('employees').doc(empName).collection('leaveLog').get(),
    window.db.collection('employees').doc(empName).collection('compUsage').get()
  ]);
  let earned = 0, used = 0;
  logSnaps.forEach(d => {
    if(!d.id.startsWith(y)) return;
    (d.data().records || []).forEach(r => {
      const rd = parseFloat(r.days) || 0;
      if(r.type === 'comp_earn')   earned += rd;
      if(r.type === 'comp_cancel') earned  = Math.max(0, earned - rd);
    });
  });
  compUseSnap.forEach(d => { const dt=(d.data().date)||d.id; if(String(dt).startsWith(y)) used++; });
  // 先扣前一年度遞延補休（快到期、不可再延），用完才動當年度
  const prevRef = window.db.collection('employees').doc(empName).collection('comp').doc(prevY);
  const prevSnap = await prevRef.get();
  const prev = prevSnap.exists ? prevSnap.data() : null;
  const carriedActive = !!(prev && prev.carried === true && !prev.settled);
  const carriedAvail  = carriedActive ? Math.max(0, (prev.earned||0) - (prev.used||0)) : 0;
  const carriedUsed   = carriedActive ? Math.min(used, carriedAvail) : 0;
  const currentUsed   = used - carriedUsed;
  const carriedRem    = carriedActive ? Math.max(0, carriedAvail - carriedUsed) : 0;
  const _writes = [
    window.db.collection('employees').doc(empName).collection('comp').doc(y)
      .set({ earned, used: currentUsed }, { merge: true }),
    window.db.collection('employees').doc(empName).collection('leaves').doc(y)
      .set({ earnedComp: earned, usedComp: used }, { merge: true }),
  ];
  if(carriedActive) _writes.push(prevRef.set({ carriedUsed }, { merge: true }));
  await Promise.all(_writes);
  if(y !== currentMonth.slice(0, 4)) return;   // 重算去年的：畫面上的「今年」不能被蓋掉
  if(!compDataMap[empName]) compDataMap[empName] = { current:{}, carried:null, totalRemaining:0 };
  {
    compDataMap[empName].current = { ...compDataMap[empName].current, earned, used: currentUsed, remaining: earned - currentUsed };
    if(carriedActive && compDataMap[empName].carried) compDataMap[empName].carried.remaining = carriedRem;
    const effCarriedRem = carriedActive ? carriedRem : (compDataMap[empName].carried?.remaining || 0);
    compDataMap[empName].totalRemaining = (earned - currentUsed) + effCarriedRem;
  }
  if(leaveDataMap[empName]) {
    leaveDataMap[empName].earnedComp = earned;
    leaveDataMap[empName].usedComp = used;
  }
}


// ===== 管理責任獎金明細 Modal（店長以上才能看）=====

// canSchedule 在 schedule-V2.html 有定義，salary.html 補上相同邏輯
function canSchedule() { return ['manager','owner','admin'].includes(currentUser?.permission); }
let empList = []; // 員工資料
let scheduleData = {}; // 排班記錄（當月）
let prevSalaryData = {}; // 上月薪資（預設用）
let insuranceGradesData = null; // 這個月份適用的投保級距表（依薪資月份取當年度，見 ins-grades.js）
const insTableOf = rec => InsGrades.ofRec(rec);   // 找不到那一年的表就回 null，不可拿別年的頂替（列號會對錯）
let expandedCards = new Set();
// 目前 Modal 開啟的 Tab index
let currentModalTab = 0;

const ROLE_PART = '工讀';
const ROLE_FULL = '正職';
const ROLE_MANAGER = '店長';

// 計薪模式覆蓋：員工主檔 payAsPartTime=true 者，計薪一律走「工讀時薪」模式，
// 職務角色（排班/權限/一般顯示）不受影響。所有計薪 role 判定改用此函式。
function effSalaryRole(emp, rec) { return SalaryCalc.effSalaryRole(emp, rec); } // salary-calc.js

// ===== 工具 =====
function openModal(id) {
  const el = document.getElementById(id);
  if(el) el.classList.add('active');
}
function closeModal(id) {
  const el = document.getElementById(id);
  if(el) el.classList.remove('active');
}

function showLoading(msg) {
  const el = document.getElementById('loadingOverlay');
  const txt = document.getElementById('loadingText');
  if(el) el.classList.remove('hidden');
  if(txt) txt.textContent = msg || '載入中...';
}
function hideLoading() {
  const el = document.getElementById('loadingOverlay');
  if(el) el.classList.add('hidden');
}

function updateHeaderInfo() {
  if(!currentUser) return;
  const PERM_LABELS = {
    'employee':'員工', 'manager':'店長',
    'owner':'加盟主', 'admin':'系統管理者'
  };
  const name = currentUser.displayName || currentUser.empName || currentUser.username || '';
  const permText = PERM_LABELS[currentUser.permission] || currentUser.permission || '';
  const storeText = currentUser.store || '全門市';
  const el = document.getElementById('headerUserInfo');
  if(el) el.textContent = name ? `${name}・${permText}・${storeText}` : `${permText}・${storeText}`;
}


// ===== 權限判斷 =====
function canEditSalary() { return ['manager','owner','admin'].includes(currentUser?.permission); }
function canEditManagerSalary() { return ['owner','admin'].includes(currentUser?.permission); }
function canApprove() { return ['owner','admin'].includes(currentUser?.permission); }
// 系統管理員身兼店長：送審後畫面跟店長一樣（唯讀、沒有發布大按鈕），要發布走小字「代加盟主發布」（使用者 2027-01-01，防誤按）
function isMainApprover() { return currentUser?.permission === 'owner'; }
function isReadonly() {
  const s = salaryData.status || 'draft';
  if(isMainApprover()) return s === 'published';
  return s !== 'draft';
}
// 勞健保唯讀：送審後店長不能改；發布後所有人不能改
function isInsuranceReadonly() {
  const s = salaryData.status || 'draft';
  if(isMainApprover()) return s === 'published'; // 加盟主：發布後不可改
  return s !== 'draft'; // 店長：送審後不可改
}

// ===== Toast =====
function showToast(msg) {
  const t = document.getElementById('toast');
  if(!t) return;
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

// ===== 薪資計算 =====
function hourlyRate(rec) { return SalaryCalc.hourlyRate(rec); }

// 判斷一筆排班記錄是否屬於某員工：本名出勤，或以支援身分（supportEmp='{homeStore}-{empName}'）出勤
function recBelongsTo(r, empName) { return SalaryCalc.recBelongsTo(r, empName); }

function calcEmpHours(empName) { return SalaryCalc.calcEmpHours(empName, { scheduleData, currentMonth }); }

  // ===== 計算工讀生國定假日出勤時數（含去重機制） =====
// 單次特例算到哪一班（規則在 shift-utils.js holShiftException）；平常不顯示
function holHoursNote(empName) {
  const ps = SalaryCalc.holidayHourParts(empName, { scheduleData, currentMonth, holidays: TW_HOLIDAYS });
  if(!ps.some(p => p.exc)) return '';
  return `<div style="font-size:11px;color:var(--text-muted);">${ps.map(p => `${p.day}（${p.shift}）${p.h}h${p.exc ? '・元旦特例，整班計' : ''}`).join('、')}</div>`;
}
// 有單次特例的門市與月份：月份說明區寫清楚
function holExceptionHtml() {
  if(!getMonthHolidays(currentMonth).some(h => (holShiftException(h.date) || {}).store === currentStore)) return '';
  return `<div style="background:#fffbeb;border:1px dashed #fcd34d;border-radius:8px;padding:8px 10px;margin-bottom:10px;font-size:12px;color:#92400e;line-height:1.6;"><b>📌 元旦特例（只有這次）</b><br>12/31 晚班、夜班與 1/1 早班算國定假日上班，1/1 晚班、夜班不算。<br>工讀整班加給，正職與店長補休 1 天。</div>`;
}
function calcEmpHolidayHours(empName) { return SalaryCalc.calcEmpHolidayHours(empName, { scheduleData, currentMonth, holidays: TW_HOLIDAYS }); } // salary-calc.js

function calcTotal(rec) {
  // 已發布月份：讀凍結快照(=員工端看到的=實際匯款)，不重算，守歷史不可變；草稿仍即時算
  if(salaryData.status === 'published' && rec.netAmt != null) return rec.netAmt;
  return calcGross(rec) - calcDeduct(rec);
}

function renderPayslip() {
  const empName = document.getElementById('payslipEmpSelect').value;
  const emp = empList.find(e => e.name === empName) || {};
  const rec = getSalaryRecord(empName) || buildDefaultRecord(emp);
  const el = document.getElementById('payslipContent');
  const [y, m] = currentMonth.split('-').map(Number);
  const role = effSalaryRole(emp, rec);
  const isPartTime = role === ROLE_PART;
  const gross = calcGross(rec);
  const deduct = calcDeduct(rec);
  const net = calcTotal(rec);
  const rate = isPartTime ? 0 : hourlyRate(rec);

  // 特補休資料
  const _li = leaveDataMap[empName] || {};   // ⚠️ 補休那段還要用（2026-11-25 改特休時誤刪 → 薪資單按了沒反應）
  const _pa = payslipAnnual(empName);   // 特休三個數字：跟存摺同一套（leave-passbook.js），不讀 leaves.annualDays（會過時）
  const _annualDays = _pa ? _pa.annual : '--';
  const _usedAnnual = _pa ? _pa.used : '--';
  const _remainAnnual = _pa ? _pa.remain : '--';
  const _compBatches = compLogMap[empName] || [];
  const _remainComp = _compBatches.length > 0
    ? _compBatches.reduce((s, b) => s + Math.max(0, b.days - b.used), 0)
    : (typeof _li.earnedComp==='number' && typeof _li.usedComp==='number')
      ? _li.earnedComp - _li.usedComp : '--';
  const _fmt = v => v === '--' ? '--' : `${v}天`;

  // 薪資單 HTML
  el.innerHTML = `
    <div id="payslipPrint" style="font-family:'Microsoft JhengHei','PingFang TC',sans-serif;background:white;border:2px solid #1a73e8;border-radius:12px;padding:20px;font-size:13px;">
      <div style="text-align:center;margin-bottom:16px;border-bottom:2px solid #1a73e8;padding-bottom:12px;">
        <div style="font-size:20px;font-weight:900;color:#1a73e8;">莉學商行</div>
        <div style="font-size:15px;font-weight:700;margin-top:4px;">${y}年${m}月份薪資單</div>
        <div style="font-size:12px;color:#64748b;margin-top:2px;">${currentStore}</div>
      </div>

      <div style="display:flex;justify-content:space-between;margin-bottom:12px;background:#f8fafc;border-radius:8px;padding:10px 14px;">
        <div>
          <div style="font-size:15px;font-weight:900;">${getDisplayName(empName)}</div>
          <div style="font-size:12px;color:#64748b;">${role}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:12px;color:#64748b;">到職日</div>
          <div style="font-size:12px;font-weight:700;">${payslipHireDate(emp)}</div>
        </div>
      </div>

      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <tr style="background:#1a73e8;color:white;">
          <th style="padding:8px;text-align:left;border-radius:6px 0 0 0;">薪資/考勤項目</th>
          <th style="padding:8px;text-align:right;">金額</th>
          <th style="padding:8px;text-align:left;">代扣項目</th>
          <th style="padding:8px;text-align:right;border-radius:0 6px 0 0;">金額</th>
        </tr>
        ${buildPayslipRows(rec, emp, rate, isPartTime)}
      </table>

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:12px;">
        <div style="background:#e8f0fe;border-radius:8px;padding:10px;text-align:center;">
          <div style="font-size:11px;color:#64748b;">應發薪資</div>
          <div style="font-size:16px;font-weight:900;color:#1a73e8;">$${gross.toLocaleString()}</div>
        </div>
        <div style="background:#fef2f2;border-radius:8px;padding:10px;text-align:center;">
          <div style="font-size:11px;color:#64748b;">代扣合計</div>
          <div style="font-size:16px;font-weight:900;color:#d93025;">$${deduct.toLocaleString()}</div>
        </div>
        <div style="background:#e8f5e9;border-radius:8px;padding:10px;text-align:center;">
          <div style="font-size:11px;color:#64748b;">實發金額</div>
          <div style="font-size:16px;font-weight:900;color:#34a853;">$${net.toLocaleString()}</div>
        </div>
      </div>

      <div style="margin-top:12px;background:#f8fafc;border-radius:8px;padding:10px;">
        <div style="font-size:11px;font-weight:800;color:#64748b;margin-bottom:6px;">考勤記錄</div>
        ${buildAttendanceInfo(rec, emp, isPartTime)}
      </div>

      ${!isPartTime ? `
      <div style="margin-top:8px;background:#fffbf0;border-radius:8px;padding:10px;border:1px solid #fde68a;">
        <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;font-size:11px;text-align:center;">
          <div><div style="color:#64748b;">年度特休</div><div style="font-weight:700;">${_fmt(_annualDays)}</div></div>
          <div><div style="color:#64748b;">已用特休</div><div style="font-weight:700;">${_fmt(_usedAnnual)}</div></div>
          <div><div style="color:#64748b;">剩餘特休</div><div style="font-weight:700;">${_fmt(_remainAnnual)}</div></div>
          <div><div style="color:#64748b;">剩餘補休</div><div style="font-weight:700;">${_fmt(_remainComp)}</div></div>
        </div>
      </div>` : ''}

      <div style="margin-top:10px;border:1px solid #e2e8f0;border-radius:8px;padding:10px;">
        <div style="font-size:11px;font-weight:800;color:#64748b;margin-bottom:4px;">溝通事項：</div>
        <div style="min-height:40px;font-size:12px;color:#64748b;">（無）</div>
      </div>

      <!-- 確認聲明 -->
      <div style="margin-top:12px;border:1.5px solid #e2e8f0;border-radius:8px;padding:10px 14px;background:#f8fafc;">
        <div style="font-size:11px;color:#475569;line-height:1.8;">
          本人確認以上薪資計算明細正確無誤，各項發放、扣款項目及特補休天數均已核對，確認與實際相符。
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:12px;">
          <div style="border-top:1.5px solid #334155;padding-top:8px;">
            <div style="font-size:10px;color:#64748b;margin-bottom:4px;">員工簽名</div>
            <div style="height:20px;"></div>
          </div>
          <div style="border-top:1.5px solid #334155;padding-top:8px;">
            <div style="font-size:10px;color:#64748b;margin-bottom:2px;">日期</div>
            <div style="font-size:11px;color:#334155;">____年____月____日</div>
          </div>
        </div>
      </div>
    </div>`;
}

function buildPayslipRows(rec, emp, rate, isPartTime) {
  const rows = [];
  const isMgr = emp.role === ROLE_MANAGER;
  // 加班費正確計算
  const hasCustomOt2 = rec.customOtEnabled === true;
  const otRate2 = hasCustomOt2 ? parseFloat(rec.customOtRate||0) : Math.ceil(rate);
  const otMult2 = hasCustomOt2 ? (rec.customOtX134 !== false ? 1.34 : 1) : 1.34;
  const wdOtAmt2 = isPartTime ? 0 : Math.ceil(otRate2 * otMult2 * parseFloat(rec.otHours||0));

  if(isPartTime && rec.ptm) {
    const b = (salaryData.status === 'published' && rec.ptmCalc) || ptmBreak(rec); // 已發布讀快照，草稿即時算
    const ded = [['勞保費', `$${rec.laborInsurance||0}`], [`健保費${rec.hasDependent?'（有眷）':''}`, `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`],
      ['勞退自提', `$${rec.laborPension||0}`]];
    if(parseFloat(rec.insExtraDeduct||0)>0) ded.push(['自願提高級距差額', `$${parseFloat(rec.insExtraDeduct).toLocaleString()}`]);
    if(parseFloat(rec.otherDeduction||0)>0) ded.push([rec.otherDeductionNote||'其他扣款', `$${parseFloat(rec.otherDeduction).toLocaleString()}`]);
    const earn = b.items.map(x => [x.label, `${x.amt<0?'-':''}$${Math.abs(x.amt).toLocaleString()}`]);
    earn.push([`出勤 ${b.creditDays} 天／約定 ${b.agreed} 天`, '']);
    for(let i = 0; i < Math.max(earn.length, ded.length); i++) rows.push([...(earn[i]||['','']), ...(ded[i]||['',''])]);
  } else if(isPartTime) {
    const { totalH } = calcEmpHours(emp.name);
    const wage = parseFloat(rec.wage||0);
    rows.push(['時薪', `$${wage}`, '勞保費', `$${rec.laborInsurance||0}`]);
    rows.push([`工時 ${totalH}h`, `$${Math.round(wage*totalH).toLocaleString()}`, `健保費${rec.hasDependent?'（有眷）':''}`, `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`]);
    rows.push([
      parseFloat(rec.holidayHours||0)>0 ? `國假加給 ${rec.holidayHours}h×1` : '',
      parseFloat(rec.holidayHours||0)>0 ? `$${Math.round(wage*(rec.holidayHours||0)).toLocaleString()}` : '',
      '勞退自提', `$${rec.laborPension||0}`
    ]);
    if(parseFloat(rec.extraHours||0)>0)
      rows.push([`額外時數 ${rec.extraHours}h`, `$${Math.round(wage*(rec.extraHours||0)).toLocaleString()}`, '', '']);
    if(parseFloat(rec.roleBonus||0)>0)
      rows.push(['職務津貼', `$${parseFloat(rec.roleBonus).toLocaleString()}`, '', '']);
    if(rec.nightMode && parseFloat(rec.nightAllowance||0)>0)
      rows.push([SalaryCalc.nightLabel(rec), `$${parseFloat(rec.nightAllowance).toLocaleString()}`, '', '']);
    if(parseFloat(rec.annualLeaveEncash||0)>0)
      rows.push(['特休折現', `$${parseFloat(rec.annualLeaveEncash).toLocaleString()}`, '', '']);
    if(parseFloat(rec.compLeaveEncash||0)>0)
      rows.push(['補休折現', `$${parseFloat(rec.compLeaveEncash).toLocaleString()}`, '', '']);
    if(parseFloat(rec.otherBonus||0)>0)
      rows.push([rec.otherBonusNote ? `其他津貼（${rec.otherBonusNote}）` : '其他津貼', `$${parseFloat(rec.otherBonus).toLocaleString()}`, '', '']);
    if(parseFloat(rec.personalSickLeave||0)>0)
      rows.push(['事病假扣款', `-$${Math.abs(parseFloat(rec.personalSickLeave)).toLocaleString()}`, '', '']);
    if(parseFloat(rec.otherDeduction||0)>0)
      rows.push(['', '', rec.otherDeductionNote||'其他扣款', `-$${parseFloat(rec.otherDeduction).toLocaleString()}`]);
  } else {
    rows.push(['底薪', `$${(rec.baseSalary||0).toLocaleString()}`, '勞保費', `$${rec.laborInsurance||0}`]);
    rows.push(['全勤獎金', `$${(rec.fullAttendBonus||0).toLocaleString()}`, `健保費${rec.hasDependent?'（有眷）':''}`, `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`]);
    if(emp.role === ROLE_FULL) {
      rows.push(['職務津貼', `$${(rec.roleBonus||0).toLocaleString()}`, '勞退自提', `$${rec.laborPension||0}`]);
    } else {
      const mgmtItems = [['mgmtOps','營運獎勵'],['mgmtQuality','品保獎勵'],['mgmtKPI','營運指標'],['mgmtAccount','帳務獎勵'],['mgmtLeader','卓越領導']];
      let firstMgmt = true;
      mgmtItems.forEach(([k,label]) => {
        if(parseFloat(rec[k]||0)>0) {
          rows.push([label, `$${parseFloat(rec[k]).toLocaleString()}`, firstMgmt?'勞退自提':'', firstMgmt?`$${rec.laborPension||0}`:'']);
          firstMgmt = false;
        }
      });
      if(firstMgmt) rows.push(['管理責任獎金', '$0', '勞退自提', `$${rec.laborPension||0}`]);
      if(parseFloat(rec.performance||0)>0)
        rows.push(['績效獎金', `$${parseFloat(rec.performance).toLocaleString()}`, '', '']);
    }
    if(parseFloat(rec.laborAllowance||0)>0)
      rows.push(['勞務津貼', `$${parseFloat(rec.laborAllowance).toLocaleString()}`, '', '']);
    if(parseFloat(rec.nightAllowance||0)>0)
      rows.push([SalaryCalc.nightLabel(rec), `$${parseFloat(rec.nightAllowance).toLocaleString()}`, '', '']);
    if(parseFloat(rec.otherBonus||0)>0)
      rows.push([rec.otherBonusNote ? `其他獎金/津貼（${rec.otherBonusNote}）` : '其他獎金/津貼', `$${parseFloat(rec.otherBonus).toLocaleString()}`, '', '']);
    if(parseFloat(rec.annualLeaveEncash||0)>0)
      rows.push(['特休折現', `$${parseFloat(rec.annualLeaveEncash).toLocaleString()}`, '', '']);
    if(parseFloat(rec.compLeaveEncash||0)>0)
      rows.push(['補休折現', `$${parseFloat(rec.compLeaveEncash).toLocaleString()}`, '', '']);
    if(parseFloat(rec.otHours||0)>0) {
      const otLabel2 = hasCustomOt2
        ? `平日加班 $${otRate2}${otMult2>1?'×1.34':''}×${rec.otHours}h`
        : `平日加班 ${rec.otHours}h`;
      rows.push([otLabel2, `+$${wdOtAmt2.toLocaleString()}`, '', '']);
    }
    if(parseFloat(rec.restDayOtPay||0)>0)
      rows.push(['休息日加班費', `+$${parseFloat(rec.restDayOtPay).toLocaleString()}`, '', '']);
    if(parseFloat(rec.holidayOtPay||0)>0)
      rows.push(['國假加班費', `+$${parseFloat(rec.holidayOtPay).toLocaleString()}`, '', '']);
    const _supH = calcHourlySupportHours(rec.empName||'');
    const _supRate = parseFloat(rec.hourlySupportRate||0);
    if(_supRate > 0) {
      const _supAmt = Math.round(_supH * _supRate);
      rows.push([`時薪支援 ${_supH}h`, `+$${_supAmt.toLocaleString()}`, '', '']);
    }
    if(parseFloat(rec.lateMinutes||0)>0)
      rows.push([`遲到 ${rec.lateMinutes}分`, `-$${Math.round(rate/60*parseFloat(rec.lateMinutes)).toLocaleString()}`, '', '']);
    if(parseFloat(rec.personalSickLeave||0)>0)
      rows.push(['事病假扣款', `-$${Math.abs(parseFloat(rec.personalSickLeave)).toLocaleString()}`, '', '']);
    if(parseFloat(rec.otherDeduction||0)>0)
      rows.push(['', '', rec.otherDeductionNote||'其他扣款', `-$${parseFloat(rec.otherDeduction).toLocaleString()}`]);
  }
  return rows.map(([a,b,c,d]) => `
    <tr style="border-bottom:1px solid #f1f3f4;">
      <td style="padding:6px 8px;">${a}</td>
      <td style="padding:6px 8px;text-align:right;font-weight:700;${b.startsWith('-')?'color:#d93025;':''}">${b}</td>
      <td style="padding:6px 8px;color:#d93025;">${c}</td>
      <td style="padding:6px 8px;text-align:right;font-weight:700;color:#d93025;">${d}</td>
    </tr>`).join('');
}

function buildAttendanceInfo(rec, emp, isPartTime) {
  const { totalH, otH } = calcEmpHours(emp.name);
  if(isPartTime) {
    return `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px;font-size:11px;text-align:center;">
      <div><div style="color:#64748b;">本月工時</div><div style="font-weight:700;">${totalH}h</div></div>
      <div><div style="color:#64748b;">國假時數</div><div style="font-weight:700;">${rec.holidayHours||0}h</div></div>
      <div><div style="color:#64748b;">遲到</div><div style="font-weight:700;">${rec.lateMinutes||0}分</div></div>
    </div>`;
  } else {
    const weekends = getMonthWeekendDays(currentMonth);
    const offDays = calcMonthOffDays(emp.name, currentMonth);
    return `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;font-size:11px;text-align:center;">
      <div><div style="color:#64748b;">應休天數</div><div style="font-weight:700;">${weekends.total}天</div></div>
      <div><div style="color:#64748b;">已休天數</div><div style="font-weight:700;">${offDays}天</div></div>
      <div><div style="color:#64748b;">加班時數</div><div style="font-weight:700;">${otH}h</div></div>
      <div><div style="color:#64748b;">遲到</div><div style="font-weight:700;">${rec.lateMinutes||0}分</div></div>
    </div>`;
  }
}

// 夜班津貼：設定過發法的人，草稿月份依班表即時算（晚數／時數／金額存進 rec 當快照）；已發布月份不動。
// 沒設定發法（舊資料）＝ nightAllowance 照原本手填的金額，不碰。
function calcNightShifts(empName) { return SalaryCalc.calcNightShifts(empName, { scheduleData, currentMonth }); }
function syncNightAllowance(rec) {
  if(!rec || !rec.nightMode || salaryData.status === 'published') return;
  const info = calcNightShifts(rec.empName || rec.name || '');
  rec.nightDays = info.days;
  rec.nightHours = info.hours;
  rec.nightAllowance = SalaryCalc.nightAmount(rec, info);
}

function calcGross(rec) {
  // 已發布月份：讀凍結快照(=員工端/實發一致)，不重算，守歷史不可變；草稿仍即時算
  if(salaryData.status === 'published' && rec.grossAmt != null) return rec.grossAmt;
  syncNightAllowance(rec);
  // 職稱以 empList 最新為準（rec.role 可能舊）；工時/支援費即時算後交給共用純公式
  const empObj = empList.find(e => e.name === (rec.empName || rec.name || ''));
  const role = effSalaryRole(empObj, rec);
  const isPart = role === ROLE_PART;
  const rph = isPart ? 0 : hourlyRate(rec);
  const totalH = isPart ? calcEmpHours(rec.empName || rec.name || '').totalH : 0;
  const hourlySupportAmt = isPart ? 0 : Math.round(calcHourlySupportHours(rec.empName || '') * parseFloat(rec.hourlySupportRate || 0));
  return SalaryCalc.grossFromParts(rec, { role, totalH, hourlySupportAmt, rph, ptmParts: rec.ptm ? calcPtmParts(rec.empName || rec.name || '') : null });
}
// 部分工時月薪：本月出勤明細與每一項金額（salary-calc.js）
function calcPtmParts(empName) { return SalaryCalc.calcPtmParts(empName, { scheduleData, currentMonth, holidays: TW_HOLIDAYS }); }
function ptmBreak(rec) { return SalaryCalc.ptmBreakdown(rec, calcPtmParts(rec.empName || rec.name || '')); }
// 主檔有設部分工時月薪 → 這個月的設定（發布後不跟主檔連動）
function ptmFromEmp(emp, prevPtm) {
  if(!emp || !emp.ptMonthly) return null;
  return { monthly: SalaryCalc.ptmMonthlyFor(emp.ptMonthly, currentMonth), agreedDays: parseFloat(emp.ptMonthly.agreedDays) || 15, waiveDays: 0,
    baseGradeIdx: prevPtm && prevPtm.baseGradeIdx != null ? prevPtm.baseGradeIdx : null };
}
// 員工自願提高投保級距：公司多付的差額由員工負擔（勞保＋健保＋勞退），依「實際薪資應投保級距」計算
function syncInsExtra(rec) {
  if(!rec.ptm) { rec.insExtraDeduct = 0; return; }
  const grades = insTableOf(rec)?.grades || [];
  const chosen = rec.insuranceGrade >= 0 ? grades[rec.insuranceGrade] : null;
  const base = rec.ptm.baseGradeIdx != null && rec.ptm.baseGradeIdx >= 0 ? grades[rec.ptm.baseGradeIdx] : null;
  rec.insExtraDeduct = SalaryCalc.insExtraFor(chosen, base, !!rec.healthUninsured, rec.insManual ? null : rec.insDays);
}
function onPtmBaseGradeChange(empName, value) {
  const rec = getSalaryRecord(empName); if(!rec || !rec.ptm) return;
  rec.ptm.baseGradeIdx = value === '' ? null : parseInt(value);
  syncInsExtra(rec);
  _rerenderModal(empName, rec);
}
function onPtmWaiveChange(empName, value) {
  const rec = getSalaryRecord(empName); if(!rec || !rec.ptm) return;
  rec.ptm.waiveDays = Math.max(0, parseFloat(value) || 0);
  _rerenderModal(empName, rec);
}

function calcDeduct(rec) {
  // 已發布月份：讀凍結快照，草稿即時算
  if(salaryData.status === 'published' && rec.deductAmt != null) return rec.deductAmt;
  return SalaryCalc.calcDeduct(rec);
}


// ===== 代扣區塊渲染（含唯讀控制）=====
// ===== 月中到職／離職的保費按天數（使用者 2026-11-28）=====
// 法規：勞保每月以 30 日計（勞保條例施行細則 §28-1）；勞退自到職日起提繳至離職當日止（勞退條例 §16）；
//       健保投保當月收全月、退保當月免繳（健保法 §30）。
// 系統的「離職日」＝離職後第一天（當天就不排班）→ 最後投保日＝離職日前一天。
// 天數：整月 30 天；月中到職＝30－到職日＋1（31 日到職算 1 天）；月中離職＝最後投保日（31 日算 30 天）。
// 欄位：laborInsurance 等存「按天數算好的」金額（薪資單、儀表板、雲端都直接讀）；整月金額另存 insFull，下個月沿用整月。
// 手動修正：insManual=true 就不再自動算（畫面可改回自動）。
// ⚠️ 從別店調進來（transferFrom 且到職日＝調店日）不算新到職，照整月。
const INS_FIELDS = ['laborInsurance','healthInsurance','dependentInsurance','laborEr','healthEr','pensionEr'];
function insDayPlan(emp, ym) {
  if(!emp || !ym) return null;
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  const first = `${ym}-01`, end = `${ym}-${String(last).padStart(2,'0')}`;
  let st = emp.startDate || '';
  if(emp.transferFrom && emp.transferDate && emp.transferDate === st) st = '';
  const lastIns = emp.retireDate ? shiftDateAdd(emp.retireDate, -1) : '';
  if(st && st > end) return { laborDays: 0, healthFull: false, why: `${st} 才到職，這個月不用保費` };
  if(lastIns && lastIns < first) return { laborDays: 0, healthFull: false, why: `${emp.retireDate} 已離職，這個月不用保費` };
  const joins = !!(st && st > first && st <= end);
  const leaves = !!(lastIns && lastIns >= first && lastIns < end);
  if(!joins && !leaves) return null;   // 整月在職
  const fromD = joins ? +st.slice(8) : 1;
  const toD = leaves ? Math.min(30, +lastIns.slice(8)) : 30;
  const days = Math.max(1, Math.min(30, toD - fromD + 1));
  const md = d => `${+d.slice(5,7)}/${+d.slice(8)}`;
  const why = joins && leaves ? `${md(st)} 到職、${md(lastIns)} 最後一天`
    : joins ? `${md(st)} 到職` : `${md(lastIns)} 最後一天（${md(emp.retireDate)} 離職）`;
  return { laborDays: days, healthFull: !leaves, why };
}
/** 這個級距的整月保費（一律從級距表拿，不拿紀錄上可能已經按天數打過折的數字）；找不到級距回 null */
function insGradeFull(rec, noHealth) {
  const g = (insTableOf(rec)?.grades || [])[rec.insuranceGrade]; if(!g) return null;
  const h = noHealth ? 0 : +g.healthEmp || 0;
  return { laborInsurance: +g.laborEmp || 0, healthInsurance: h, dependentInsurance: h * (+rec.dependentCount || 0),
    laborEr: +g.laborEr || 0, healthEr: noHealth ? 0 : +g.healthEr || 0, pensionEr: +g.pension || 0 };
}
/** 依本月到職／離職調整保費；手動修正過就不動 */
function applyInsProration(rec, emp) {
  if(!rec || rec.insManual) return;
  if(rec.insuranceGrade == null || rec.insuranceGrade < 0) { rec.insFull = null; rec.insDays = null; return; }
  // ⚠️ 2027-01-01：原本整月金額沿用紀錄上的數字，按天數的月份切換「健保未投保」時會把已打折的勞保再打一次折（按幾次折幾次）
  const old = rec.insFull || rec, noHealth = !!rec.healthUninsured || !(+old.healthInsurance);
  const full = insGradeFull(rec, noHealth) || INS_FIELDS.reduce((o, k) => (o[k] = +old[k] || 0, o), {});
  if(noHealth) rec.healthUninsured = true;   // 上個月帶過來的紀錄曾漏掉這個標記 → 畫面寫「已投保」卻是 0 元
  const plan = insDayPlan(emp, currentMonth);
  if(!plan) { INS_FIELDS.forEach(k => { rec[k] = full[k]; }); rec.insFull = null; rec.insDays = null; if(rec.ptm) syncInsExtra(rec); return; }
  rec.insFull = full;
  rec.insDays = { labor: plan.laborDays, healthFull: plan.healthFull, why: plan.why };
  const r = v => Math.round(v * plan.laborDays / 30);
  rec.laborInsurance = r(full.laborInsurance); rec.laborEr = r(full.laborEr); rec.pensionEr = r(full.pensionEr);
  rec.healthInsurance = plan.healthFull ? full.healthInsurance : 0;
  rec.healthEr = plan.healthFull ? full.healthEr : 0;
  rec.dependentInsurance = plan.healthFull ? full.dependentInsurance : 0;
  if(rec.ptm) syncInsExtra(rec);
}
/** 改了級距／健保／眷屬：畫面上的值是整月 → 整月重記一次再按天數算 */
function reapplyInsProration(rec, empName) {
  if(!rec || rec.insManual) return;
  rec.insFull = null;
  applyInsProration(rec, empList.find(e => e.name === empName));
}
function insSetManual(empName, on) {
  const rec = getSalaryRecord(empName); if(!rec) return;
  if(on) rec.insManual = true;
  else {
    rec.insManual = false;
    Object.assign(rec, insGradeFull(rec, !!rec.healthUninsured) || rec.insFull || {});
    rec.insFull = null;
    applyInsProration(rec, empList.find(e => e.name === empName));
  }
  _rerenderModal(empName, rec);
}
function insManualEdit(empName, field, value) {
  const rec = getSalaryRecord(empName); if(!rec || !rec.insManual || INS_FIELDS.indexOf(field) < 0) return;
  rec[field] = Math.max(0, Math.round(parseFloat(value) || 0));
  _rerenderModal(empName, rec);
}
/** 保費說明（按天數時一定顯示；手動時可改數字） */
function renderInsDaysNote(empName, rec, ro) {
  if(rec.insuranceGrade == null || rec.insuranceGrade < 0) return '';
  const d = rec.insDays, f = rec.insFull;
  if(!d && !rec.insManual) return '';
  const esc = String(empName).replace(/'/g, "\\'");
  let h = '<div style="margin:6px 0 8px;padding:8px 10px;border-radius:8px;background:#fff;border:1px dashed #fca5a5;font-size:12px;line-height:1.6;">';
  if(d) {
    h += `<b>本月 ${d.why}：保費按天數算</b><br>`
      + `・勞保、勞退：${d.labor}／30 天${f ? `（整月：勞保個人 $${(+f.laborInsurance).toLocaleString()}、公司 $${(+f.laborEr).toLocaleString()}、勞退 $${(+f.pensionEr).toLocaleString()}，各乘 ${d.labor}/30）` : ''}<br>`
      + `・健保：${d.healthFull ? '投保當月收全月' : '退保當月免繳'}<br>`
      + '<span style="color:var(--text-muted);">依據：勞保每月以 30 日計、勞退到職日起算到離職當日、健保投保當月全月／退保當月免繳。</span>';
  }
  if(rec.insManual) {
    h += `${d ? '<br>' : ''}<b style="color:#b45309;">✏️ 已手動修正（不再自動計算）</b>`;
    if(!ro) {
      const inp = (k, label) => `<label style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;">${label}<input class="salary-input" type="number" min="0" value="${+rec[k] || 0}" style="width:90px;" onchange="insManualEdit('${esc}','${k}',this.value)"></label>`;
      h += inp('laborInsurance', '勞保（個人）') + inp('laborEr', '勞保（公司）') + inp('healthInsurance', '健保（個人）') + inp('healthEr', '健保（公司）') + inp('pensionEr', '勞退（公司）')
        + `<button onclick="insSetManual('${esc}', false)" style="margin-top:6px;border:0;border-radius:6px;padding:4px 10px;background:#e2e8f0;font-weight:700;cursor:pointer;">↩︎ 回到自動計算</button>`;
    }
  } else if(!ro) {
    h += `<br><button onclick="insSetManual('${esc}', true)" style="margin-top:4px;border:0;border-radius:6px;padding:4px 10px;background:#fde68a;font-weight:700;cursor:pointer;">✏️ 手動修正</button>`;
  }
  return h + '</div>';
}

function renderInsuranceSection(empName, rec, idx) {
  const ro = isInsuranceReadonly();
  // insuranceGrade: null=未設定, -1=未投保, 0..N=grades陣列索引
  const gradeIdx  = rec.insuranceGrade ?? null;
  const gradeSet  = gradeIdx !== null && gradeIdx !== undefined;
  const gradeObj  = (gradeSet && gradeIdx >= 0) ? (insTableOf(rec)?.grades||[])[gradeIdx] : null;
  const laborVal  = rec.laborInsurance  || 0;
  const healthVal = rec.healthInsurance || 0;
  const depCount  = rec.dependentCount  || 0;
  const depTotal  = healthVal * depCount;

  // ── 投保級距選擇器 ──
  const gradeLabel = !gradeSet ? '—'
    : gradeIdx === -1 ? '未投保'
    : gradeObj ? (gradeObj.type === 'partTime'
        ? `月薪 ${gradeObj.wageMin.toLocaleString()}~${gradeObj.wageMax.toLocaleString()}`
        : `$${gradeObj.insuredSalary.toLocaleString()}`)
    : '—';

  const grades = insTableOf(rec)?.grades || [];
  const ptGrades = grades.map((g,i)=>({...g,i})).filter(g=>g.type==='partTime');
  const ftGrades = grades.map((g,i)=>({...g,i})).filter(g=>g.type==='fullTime');

  const gradeSelector = ro
    ? `<div class="salary-row"><span class="salary-row-label">投保級距</span>
        <span class="salary-row-val">${gradeLabel}</span></div>`
    : `<div class="salary-row"><span class="salary-row-label">投保級距</span>
        <select class="salary-input" style="width:150px;font-size:12px;"
          onchange="onInsuranceGradeChange('${empName}',this.value,${idx})">
          <option value="">— 未設定 —</option>
          <option value="-1" ${gradeIdx===-1?'selected':''}>未投保</option>
          <optgroup label="── 部分工時 ──">
            ${ptGrades.map(g=>`<option value="${g.i}" ${gradeIdx===g.i?'selected':''}>月薪 ${g.wageMin.toLocaleString()}~${g.wageMax.toLocaleString()}</option>`).join('')}
          </optgroup>
          <optgroup label="── 月薪制 ──">
            ${ftGrades.map(g=>`<option value="${g.i}" ${gradeIdx===g.i?'selected':''}>$${g.insuredSalary.toLocaleString()}</option>`).join('')}
          </optgroup>
        </select></div>`;

  // ── 勞保費（永遠唯讀，只能由級距帶入）──
  const laborRow = `<div class="salary-row"><span class="salary-row-label">勞保費（個人）</span>
      <span class="salary-row-val">$${laborVal.toLocaleString()}</span></div>
     ${gradeSet && gradeIdx >= 0
       ? `<div style="font-size:12px;color:#94a3b8;text-align:right;margin-top:-6px;padding-bottom:4px;">
            雇主負擔：$${(rec.laborEr||0).toLocaleString()}</div>` : ''}`;

  // ── 健保費（永遠唯讀，只能由級距帶入）+ 健保未投保切換 ──
  const healthUninsured = !!rec.healthUninsured;
  const healthToggle = (!ro && gradeSet && gradeIdx >= 0)
    ? `<button onclick="toggleHealthUninsured('${empName}',${idx})"
        style="background:${healthUninsured?'#fce8e6':'#e8f5e9'};color:${healthUninsured?'#d93025':'#2e7d32'};
               border:none;border-radius:6px;padding:3px 8px;font-size:12px;font-weight:700;cursor:pointer;margin-left:6px;white-space:nowrap;">
        ${healthUninsured?'未投保':'已投保'}</button>` : '';
  const healthErLine = (gradeSet && gradeIdx >= 0 && !healthUninsured)
    ? `<div style="font-size:12px;color:#94a3b8;text-align:right;margin-top:-6px;padding-bottom:4px;">
         雇主負擔：$${(rec.healthEr||0).toLocaleString()}</div>` : '';

  const healthRow = `<div class="salary-row">
      <span class="salary-row-label" style="display:flex;align-items:center;">健保費（個人）${healthToggle}</span>
      <span class="salary-row-val">$${healthVal.toLocaleString()}</span></div>
     ${healthErLine}`;

  // ── 眷屬人數 ──
  const depRow = ro
    ? (depCount > 0
        ? `<div class="salary-row" style="font-size:12px;">
            <span class="salary-row-label">眷屬健保（${depCount}人）</span>
            <span style="font-weight:800;">$${depTotal.toLocaleString()}</span></div>` : '')
    : `<div class="salary-row"><span class="salary-row-label">眷屬人數</span>
        <input class="salary-input" type="number" min="0" max="9" value="${depCount}" style="width:70px;"
          onchange="onDependentCountChange('${empName}',this.value,${idx})"></div>
       ${depCount > 0
         ? `<div style="font-size:12px;color:var(--text-muted);text-align:right;padding-bottom:4px;">
              健保 $${healthVal.toLocaleString()} × ${depCount}人 =
              <strong style="color:var(--text);">$${depTotal.toLocaleString()}</strong></div>` : ''}`;

  // ── 勞退個人自提 ──
  const pensionRow = ro
    ? `<div class="salary-row"><span class="salary-row-label">勞退個人自提</span>
        <span class="salary-row-val">$${(rec.laborPension||0).toLocaleString()}</span></div>`
    : `<div class="salary-row"><span class="salary-row-label">勞退個人自提</span>
        <input class="salary-input" type="number" value="${rec.laborPension||0}"
          onchange="updateField('${empName}','laborPension',this.value,${idx})"></div>`;

  // ── 雇主勞退提撥 6%（灰字） ──
  const pensionErRow = rec.pensionEr
    ? `<div style="font-size:12px;color:#94a3b8;text-align:right;margin-top:-6px;padding-bottom:4px;">
         雇主勞退提撥：$${rec.pensionEr.toLocaleString()}</div>` : '';

  // ── 部分工時月薪：員工自願提高級距，差額由員工負擔 ──
  let insExtraRow = '';
  if(rec.ptm) {
    const bIdx = rec.ptm.baseGradeIdx;
    const bObj = bIdx != null && bIdx >= 0 ? grades[bIdx] : null;
    const bLabel = g => g.type === 'partTime' ? `月薪 ${g.wageMin.toLocaleString()}~${g.wageMax.toLocaleString()}` : `$${g.insuredSalary.toLocaleString()}`;
    insExtraRow = (ro
      ? `<div class="salary-row"><span class="salary-row-label">依實際薪資應投保級距</span><span class="salary-row-val">${bObj ? bLabel(bObj) : '—'}</span></div>`
      : `<div class="salary-row"><span class="salary-row-label">依實際薪資應投保級距</span>
          <select class="salary-input" style="width:150px;font-size:12px;" onchange="onPtmBaseGradeChange('${empName}',this.value)">
            <option value="">— 跟上面一樣 —</option>
            <optgroup label="── 部分工時 ──">${ptGrades.map(g=>`<option value="${g.i}" ${bIdx===g.i?'selected':''}>${bLabel(g)}</option>`).join('')}</optgroup>
            <optgroup label="── 月薪制 ──">${ftGrades.map(g=>`<option value="${g.i}" ${bIdx===g.i?'selected':''}>${bLabel(g)}</option>`).join('')}</optgroup>
          </select></div>`)
      + `<div class="salary-row"><span class="salary-row-label">自願提高級距差額 <span style="font-size:11px;color:var(--text-muted);">公司多付的勞保＋健保＋勞退，由員工負擔</span></span>
          <span class="salary-row-val">$${(rec.insExtraDeduct||0).toLocaleString()}</span></div>`;
  }

  return `<div class="salary-section" style="background:#fef2f2;border-radius:10px;padding:12px;">
    <div class="salary-section-title" style="color:#991b1b;">代扣項目${ro&&!canApprove()?'<span style="font-size:11px;font-weight:500;color:#b91c1c;margin-left:6px;">送審後不可修改</span>':''}</div>
    ${insTableOf(rec) && String(insTableOf(rec).year) !== currentMonth.slice(0,4) ? `<div style="font-size:12px;color:#b45309;font-weight:700;margin-bottom:6px;">⚠️ 目前用的是 ${insTableOf(rec).year} 年的勞健保費率</div>` : ''}
    ${gradeSelector}
    ${renderInsDaysNote(empName, rec, ro)}
    ${laborRow}
    ${healthRow}
    ${depRow}
    ${pensionRow}
    ${pensionErRow}
    ${insExtraRow}
  </div>`;
}

// ===== 投保級距變更 =====
function onInsuranceGradeChange(empName, value, idx) {
  let rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName);
  if(!rec) { rec = buildDefaultRecord(emp); salaryData.records.push(rec); }

  if(!value) {
    rec.insuranceGrade = null;
    rec.laborEr = 0; rec.healthEr = 0; rec.pensionEr = 0;
  } else if(value === '-1') {
    // 未投保：全部清零
    rec.insuranceGrade = -1;
    rec.laborInsurance = 0; rec.healthInsurance = 0;
    rec.laborEr = 0; rec.healthEr = 0; rec.pensionEr = 0;
    rec.healthUninsured = false;
  } else {
    const gradeIdx = parseInt(value);
    const grade = (insTableOf(rec)?.grades || [])[gradeIdx];
    if(grade) {
      rec.insuranceGrade = gradeIdx;
      rec.laborInsurance = grade.laborEmp;
      rec.healthInsurance = grade.healthEmp;
      rec.laborEr  = grade.laborEr;
      rec.healthEr = grade.healthEr;
      rec.pensionEr= grade.pension;
      rec.healthUninsured = false;
    }
  }
  const dc = rec.dependentCount || 0;
  rec.dependentInsurance = (rec.healthInsurance || 0) * dc;
  rec.hasDependent = dc > 0;
  syncInsExtra(rec);
  reapplyInsProration(rec, empName);
  _rerenderModal(empName, rec);
}

function toggleHealthUninsured(empName, idx) {
  let rec = getSalaryRecord(empName);
  if(!rec) return;
  rec.healthUninsured = !rec.healthUninsured;
  // 六個金額都重新從級距表拿整月的，再按天數算（只改健保會讓已打折的勞保、勞退再打一次折）
  const full = insGradeFull(rec, rec.healthUninsured) || {};
  (rec.insManual ? ['healthInsurance','healthEr','dependentInsurance'] : INS_FIELDS).forEach(k => { if(full[k] != null) rec[k] = full[k]; });   // 手動修正過的勞保、勞退不動
  delete rec._healthErBackup;
  reapplyInsProration(rec, empName);
  _rerenderModal(empName, rec);
}

function onDependentCountChange(empName, value, idx) {
  let rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName);
  if(!rec) { rec = buildDefaultRecord(emp); salaryData.records.push(rec); }

  const count = Math.max(0, parseInt(value) || 0);
  rec.dependentCount = count;
  rec.hasDependent   = count > 0;
  // 按天數時畫面上的健保可能是 0（退保當月免繳）→ 用整月健保費乘，再按天數套一次
  if(rec.insFull) { rec.insFull.dependentInsurance = (rec.insFull.healthInsurance || 0) * count; applyInsProration(rec, emp); }
  else rec.dependentInsurance = (rec.healthInsurance || 0) * count;
  _rerenderModal(empName, rec);
}

function _rerenderModal(empName, rec) {
  const emp = empList.find(e => e.name === empName) || { name: empName, role: rec.role };
  document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
  document.getElementById('empModalTotal').textContent = `$${calcTotal(rec).toLocaleString()}`;
  switchModalTab(currentModalTab, false);
  document.querySelectorAll('.emp-salary-card').forEach(card => {
    if(card.dataset.emp === empName) {
      const el = card.querySelector('.emp-salary-total');
      if(el) el.textContent = `$${calcTotal(rec).toLocaleString()}`;
    }
  });
  triggerAutoSave();
}

// ===== 正職時薪支援 =====
function calcHourlySupportHours(empName) { return SalaryCalc.calcHourlySupportHours(empName, { scheduleData, currentMonth }); }

let hourlySupportTarget = null;
function openHourlySupportModal(empName) {
  hourlySupportTarget = empName;
  const rec = getSalaryRecord(empName) || {};
  const h = calcHourlySupportHours(empName);
  document.getElementById('hourlySupportRate').value = rec.hourlySupportRate || '';
  document.getElementById('hourlySupportHours').textContent = h;
  updateHourlySupportPreview();
  document.getElementById('hourlySupportRate').oninput = updateHourlySupportPreview;
  openModal('hourlySupportModal');
}
function updateHourlySupportPreview() {
  const rate = parseFloat(document.getElementById('hourlySupportRate').value) || 0;
  const h = parseFloat(document.getElementById('hourlySupportHours').textContent) || 0;
  document.getElementById('hourlySupportPreview').textContent =
    rate > 0 ? `$${rate} × ${h}h = $${Math.round(rate*h).toLocaleString()}` : '請輸入時薪';
}
function saveHourlySupport() {
  if(!hourlySupportTarget) return;
  const rate = parseFloat(document.getElementById('hourlySupportRate').value) || 0;
  let rec = getSalaryRecord(hourlySupportTarget);
  const emp = empList.find(e => e.name === hourlySupportTarget);
  if(!rec) { rec = buildDefaultRecord(emp); salaryData.records.push(rec); }
  rec.hourlySupportRate = rate;
  closeModal('hourlySupportModal');
  if(emp) {
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
  }
  triggerAutoSave();
  showToast('✅ 時薪支援時薪已儲存');
}

// ===== 自訂平日加班時薪 =====
let customOtTarget = null;

function openCustomOtModal(empName) {
  customOtTarget = empName;
  const rec = getSalaryRecord(empName) || {};
  document.getElementById('customOt_rate').value = rec.customOtRate || '';
  const x134 = document.getElementById('customOt_x134');
  x134.checked = rec.customOtX134 !== false;
  updateCustomOtPreview();
  x134.onchange = updateCustomOtPreview;
  document.getElementById('customOt_rate').oninput = updateCustomOtPreview;
  openModal('customOtModal');
}

function updateCustomOtPreview() {
  const rate = parseFloat(document.getElementById('customOt_rate').value) || 0;
  const x134 = document.getElementById('customOt_x134').checked;
  const rec = getSalaryRecord(customOtTarget) || {};
  const otH = parseFloat(rec.otHours || 0);
  const amt = x134 ? Math.ceil(rate * 1.34 * otH) : Math.ceil(rate * otH);
  document.getElementById('customOt_x134_label').textContent = x134 ? '啟用（×1.34）' : '停用（不乘倍率）';
  document.getElementById('customOt_preview').textContent =
    rate > 0 ? `$${rate} ${x134?'× 1.34 ':''} × ${otH}h = $${amt.toLocaleString()}` : '請輸入自訂時薪';
}

function saveCustomOt() {
  if(!customOtTarget) return;
  const rate = parseFloat(document.getElementById('customOt_rate').value);
  const x134 = document.getElementById('customOt_x134').checked;
  let rec = getSalaryRecord(customOtTarget);
  const emp = empList.find(e => e.name === customOtTarget);
  if(!rec) { rec = buildDefaultRecord(emp); salaryData.records.push(rec); }
  rec.customOtEnabled = true;                    // ✅ 啟用旗標（允許 rate=0）
  rec.customOtRate = isNaN(rate) ? 0 : rate;
  rec.customOtX134 = x134;
  closeModal('customOtModal');
  if(emp) {
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
  }
  triggerAutoSave();
  showToast('✅ 自訂加班時薪已儲存');
}

function clearCustomOt() {
  if(!customOtTarget) return;
  const rec = getSalaryRecord(customOtTarget);
  if(rec) { rec.customOtEnabled = false; rec.customOtRate = 0; rec.customOtX134 = true; }
  document.getElementById('customOt_rate').value = '';
  document.getElementById('customOt_x134').checked = true;
  updateCustomOtPreview();
  showToast('✅ 已恢復系統預設');
}


// ===== 眷屬健保切換 =====

// ===== 流程控制 =====
async function recallSalary() {
  if(!(await uiConfirm('確定收回薪資送審？收回後可以重新修改。'))) return;
  showLoading('收回中...');
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData, status: 'draft',
      recalledAt: new Date().toISOString(),
      recalledBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'draft';
    updateStatusBadge(); renderBottomAction(); renderEmpList();
    renderMonthInfo();
    showToast('✅ 已收回，可重新修改');
  } catch(e) { showToast('❌ 收回失敗：' + e.message); }
  hideLoading();
}

async function rejectSalary() {
  if(!(await uiConfirm('確定退回薪資？退回後店長可重新修改。'))) return;
  showLoading('退回中...');
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData, status: 'draft',
      rejectedAt: new Date().toISOString(),
      rejectedBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'draft';
    updateStatusBadge(); renderBottomAction(); renderEmpList();
    renderMonthInfo();
    showToast('✅ 已退回給店長修改');
  } catch(e) { showToast('❌ 退回失敗：' + e.message); }
  hideLoading();
}


// ===== 薪資單（2026-12-07：只剩勞檢資料嵌入用 ?embed=1；Email 寄送已拿掉，使用者說不需要）=====
function openPayslipModal() {
  if(!canApprove() && !(_embedPayslip && (salaryData.status || 'draft') === 'published')) {
    if(_embedPayslip) document.getElementById('appShell').insertAdjacentHTML('afterbegin', '<div style="padding:16px;font-weight:700;">這個月薪資還沒發布，發布後才看得到薪資單</div>');
    return;
  }
  const sel = document.getElementById('payslipEmpSelect');
  sel.innerHTML = empList.map(e =>
    `<option value="${e.name}">${e.name}（${e.role||''}）</option>`
  ).join('');
  renderPayslip();
  openModal('payslipModal');
}

// 建立全店薪資單 HTML（一張A4兩人）
/** sigMap：電子簽名版才有，empName → {img, at, account} 或 {text}；空白版不給 */
function buildAllPayslipsHtml(sigMap) {
  const [y, m] = currentMonth.split('-').map(Number);
  let html = `<style>
    @page { size: A4; margin: 8mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: 'Microsoft JhengHei','PingFang TC',Arial,sans-serif; }
    .payslip-page {
      width: 100%;
      height: 277mm;
      page-break-after: always;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .payslip-half {
      flex: 1;
      max-height: 133mm;
      padding: 8px 12px;
      border: 1.5px solid #1a73e8;
      border-radius: 6px;
      overflow: hidden;
      font-size: 11px;
    }
    .cut-line { text-align:center; color:#aaa; font-size:10px; margin: 3px 0; border-top: 1px dashed #ccc; padding-top: 3px; flex-shrink:0; }
    .ps-title { text-align:center; background:#1a73e8; color:white; padding:5px; border-radius:4px 4px 0 0; margin:-8px -12px 8px; }
    .ps-grid { display:grid; grid-template-columns:1fr 1fr; gap:3px; }
    .ps-row { display:flex; justify-content:space-between; padding:2px 0; border-bottom:1px solid #f1f3f4; font-size:10px; }
    .ps-total { display:flex; justify-content:space-between; padding:4px 0; font-weight:900; font-size:12px; border-top:2px solid #1a73e8; margin-top:4px; }
    .deduct { color:#d93025; }
    .sign-row { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:6px; }
    .sign-box { border-top:1px solid #e2e8f0; padding-top:4px; text-align:center; font-size:10px; color:#64748b; }
    @media print {
      .payslip-page { page-break-after: always; }
    }
  </style>`;

  const emps = empList.filter(e => getSalaryRecord(e.name));
  // 每兩人一頁
  for(let i = 0; i < emps.length; i += 2) {
    html += `<div class="payslip-page">`;
    html += buildSinglePayslipHtml(emps[i], y, m, sigMap && sigMap[emps[i].name]);
    if(emps[i+1]) {
      html += `<div class="cut-line">✂ ─────────────────────────────</div>`;
      html += buildSinglePayslipHtml(emps[i+1], y, m, sigMap && sigMap[emps[i+1].name]);
    }
    html += `</div>`;
  }
  return html;
}

// 薪資單上的到職日（2026-12-07 使用者）：先用特休帳本的到職日（leaves/{年}.hireDate＝真正到職日），
// 沒有才用員工資料的 startDate——⚠️ 調店時 startDate 會被改成調店日，不是到職日
function payslipHireDate(emp) {
  return ((leaveDataMap[emp.name] || {}).hireDate) || emp.startDate || '--';
}

function buildSinglePayslipHtml(emp, y, m, sig) {
  const rec = getSalaryRecord(emp.name);
  if(!rec) return '';
  const role = effSalaryRole(emp, rec);
  const isPartTime = role === ROLE_PART;
  const gross = calcGross(rec);
  const deduct = calcDeduct(rec);
  const net = calcTotal(rec);
  const rph = isPartTime ? 0 : hourlyRate(rec);
  const isMgr = role === ROLE_MANAGER;
  const { totalH, otH } = calcEmpHours(emp.name);
  const weekends = isPartTime ? null : getMonthWeekendDays(currentMonth);
  const offDays = isPartTime ? 0 : calcMonthOffDays(emp.name, currentMonth);
  const lateDeductAmt = isPartTime ? 0 : Math.round(rph/60*(rec.lateMinutes||0));
  // 加班費正確計算（customOtEnabled flag）
  const _hasCustomOt = rec.customOtEnabled === true;
  const _otRate = _hasCustomOt ? parseFloat(rec.customOtRate||0) : Math.ceil(rph);
  const _otMult = _hasCustomOt ? (rec.customOtX134 !== false ? 1.34 : 1) : 1.34;
  const otPayAmt = isPartTime ? 0 : Math.ceil(_otRate * _otMult * parseFloat(rec.otHours||0));
  const otPayLabel = isPartTime ? '' : (_hasCustomOt
    ? `$${_otRate}${_otMult>1?'×1.34':''}×${rec.otHours||0}h`
    : `$${Math.ceil(rph)}×1.34×${rec.otHours||0}h`);
  const workedH = detectHolidayWork(emp.name, currentMonth);
  const holidayHoursVal = isPartTime ? (rec.holidayHours||0) : calcEmpHolidayHours(emp.name);
  const pensionBase = parseFloat(rec.baseSalary||0) + parseFloat(rec.fullAttendBonus||0);

  // 特補休資料
  const _li2 = leaveDataMap[emp.name] || {};
  const _pa2 = payslipAnnual(emp.name);
  const _annualDays2 = _pa2 ? _pa2.annual : '--';
  const _usedAnnual2 = _pa2 ? _pa2.used : '--';
  const _remainAnnual2 = _pa2 ? _pa2.remain : '--';
  const _compBatches2 = compLogMap[emp.name] || [];
  const _remainComp2 = _compBatches2.length > 0
    ? _compBatches2.reduce((s, b) => s + Math.max(0, b.days - b.used), 0)
    : (typeof _li2.earnedComp==='number' && typeof _li2.usedComp==='number')
      ? _li2.earnedComp - _li2.usedComp : '--';
  const _fmt2 = v => v === '--' ? '--' : String(v);
  // 考勤欄（2026-11-25 使用者：特休、已休、未休都要列，正職工讀一樣）：[標籤, 值] × 5 格
  const _kq2 = isPartTime
    ? [['工時', totalH + 'h'], ['時薪', `$${rec.wage||0}`], ['特休', _fmt2(_annualDays2)], ['特休已休', _fmt2(_usedAnnual2)], ['特休未休', _fmt2(_remainAnnual2)]]
    : [['特休', _fmt2(_annualDays2)], ['特休已休', _fmt2(_usedAnnual2)], ['特休未休', _fmt2(_remainAnnual2)], ['剩餘補休天數', _fmt2(_remainComp2)], ['', '']];

  // 加班費計算基礎是否顯示
  const showOtBasis = !isPartTime && !isMgr && (
    parseFloat(rec.otHours||0)>0 || parseFloat(rec.restDayOtPay||0)>0 ||
    parseFloat(rec.holidayOtPay||0)>0 || parseFloat(rec.lateMinutes||0)>0
  );
  const companyPension = Math.round(pensionBase * 0.06);
  // 公司提撥退休金（原本只印「金額」兩個字、沒填數字）
  // 使用者 2026-11-25：沒設投保級距就顯示 --（不推算）；工讀照樣有提撥（勞退條例 §6），有級距就印級距的雇主提撥
  const _pensionEr2 = (rec.insuranceGrade != null) ? Math.round(parseFloat(rec.pensionEr || 0)) : null;
  const _supH2 = calcHourlySupportHours(emp.name);
  const _supRate2 = parseFloat(rec.hourlySupportRate||0);
  const _supAmt2 = Math.round(_supH2 * _supRate2);

  // 表格行生成
  const row = (label, val, cls='') =>
    `<tr><td style="padding:3px 6px;border:1px solid #ccc;${cls}">${label}</td><td style="padding:3px 6px;border:1px solid #ccc;text-align:right;${cls}">${val}</td></tr>`;

  // 薪資項目
  let earningRows = '';
  let deductItemRows = '';
  let attendRows = '';

  if(isPartTime && rec.ptm) {
    const b = (salaryData.status === 'published' && rec.ptmCalc) || ptmBreak(rec); // 已發布讀快照，草稿即時算
    b.items.forEach(x => { earningRows += row(x.label, `${x.amt<0?'-':''}$${Math.abs(x.amt).toLocaleString()}`); });
    deductItemRows += row('勞保費', `$${(rec.laborInsurance||0).toLocaleString()}`);
    deductItemRows += row('健保費', `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`);
    deductItemRows += row('勞退個人自提', `$${(rec.laborPension||0).toLocaleString()}`);
    if(parseFloat(rec.insExtraDeduct||0)>0) deductItemRows += row('自願提高投保級距差額', `$${parseFloat(rec.insExtraDeduct).toLocaleString()}`);
    deductItemRows += row(rec.otherDeductionNote||'其他扣款', `$${(parseFloat(rec.otherDeduction)||0).toLocaleString()}`);
    attendRows += row('約定出勤日數', `${b.agreed} 天`);
    attendRows += row('實際出勤日數', `${b.creditDays} 天`);
    if(b.waivedDays > 0) attendRows += row('店家未排、不扣', `${b.waivedDays} 天`);
    attendRows += row('日薪／時薪', `$${b.dayRate.toLocaleString()}／$${b.hourRate.toLocaleString()}`);
  } else if(isPartTime) {
    earningRows += row('本薪', `$${Math.round((rec.wage||0)*totalH).toLocaleString()}`);
    earningRows += row('全勤獎金', '$0');
    earningRows += row('職務津貼', `$${(rec.roleBonus||0).toLocaleString()}`);
    earningRows += row('績效獎金', '$0');
    earningRows += row(rec.otherBonusNote ? `其他獎金/津貼（${rec.otherBonusNote}）` : '其他獎金/津貼', `$${(rec.otherBonus||0).toLocaleString()}`);
    earningRows += row('國定假日加給', `$${Math.round((rec.wage||0)*(rec.holidayHours||0)*1).toLocaleString()}`);
    deductItemRows += row('勞保費', `$${(rec.laborInsurance||0).toLocaleString()}`);
    deductItemRows += row('健保費', `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`);
    deductItemRows += row('勞退個人自提', `$${(rec.laborPension||0).toLocaleString()}`);
    deductItemRows += row('其他扣款', '$0');
    attendRows += row('平日加班時數', `${otH}h`);
    attendRows += row('國定假日時數', `${rec.holidayHours||0}h`);
    attendRows += row('遲到分鐘數', `${rec.lateMinutes||0}分`);
    attendRows += row('加班費計算基礎', `$${Math.round(rph)}`);
  } else {
    earningRows += row('本薪', `$${(rec.baseSalary||0).toLocaleString()}`);
    earningRows += row('全勤獎金', `$${(rec.fullAttendBonus||0).toLocaleString()}`);
    if(role === ROLE_FULL) {
      earningRows += row('職務津貼', `$${(rec.roleBonus||0).toLocaleString()}`);
      earningRows += row('績效獎金', '$0');
    } else {
      const mgmtTotal = ['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s,k)=>s+parseFloat(rec[k]||0),0);
      earningRows += row('管理責任獎金', `$${mgmtTotal.toLocaleString()}`);
      earningRows += row('績效獎金', `$${(rec.performance||0).toLocaleString()}`);
    }
    earningRows += row(rec.otherBonusNote ? `其他獎金/津貼（${rec.otherBonusNote}）` : '其他獎金/津貼', `$${(rec.otherBonus||0).toLocaleString()}`);
    earningRows += row('平日加班', `+$${otPayAmt.toLocaleString()}`);
    earningRows += row('遲到扣款', `-$${lateDeductAmt.toLocaleString()}`, 'color:#d93025;');
    deductItemRows += row('勞保費', `$${(rec.laborInsurance||0).toLocaleString()}`);
    deductItemRows += row('健保費', `$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}`);
    deductItemRows += row('勞退個人自提', `$${(rec.laborPension||0).toLocaleString()}`);
    deductItemRows += row('其他扣款', '$0');
    attendRows += row('平日加班時數', `${otH}h`);
    attendRows += row('國定假日時數', `${workedH.length}天`);
    attendRows += row('遲到分鐘數', `${rec.lateMinutes||0}分`);
    attendRows += row('加班費計算基礎', `$${Math.round(rph)}`);
  }

  // 補休資訊
  const givenLeave = parseFloat(rec.givenLeave||0);
  const shortage = isPartTime ? 0 : Math.max(0, (weekends?.total||0) - offDays);

  return `<div class="payslip-half">
    <table style="width:100%;border-collapse:collapse;font-size:11px;margin-bottom:6px;">
      <tr>
        <td style="border:1px solid #ccc;padding:4px 8px;background:#d9e1f2;font-weight:800;">姓名</td>
        <td style="border:1px solid #ccc;padding:4px 8px;font-weight:700;">${getDisplayName(emp.name)}</td>
        <td style="border:1px solid #ccc;padding:4px 8px;background:#d9e1f2;font-weight:800;">職稱</td>
        <td style="border:1px solid #ccc;padding:4px 8px;font-weight:700;">${role}</td>
        <td style="border:1px solid #ccc;padding:4px 8px;background:#d9e1f2;font-weight:800;">到職日</td>
        <td style="border:1px solid #ccc;padding:4px 8px;font-weight:700;white-space:nowrap;">${payslipHireDate(emp)}</td>
        <td style="border:1px solid #ccc;padding:4px 8px;text-align:center;font-weight:700;">${y}年${m}月份薪資單</td>
      </tr>
    </table>
    <table style="width:100%;border-collapse:collapse;font-size:11px;">
      <tr>
        <th colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;">薪資考勤項目</th>
        <th style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;">金額</th>
        <th colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;">代扣項目</th>
        <th style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;">金額</th>
        <th colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;">考勤</th>
        <th style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;text-align:center;"></th>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">本薪</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${isPartTime ? `$${Math.round((rec.wage||0)*totalH).toLocaleString()}` : `$${(rec.baseSalary||0).toLocaleString()}`}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">勞保費</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${(rec.laborInsurance||0).toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${_kq2[0][0]}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${_kq2[0][1]}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">全勤獎金</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${(rec.fullAttendBonus||0).toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">健保費</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${((rec.healthInsurance||0)+(rec.dependentInsurance||0)).toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${_kq2[1][0]}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${_kq2[1][1]}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${role===ROLE_MANAGER?'管理責任獎金':role===ROLE_FULL?'職務津貼':'職務津貼'}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${role===ROLE_MANAGER?`$${['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s,k)=>s+parseFloat(rec[k]||0),0).toLocaleString()}`:`$${(rec.roleBonus||0).toLocaleString()}`}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">勞退個人自提</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${(rec.laborPension||0).toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${_kq2[2][0]}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${_kq2[2][1]}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">績效獎金</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${(rec.performance||0).toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">其他扣款</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$0</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${_kq2[3][0]}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${_kq2[3][1]}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">其他獎金/津貼</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${(rec.otherBonus||0).toLocaleString()}</td>
        <td colspan="3" style="padding:3px 6px;border:1px solid #ccc;">&nbsp;</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${_kq2[4][0] || '&nbsp;'}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${_kq2[4][1]}</td>
      </tr>
      ${_supRate2 > 0 ? `<tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">時薪支援 ${_supH2}h</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">+$${_supAmt2.toLocaleString()}</td>
        <td colspan="6" style="padding:3px 6px;border:1px solid #ccc;">&nbsp;</td>
      </tr>` : ''}
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">${isMgr?'平日加班':'平日加班'}${otPayLabel?`<br><span style="font-size:9px;color:#64748b;">${otPayLabel}</span>`:''}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${isPartTime?'--':`+$${otPayAmt.toLocaleString()}`}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">平日加班時數</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${isPartTime?'--':`${otH}h`}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">國定假日時數</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${holidayHoursVal}h</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">國定假日加給</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">$${isPartTime?Math.round((rec.wage||0)*(rec.holidayHours||0)*1).toLocaleString():0}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">遲到分鐘數</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${rec.lateMinutes||0}分</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">${showOtBasis?'加班費計算基礎':''}</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;">${showOtBasis?(_hasCustomOt?`自訂 $${_otRate}${_otMult<1.34?'':'×1.34'}`:`$${Math.round(rph)}`):''}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;">遲到扣款</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;color:#d93025;">-$${lateDeductAmt.toLocaleString()}</td>
        <td colspan="2" style="padding:3px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">公司提撥退休金</td>
        <td style="padding:3px 6px;border:1px solid #ccc;text-align:right;font-weight:800;">${_pensionEr2 == null ? '--' : '$' + _pensionEr2.toLocaleString()}</td>
        <td colspan="3" style="padding:3px 6px;border:1px solid #ccc;">&nbsp;</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">應發薪資</td>
        <td style="padding:4px 6px;border:1px solid #ccc;text-align:right;font-weight:800;">$${gross.toLocaleString()}</td>
        <td colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">代扣合計</td>
        <td style="padding:4px 6px;border:1px solid #ccc;text-align:right;font-weight:800;">$${deduct.toLocaleString()}</td>
        <td colspan="2" style="padding:4px 6px;border:1px solid #ccc;background:#d9e1f2;font-weight:800;">實發金額</td>
        <td style="padding:4px 6px;border:1px solid #ccc;text-align:right;font-weight:900;color:#1a73e8;">$${net.toLocaleString()}</td>
      </tr>
    </table>
    <div style="border:1px solid #ccc;padding:5px 8px;font-size:10px;margin-top:4px;min-height:20px;">
      溝通事項：
    </div>
    <div style="border:1px solid #334155;border-radius:4px;padding:6px 10px;margin-top:4px;font-size:10px;">
      <div style="color:#334155;line-height:1.7;margin-bottom:6px;">
        本人確認以上薪資計算明細正確無誤，各項發放、扣款項目及特補休天數均已核對，確認與實際相符。
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">
        <div style="border-top:1px solid #334155;padding-top:4px;">
          <div style="color:#64748b;margin-bottom:${sig ? 2 : 12}px;">員工簽名：</div>
          ${sig && sig.img ? `<img src="${sig.img}" alt="員工電子簽名" style="height:30px;max-width:100%;object-fit:contain;display:block;">`
            : sig && sig.text ? `<div style="color:#b3261e;font-weight:800;">${sig.text}</div>` : ''}
        </div>
        <div style="border-top:1px solid #334155;padding-top:4px;">
          ${sig && sig.img ? `<div style="color:#334155;">電子簽署時間：<b>${psSignedAtText(sig.at)}</b></div>` : `<div style="color:#334155;">日期：____年____月____日</div>`}
        </div>
      </div>
      ${sig && sig.img ? `<div style="font-size:8px;color:#64748b;margin-top:3px;">電子簽署：${psSignedAtText(sig.at)}${sig.account ? `・帳號 ${sig.account}` : ''}・薪資版本 ${String(sig.ver || '').slice(0, 10)}</div>` : ''}
    </div>
  </div>`;
}

// 全店列印：mode 'esign'＝電子簽名版（使用者 2026-11-25；簽了且薪資沒再改的印簽名＋簽署時間到分鐘，其餘印狀態留給手簽）
async function printAllPayslips(mode, asPdf) {
  const win = asPdf ? null : window.open('', '_blank');   // 先開視窗（等讀簽名再開會被瀏覽器當成彈出視窗擋掉）
  let sigMap = null;
  if(mode === 'esign') {
    showLoading('讀取電子簽名...');
    sigMap = await loadPayslipSigs();
    hideLoading();
  }
  const html = buildAllPayslipsHtml(sigMap);
  if(asPdf) {   // 預覽（手機從主畫面開的 App 不支援列印；使用者 2026-11-25：不用 PDF，直接預覽）
    pdfxPreview(html, `${currentStore} ${getMonthLabel(currentMonth)} 薪資單${mode === 'esign' ? '（電子簽名版）' : '（空白版）'}`);
    return;
  }
  win.document.write(`<!DOCTYPE html><html><head>
    <meta charset="UTF-8"><title>${currentStore} ${getMonthLabel(currentMonth)} 薪資單</title>
  </head><body>${html}<script>window.onload=()=>window.print();<\/script></body></html>`);
  win.document.close();
}

/** 簽署時間到分鐘 */
function psSignedAtText(iso) {
  if(!iso) return '';
  const d = new Date(iso), p2 = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p2(d.getMonth()+1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}
/** 本月每個人的薪資單電子簽名：簽收時的薪資指紋＝現在的才算數（薪資改過要重簽，不印舊簽名） */
async function loadPayslipSigs() {
  const out = {}, acks = {};
  try { (await window.db.collection('salaryAck').where('month', '==', currentMonth).get()).forEach(d => { const a = d.data(); if(a.empName) acks[a.empName] = a; }); } catch(e) {}
  await Promise.all(empList.filter(e => getSalaryRecord(e.name)).map(async e => {
    const rec = getSalaryRecord(e.name), ack = acks[e.name];
    if(currentMonth < '2026-06') { out[e.name] = { text: '未經電子簽署' }; return; }   // 薪資簽收制度 2026-06 起（同 my-salary SALARY_ACK_START）
    if(!ack) { out[e.name] = { text: '尚未電子簽署' }; return; }
    if((ack.signedPayHash || '') !== (rec.payHash || '')) { out[e.name] = { text: '簽署後薪資有異動，需重簽' }; return; }
    try {
      const [sd, ud] = await Promise.all([
        window.db.collection('salaryAckSig').doc(`${ack.uid}_${currentMonth}`).get(),
        window.db.collection('users').doc(ack.uid).get()]);
      const img = sd.exists && sd.data().signatureDataUrl;
      out[e.name] = img ? { img, at: ack.signedAt, account: (ud.exists && (ud.data().ID || ud.data().username)) || '', ver: rec.payHash || '' } : { text: '找不到簽名圖，請手簽' };
    } catch(er) { out[e.name] = { text: '讀不到簽名，請手簽' }; }
  }));
  return out;
}

// 建立薪資單 CSS 區塊（供分批共用）
function buildPayslipStyle() {
  return `<style>
    *{box-sizing:border-box;}body{margin:0;font-family:'Microsoft JhengHei','PingFang TC',Arial,sans-serif;}
    .payslip-page{width:100%;page-break-after:always;display:flex;flex-direction:column;}
    .payslip-half{flex:1;padding:8px 12px;border:1.5px solid #1a73e8;border-radius:6px;font-size:11px;}
    .cut-line{text-align:center;color:#aaa;font-size:10px;margin:3px 0;border-top:1px dashed #ccc;padding-top:3px;}
  </style>`;
}


// ===== 月份切換 =====
function changeMonth(offset) {
  const [y, m] = currentMonth.split('-').map(Number);
  let nm = m + offset, ny = y;
  if(nm < 1) { ny--; nm = 12; }
  if(nm > 12) { ny++; nm = 1; }
  const now = new Date();
  const nowYM = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const newYM = `${ny}-${String(nm).padStart(2,'0')}`;

  // 往後限制：不能看未來月份
  if(newYM > nowYM) { showToast('⚠️ 不能查看未來月份'); return; }

  // 往前限制：員工/店長最多12個月前，加盟主/管理者不限
  if(offset < 0) {
    const perm = currentUser?.permission || 'employee';
    if(!['owner','admin'].includes(perm)) {
      const limitDate = new Date(now.getFullYear(), now.getMonth() - 12, 1);
      const limitYM = `${limitDate.getFullYear()}-${String(limitDate.getMonth()+1).padStart(2,'0')}`;
      if(newYM < limitYM) { showToast('⚠️ 最多只能查閱近12個月的薪資'); return; }
    }
  }

  currentMonth = newYM;
  document.getElementById('monthLabel').textContent = getMonthLabel(currentMonth);
  loadSalaryData();
}

// ===== 排班異動後立即同步所有正職/店長加班時數 =====
function autoSyncAllOtHours() {
  if(isReadonly()) return; // 唯讀模式不自動改
  let changed = false;
  empList.forEach(emp => {
    if(effSalaryRole(emp) === ROLE_PART) return; // 工讀(含以工讀計薪)不計加班
    const { otH: schedOtH } = calcEmpHours(emp.name);
    let rec = getSalaryRecord(emp.name);
    if(!rec) {
      // 尚無記錄：建立預設並帶入排班值
      rec = buildDefaultRecord(emp);
      rec.otHours = schedOtH;
      salaryData.records.push(rec);
      changed = true;
      return;
    }
    // 有記錄：若未手動覆寫，且排班計算值與記錄值不同 → 自動更新
    if(!rec.otHoursManual && schedOtH !== parseFloat(rec.otHours||0)) {
      rec.otHours = schedOtH;
      changed = true;
    }
  });
  if(changed) triggerAutoSave(); // 有變動才存檔
}

// ===== 讀取資料 =====
async function loadSalaryData() {
  currentStore = document.getElementById('storeSelector').value || currentStore;
  if(!currentStore) { hideLoading(); return; }
  document.getElementById('headerStore').textContent = currentStore;
  showLoading('載入薪資資料...');
  expandedCards.clear();

  try {
    // 平行讀取：員工名單、當月薪資、上月薪資、displayName
    const [empSnap, salSnap, prevSalSnap, accSnap] = await Promise.all([
      window.db.collection('stores').doc(currentStore).collection('employees').get(),
      window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).get(),
      window.db.collection('stores').doc(currentStore).collection('salary').doc(getPrevMonth(currentMonth)).get(),
      window.db.collection('account').where('store','==',currentStore).get().catch(()=>null),
      InsGrades.load(window.db, currentMonth).catch(()=>null)
    ]);
    insuranceGradesData = InsGrades.forMonth(currentMonth);
    if(!insuranceGradesData) showToast('⚠️ 投保級距表讀不到或數字不對，先不要送審，請聯絡管理員');

    // ✅ displayName 對應表
    displayNameMap = {};
    pendingTransferMap = {};
    if(accSnap) accSnap.forEach(d => {
      const acc = d.data();
      if(acc.empName && acc.displayName) displayNameMap[acc.empName] = acc.displayName;
      // 記錄尚未生效的調店（排班期間會用 supportEmp 排班，需排除出人力支援計算）
      if(acc.empName && acc.pendingStore && acc.transferDate) {
        pendingTransferMap[acc.empName] = { pendingStore: acc.pendingStore, transferDate: acc.transferDate };
      }
    });

    // 員工名單
    empList = [];
    const [curY, curM] = currentMonth.split('-').map(Number);
    const salMonthStart = `${currentMonth}-01`;
    empSnap.forEach(d => {
      const data = d.data();
      const status = data.status;
      const effectDate = data.retireDate || data.transferDate;
      // 守歷史鐵則。離職與調走用同一條線：**生效日當天(含)之後就不屬本月**。
      //  離職：生效日＝第一個不上班的日子。8/1 離職＝8 月一天沒做 → 最後薪資月是 7 月
      //        （與 resignAccessUntil「1號離職→最後薪資是上月的、本月5號發」同一套模型）。
      //        月中離職(8/15)則 8 月仍要算薪 → 8/15 <= 8/01 為 false，正確保留。
      //  調走：生效當月即整月歸新店（7/1 調走則 7 月不列原店）。
      //  ⚠️ 2026-08-28 修：離職原本用 `<`，8/1 離職者會被留在 8 月薪資名單（工時 0），
      //     與 resignAccessUntil 的認定互相矛盾。改 `<=` 後兩邊一致。
      let isEffective = false;
      if(status === '離職' || status === '調走') isEffective = !effectDate || effectDate <= salMonthStart;
      if(isEffective) return; // 該月已不屬本店，跳過

      // ✅ 到職日篩選：到職年月 > 當月年月 → 不顯示
      if(data.startDate) {
        const [sy, sm] = data.startDate.split('-').map(Number);
        if(sy > curY || (sy === curY && sm > curM)) return;
      }

      empList.push({ name: d.id, ...data });
    });
    empList.sort((a,b) => (a.sortKey||0)-(b.sortKey||0));

    // 補查調走員工的 displayName（帳號 store 可能已切換至新門市）
    const transferringEmps = empList.filter(e => e.status === '調走' && e.transferTo && !displayNameMap[e.name]);
    if(transferringEmps.length > 0) {
      const destStores = [...new Set(transferringEmps.map(e => e.transferTo))];
      await Promise.all(destStores.map(async store => {
        const snap = await window.db.collection('account').where('store','==',store).get().catch(()=>null);
        if(snap) snap.forEach(d => {
          const acc = d.data();
          if(acc.empName && acc.displayName && !displayNameMap[acc.empName]) {
            displayNameMap[acc.empName] = acc.displayName;
          }
        });
      }));
    }

    // ✅ 補查名單中 displayName 仍未解析者（含調入過渡期：帳號 store 尚未切到本店，
    //    故 account where store==本店 查不到，改用 empName 逐筆補查）
    const stillMissing = empList.filter(e => !displayNameMap[e.name]).map(e => e.name);
    if(stillMissing.length > 0) {
      await Promise.all(stillMissing.map(async nm => {
        const snap = await window.db.collection('account').where('empName','==',nm).limit(1).get().catch(()=>null);
        if(snap && !snap.empty) {
          const acc = snap.docs[0].data();
          if(acc.displayName) displayNameMap[nm] = acc.displayName;
        }
      }));
    }

    // 薪資資料
    salaryData = salSnap.exists ? salSnap.data() : { status: 'draft', records: [] };
    if(!salaryData.records) salaryData.records = [];
    prevSalaryData = prevSalSnap.exists ? (prevSalSnap.data().records || []) : [];
    // 草稿月份：已存在的紀錄也依到職／離職日套用保費天數（送審、發布後不動）
    if((salaryData.status || 'draft') === 'draft') salaryData.records.forEach(r => {
      const e = empList.find(x => x.name === r.empName);
      if(syncInsYear(r) || e) applyInsProration(r, e);   // 先換到當年度的級距表，再按天數
    });

    // 歷史月份鎖定職稱：過去月份且該員當月已有薪資記錄 → 職稱以記錄為準，
    // 避免員工日後升遷/降職（改主檔職稱）回頭污染舊月薪資結構
    // （例：某工讀 7/1 由工讀轉正職，主檔已是正職，但 6 月仍應以工讀計薪）
    const nowYM = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,7);
    if(currentMonth < nowYM) {
      empList.forEach(e => {
        // 例外：轉工讀生效日（partTimeFrom）落在本月或更早 → 本月就是工讀，不能鎖回舊紀錄的正職。
        // （例：店長月中才補登「11/01 轉工讀」，11 月紀錄是轉換前建的、存著正職；
        //   12 月編 11 月薪資時被這裡鎖回正職，整月照月薪算。草稿才會走到，已發布讀快照不受影響。）
        if(e.partTimeFrom && e.partTimeFrom.slice(0,7) <= currentMonth) return;
        const histRec = salaryData.records.find(r => r.empName === e.name);
        if(histRec && histRec.role) e.role = histRec.role;
      });
    }
    // 草稿：以工讀計薪但紀錄沒有時薪（正職時期建的紀錄）→ 從主檔帶入，否則本薪會算成 0
    if((salaryData.status || 'draft') === 'draft') salaryData.records.forEach(r => {
      const e = empList.find(x => x.name === r.empName);
      if(e && effSalaryRole(e, r) === ROLE_PART && !(parseFloat(r.wage) > 0) && parseFloat(e.wage) > 0) r.wage = parseFloat(e.wage);
    });

    // 讀取當月排班資料（跨所有門市）
    scheduleData = {};
    const monthWeeks = getMonthWeeks(currentMonth);
    const allStores = appConfig.stores || [currentStore];

    await Promise.all(allStores.flatMap(store =>
      monthWeeks.map(ws =>
        window.db.collection('stores').doc(store).collection('weeks').doc(ws).get()
          .then(snap => {
            if(!snap.exists) return;
            const recs = snap.data().records || [];
            // 標記每筆記錄來自哪個門市
            const tagged = recs.map(r => ({ ...r, _store: store }));
            if(!scheduleData[ws]) scheduleData[ws] = [];
            // 合併，避免重複（同一人同一天以本店優先）
            // ⚠️ 去重身分需含 supportEmp：支援記錄在接收門市的 name 是佔位名「🆘待補1」，
            //    會與本店自己的「🆘待補1」格子（被別店支援來補）同名同日誤判為重複而被丟棄，
            //    導致跨店支援成本嚴重低估。納入 supportEmp 後不同支援記錄才不會互相碰撞。
            tagged.forEach(r => {
              const exists = scheduleData[ws].find(
                e => e.name === r.name && e.day === r.day && e._store === currentStore
                     && (e.supportEmp||'') === (r.supportEmp||'')
              );
              if(!exists) scheduleData[ws].push(r);
            });
          })
          .catch(()=>{})
      )
    ));

    updateStatusBadge();
    renderMonthInfo();
    // 有人要結清（離職、轉工讀）或 12 月補休到期：先把當月國定假日補休發好，結算才不會少算
    if(currentMonth >= HOL_PAY_FROM && (salaryData.status || 'draft') === 'draft' && canEditSalary() && (currentMonth.endsWith('-12') || empList.some(e => settleCaseOf(e)))) {
      try { await alignHolidayComp(); }
      catch(e) { await uiAlert('⚠️ 當月國定假日補休還沒算進來，請重新整理後再辦結算，不然會少算。'); }
    }
    await loadLeaveData(); // ✅ 讀取特補休資料

    // ✅ 排班讀取後立即同步所有正職/店長的加班時數
    // 確保外層卡片金額與排班計算一致，不需手動開 Modal 才更新
    autoSyncAllOtHours();

    await loadSalaryAcks(); // 載入本月員工簽收狀態
    renderEmpList();
    renderBottomAction();
    renderLeaveSettleBanner(); // 特補休結清提示（需在 loadLeaveData 之後，才有批次/補休餘額）
    renderExpirySettleBanner(); // 特補休到期結算提示
    showWageLow();
  } catch(e) {
    console.error('loadSalaryData 失敗:', e);
    showToast('❌ 載入失敗：' + e.message);
    document.getElementById('empList').innerHTML = `<div class="empty-state"><div class="empty-icon">❌</div><div style="font-weight:700;">載入失敗</div><div style="font-size:12px;margin-top:4px;">${e.message}</div></div>`;
  }
  hideLoading();
}

function getPrevMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  if(m === 1) return `${y-1}-12`;
  return `${y}-${String(m-1).padStart(2,'0')}`;
}
function getMonthLabel(ym) {
  const [y, m] = ym.split('-');
  return `${y} 年 ${parseInt(m)} 月`;
}

// 週次字串必須是 getWeekDatesFromStr() 的精準反函式（每週以「週一」起算）。
// 舊寫法直接把日期套年度週次，週界會隨該年 1/1 是星期幾而變 →「月初落在週六/週日」的月份會整週漏抓。
function week1MondayOf(yr) { return SalaryCalc.week1MondayOf(yr); } // salary-calc.js
function weekStrOfDate(dt) { return SalaryCalc.weekStrOfDate(dt); } // salary-calc.js

function getMonthWeeks(ym) { return SalaryCalc.monthWeeks(ym); } // salary-calc.js

// ===== 本月說明區（國定假日 + 應休天數）=====
function renderMonthInfo() {
  const el = document.getElementById('monthInfoArea');
  if(!el) return;
  const holidays = getMonthHolidays(currentMonth);
  const minLeave = parseInt(appConfig.minLeaveDays || 8);
  const [y, m] = currentMonth.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();

  // 國定假日說明
  let holidayHtml = '';
  if(holidays.length > 0) {
    const hList = holidays.map(h => {
      const d = new Date(h.date);
      const wd = ['日','一','二','三','四','五','六'][d.getDay()];
      return `<span style="background:#fce8e6;color:#c0392b;border-radius:6px;padding:3px 8px;font-size:12px;font-weight:700;white-space:nowrap;">${m}/${h.day}(${wd}) ${h.name}</span>`;
    }).join(' ');
holidayHtml = `
      <div style="margin-bottom:10px;">
        <div style="font-size:12px;font-weight:800;color:var(--text-muted);margin-bottom:6px;">🇹🇼 本月國定假日</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">${hList}</div>
      </div>${holExceptionHtml()}`;
  }

  const isManager = currentUser?.permission === 'manager';
  const isOwner   = ['owner','admin'].includes(currentUser?.permission);
  const s = salaryData.status || 'draft';

// ===== 薪資作業流程說明 =====
  const flowHtml = `
    <div style="background:white;border-radius:var(--radius);padding:14px 16px;margin-bottom:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
      <div style="font-size:12px;font-weight:800;color:var(--text-muted);margin-bottom:10px;">📋 薪資作業流程</div>
      <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
        ${[
          { step: 1, label: '店長填寫薪資' },
          { step: 2, label: '送出審核' },
          { step: 3, label: '加盟主審核' },
          { step: 4, label: '發布薪資' }
        ].map(({step, label}) => {
          // 定義目前進度層級 (草稿=1, 送出待審=3(此時已完成送出並進入加盟主審核), 發布=4)
          let progressLevel = 1;
          if (s === 'submitted' || s === 'approved') progressLevel = 3;
          if (s === 'published') progressLevel = 4;

          const isActive = step <= progressLevel;      // 該步驟是否已完成或正在進行
          const isArrowActive = step < progressLevel;  // 箭頭是否該亮起（連接兩個已亮起的步驟）
          
          return `<div style="display:flex;align-items:center;gap:4px;">
            <div style="background:${isActive ? 'var(--primary)' : '#e2e8f0'};color:${isActive ? 'white' : '#94a3b8'};
              border-radius:50%;width:22px;height:22px;display:flex;align-items:center;justify-content:center;
              font-size:12px;font-weight:900;flex-shrink:0;">${step}</div>
            <span style="font-size:12px;font-weight:700;color:${isActive ? 'var(--primary)' : '#94a3b8'};">${label}</span>
          </div>
          ${step < 4 ? `<span style="color:${isArrowActive ? 'var(--primary)' : '#e2e8f0'};font-size:14px;margin:0 2px;">›</span>` : ''}`;
        }).join('')}
      </div>
      ${(isManager || currentUser?.permission === 'admin') && s === 'submitted' ? `
        <div style="margin-top:8px;background:#fff3e0;border-radius:8px;padding:8px 10px;font-size:12px;color:#92400e;font-weight:700;">
          ℹ️ 已送出審核。若發現錯誤，可點「↩️ 收回修改」自行修改後重新送出，<strong>不需等待加盟主退回</strong>。
        </div>` : ''}
      ${isMainApprover() && s === 'submitted' ? `
        <div style="margin-top:8px;background:#e8f5e9;border-radius:8px;padding:8px 10px;font-size:12px;color:#2e7d32;font-weight:700;">
          ℹ️ 店長已送出薪資，請審核後發布。如需修改可點「✏️ 修正」，或「↩️ 退回」讓店長重填。
        </div>` : ''}
    </div>`;

  // ===== 人工核查提醒 =====
  const warningHtml = `
    <details${(salaryData.status || 'draft') === 'draft' ? ' open' : ''} style="background:linear-gradient(135deg,#fffbeb,#fef3c7);border:1.5px solid #fcd34d;border-radius:var(--radius);padding:4px 16px;margin-bottom:10px;">
      <summary style="font-size:13px;font-weight:900;color:#92400e;padding:10px 0;cursor:pointer;">⚠️ 薪資核對提醒</summary>
      <div style="padding-bottom:10px;font-size:12px;color:#78350f;line-height:1.8;">
        本系統依排班記錄<strong>自動計算</strong>薪資，僅供參考，以下項目請<strong>務必人工確認</strong>：<br>
        <span style="display:flex;flex-direction:column;gap:2px;margin-top:4px;">
          <span>• 加班時數是否與實際相符（系統為排班推算，非打卡記錄）</span>
          <span>• 遲到扣款分鐘數需手動填入，系統不自動抓取</span>
          <span>• 特休、補休餘額是否正確</span>
          <span>• 勞健保費、勞退金額是否依最新投保級距</span>
          <span>• ${currentMonth >= HOL_PAY_FROM ? '國定假日上班的補休，送出薪資時自動發放' : '國定假日補休是否已在排班系統完成發放'}</span>
        </span>
      </div>
    </details>`;

  el.innerHTML = flowHtml + warningHtml + (holidays.length > 0 ? `
    <div style="background:white;border-radius:var(--radius);padding:14px 16px;margin-bottom:10px;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
      ${holidayHtml}
    </div>` : '');
}

function updateStatusBadge() {
  const badge = document.getElementById('statusBadge');
  const s = salaryData.status || 'draft';
  const map = { draft:'草稿', submitted:'已送出', approved:'已審核', published:'已發布' };
  badge.textContent = map[s] || '草稿';
  badge.className = `status-badge status-${s}`;
}

// ===== 渲染員工列表 =====
// ===== 員工簽收狀態（步驟5）=====
const SALARY_ACK_START = '2026-06';
let salaryAckMap = {}; // empName -> ack
async function loadSalaryAcks(){
  salaryAckMap = {};
  try{
    if((salaryData.status||'draft') !== 'published') return;
    if(currentMonth < SALARY_ACK_START) return;
    const snap = await window.db.collection('salaryAck').where('month','==',currentMonth).get();
    snap.forEach(d=>{ const a=d.data(); if(a.store===currentStore && a.empName) salaryAckMap[a.empName]=a; });
  }catch(e){ console.error('loadSalaryAcks 失敗', e); }
}
function getEmpAckState(rec){
  if((salaryData.status||'draft') !== 'published') return 'na';
  if(currentMonth < SALARY_ACK_START) return 'na';
  const ack = salaryAckMap[rec.empName || rec.name];
  if(!ack) return 'unsigned';
  return (ack.signedPayHash||'') === (rec.payHash||'') ? 'signed' : 'resign';
}
function fmtAckAt(iso){ if(!iso) return ''; const d=new Date(iso); return `${d.getMonth()+1}/${d.getDate()}`; }
function renderEmpAckBadge(emp, rec){
  const st = getEmpAckState(rec);
  const nm = rec.empName || emp.name;
  if(st === 'na') return '';
  if(st === 'signed'){
    const ack = salaryAckMap[nm];
    return `<span onclick="event.stopPropagation();viewEmpSignature('${nm.replace(/'/g,"\\'")}')" style="display:inline-block;margin-top:3px;font-size:12px;color:#2e7d32;font-weight:700;cursor:pointer;">✅ 已簽 ${fmtAckAt(ack.signedAt)}（看簽名）</span>`;
  }
  if(st === 'resign') return `<span style="display:inline-block;margin-top:3px;font-size:12px;color:#e65100;font-weight:800;">🟠 需重簽（薪資已改）</span>`;
  return `<span style="display:inline-block;margin-top:3px;font-size:12px;color:#b91c1c;font-weight:700;">⬜ 未簽收</span>`;
}
async function viewEmpSignature(empName){
  const ack = salaryAckMap[empName];
  if(!ack || !ack.uid){ showToast('查無簽名'); return; }
  showLoading('載入簽名...');
  try{
    const doc = await window.db.collection('salaryAckSig').doc(`${ack.uid}_${currentMonth}`).get();
    hideLoading();
    if(doc.exists && doc.data().signatureDataUrl){
      document.getElementById('empSigImg').src = doc.data().signatureDataUrl;
      document.getElementById('empSigTitle').textContent = `${getDisplayName(empName)} 的簽名（${fmtAckAt(ack.signedAt)} 簽收）`;
      openModal('empSigModal');
    } else showToast('找不到簽名圖');
  }catch(e){ hideLoading(); showToast('❌ 載入失敗'); }
}

function renderEmpList() {
  const el = document.getElementById('empList');
  const readonly = isReadonly();

  // 非管理者導向查看薪資頁面
  if(!canEditSalary()) {
    window.location.replace('my-salary.html');
    return;
  }

    // 店長以上：顯示所有員工（店長薪資只有加盟主以上可看，或本人可看自己）
  let emps = empList.filter(e => {
    if(e.role === ROLE_MANAGER) return canEditManagerSalary() || e.name === currentUser?.empName;
    return true;
  });
  if(emps.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="empty-icon">👥</div><div>無員工資料</div></div>`;
    return;
  }

  el.innerHTML = emps.map((emp, idx) => {
    let rec = getSalaryRecord(emp.name) || buildDefaultRecord(emp);
// 工讀：強制同步排班偵測到的國定假日出勤時數
    if(effSalaryRole(emp, rec) === ROLE_PART) {
      const autoH = calcEmpHolidayHours(emp.name);
      if(parseFloat(rec.holidayHours || 0) !== autoH) {
        rec.holidayHours = autoH;
      }
    }
    
    const total = calcTotal(rec);
    const isOpen = expandedCards.has(emp.name);
    return `<div class="emp-salary-card" id="card-${idx}" data-emp="${emp.name}">
      <div class="emp-salary-header" onclick="openEmpModal('${emp.name}')">
        <div class="emp-salary-avatar" style="background:${emp.role===ROLE_MANAGER?'linear-gradient(135deg,#9334e6,#6a1bb5)':emp.role===ROLE_FULL?'linear-gradient(135deg,#34a853,#1e7e34)':'linear-gradient(135deg,#1a73e8,#0d47a1)'};">
          ${getDisplayName(emp.name)[0]}
        </div>
        <div class="emp-salary-info">
          <div class="emp-salary-name">${getDisplayName(emp.name)} <span style="font-size:12px;background:#f1f3f4;padding:2px 6px;border-radius:4px;font-weight:600;">${emp.role||''}</span></div>
          <div class="emp-salary-role">${currentMonth.replace('-','年')}月 薪資</div>
          ${renderEmpAckBadge(emp, rec)}
          ${(l => l ? `<div style="font-size:12px;color:#b45309;font-weight:800;margin-top:2px;">⚠️ ${wageLowText(l)}</div>` : '')(wageLowOf(emp))}
        </div>
        <div class="emp-salary-total">$${total.toLocaleString()}</div>
        <div style="font-size:18px;color:var(--text-muted);">›</div>
      </div>
    </div>`;
  }).join('');
}

// ===== 低於最低工資提醒（2026-12-27 使用者：請店長與加盟主確認薪水結構要不要調整）=====
// 草稿、送審中才提醒；發布後不提醒。店長看不到店長薪資，提醒也不列。數字在 min-wage.js。
function wageLowOf(emp) {
  if(salaryData.status === 'published' || emp.role === '加盟主') return null;
  const rec = getSalaryRecord(emp.name) || buildDefaultRecord(emp);
  return MinWage.check(rec, currentMonth, effSalaryRole(emp, rec) === ROLE_PART);
}
function wageLowList() {
  return empList.filter(e => e.role !== ROLE_MANAGER || canEditManagerSalary() || e.name === currentUser?.empName)
    .map(e => ({ emp: e, low: wageLowOf(e) })).filter(x => x.low);
}
const wageLowText = l => `${l.label} $${l.now.toLocaleString()}，標準 $${l.need.toLocaleString()}`;
const _wageLowSeen = {};
function showWageLow() {
  const key = `${currentStore}|${currentMonth}`, list = _wageLowSeen[key] ? [] : wageLowList();
  if(!list.length) return;
  _wageLowSeen[key] = true;
  let m = document.getElementById('wageLowModal');
  if(!m) { m = document.createElement('div'); m.id = 'wageLowModal'; m.className = 'modal-overlay'; document.body.appendChild(m); }
  const std = MinWage.of(currentMonth);
  m.innerHTML = `<div class="modal-box"><div class="modal-handle"></div>
    <div class="modal-title">⚠️ ${list.length} 人低於最低工資</div>
    <div style="font-size:14px;line-height:1.6;margin:6px 0 12px;">${getMonthLabel(currentMonth)}標準：時薪 $${std.hour}、月薪 $${std.month.toLocaleString()}。<br>請店長與加盟主確認薪水結構是否調整，點名字可以直接改。</div>
    <div style="max-height:46vh;overflow-y:auto;">${list.map(x => `<button type="button" onclick="closeModal('wageLowModal');openEmpModal('${x.emp.name}')" style="display:flex;width:100%;justify-content:space-between;align-items:center;gap:8px;padding:12px;margin-bottom:6px;border:1px solid #fed7aa;border-radius:10px;background:#fff7ed;font-family:inherit;font-size:14px;cursor:pointer;text-align:left;color:#1f2937;"><b>${getDisplayName(x.emp.name)}</b><span style="color:#b45309;font-weight:700;">${wageLowText(x.low)}</span></button>`).join('')}</div>
    <button type="button" style="width:100%;margin-top:10px;padding:14px;border:none;border-radius:12px;background:var(--primary,#1a73e8);color:#fff;font-size:16px;font-weight:800;font-family:inherit;cursor:pointer;" onclick="closeModal('wageLowModal')">知道了</button></div>`;
  openModal('wageLowModal');
}
// 級距表讀不到／驗不過 → 不能送審發布；年度不對、級距沒對上 → 一樣擋下
function insTableReady(act) {
  if(!insuranceGradesData) { uiAlert(`❌ 投保級距表讀不到或數字不對，現在不能${act}。\n\n請重新整理再試；還是一樣請聯絡管理員。`); return false; }
  const y = String(insuranceGradesData.year), cur = currentMonth.slice(0,4);
  if(y < cur) { uiAlert(`❌ ${cur} 年的勞健保級距表還沒放進系統（現在是 ${y} 年的），先不能${act}。\n\n請聯絡管理員。`); return false; }
  // 有扣保費但沒有級距、或級距還停在別年的表 → 金額不可信
  const wrong = (salaryData.records || []).filter(r => empList.some(e => e.name === r.empName) && (r.insuranceGrade == null
    ? (+r.laborInsurance || +r.healthInsurance || +r.laborEr) : r.insuranceGrade >= 0 && InsGrades.ofRec(r) !== insuranceGradesData));
  if(wrong.length) { uiAlert(`❌ 這幾位的投保級距要重選，才能${act}：\n\n${wrong.map(r => '• ' + getDisplayName(r.empName)).join('\n')}\n\n請打開他的薪資 → 代扣項目 → 重選投保級距。`); return false; }
  return true;
}
async function confirmWageLow(act) {
  const list = wageLowList();
  return !list.length || (await uiConfirm(`⚠️ 還有 ${list.length} 人低於最低工資：\n\n${list.map(x => `• ${getDisplayName(x.emp.name)}：${wageLowText(x.low)}`).join('\n')}\n\n已經跟店長／加盟主確認過，還是要${act}嗎？`, { ok: `還是要${act}`, cancel: '先不要' }));
}

// ===== 員工薪資編輯 Modal =====
let currentEmpModal = null; // 目前開啟的員工名稱

function openEmpModal(empName, tabIdx) {
  currentEmpModal = empName;
  currentModalTab = tabIdx ?? 0;
  const emp = empList.find(e => e.name === empName);
  if(!emp) return;
  let rec = getSalaryRecord(empName) || buildDefaultRecord(emp);
  if(!getSalaryRecord(empName)) salaryData.records.push(rec);

// ✅ 正職/店長：開啟 Modal 時再次確認是否需同步（排班資料可能在 loadSalaryData 後又更新）
  if(effSalaryRole(emp, rec) !== ROLE_PART) {
    const { otH: schedOtH } = calcEmpHours(emp.name);
    if(!rec.otHoursManual && schedOtH !== parseFloat(rec.otHours||0)) {
      rec.otHours = schedOtH;
    }
  } else {
    // ✅ 工讀生：開啟 Modal 時強制同步國定假日出勤時數
    const schedHolH = calcEmpHolidayHours(emp.name);
    if(parseFloat(rec.holidayHours || 0) !== schedHolH) {
      rec.holidayHours = schedHolH;
    }
  }

  // ✅ 工讀生額外時數：固定預設 0，全程手動填寫，不從上月帶入

  const readonly = isReadonly();
  const total = calcTotal(rec);

  document.getElementById('empModalTitle').textContent = getDisplayName(empName);
  document.getElementById('empModalRole').textContent = `${emp.role||''} · ${currentMonth.replace('-','年')}月`;
  document.getElementById('empModalTotal').textContent = `$${total.toLocaleString()}`;
  document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, readonly);
  if(window.SalaryEditLog) SalaryEditLog.reset(empName); // 📝 修改紀錄（salary-edit-log.js）

  openModal('empEditModal');
}

function closeEmpModal() {
  // 關閉前同步該員工卡片的實發金額（防止未儲存就切換時顯示舊金額）
  if(currentEmpModal) {
    const rec = getSalaryRecord(currentEmpModal);
    if(rec) {
      const cards = document.querySelectorAll('.emp-salary-card');
      cards.forEach(card => {
        if(card.dataset.emp === currentEmpModal) {
          const totalEl = card.querySelector('.emp-salary-total');
          if(totalEl) totalEl.textContent = `$${calcTotal(rec).toLocaleString()}`;
        }
      });
    }
  }
  closeModal('empEditModal');
  currentEmpModal = null;
  currentModalTab = 0;
}

// 在 Modal 內更新欄位時，同步卡片總額
function updateFieldModal(empName, key, val) {
  let rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName);
  if(!rec) { rec = buildDefaultRecord(emp); salaryData.records.push(rec); }
  
  if(key === 'otherDeductionNote' || key === 'otherBonusNote') {
    rec[key] = val; // 文字欄位
  } else if(key === 'nightMode') {
    // 第一次從舊資料（手填金額）改發法：固定每月先帶原本的金額，免得重打
    if(!rec.nightMode && val === 'fixed' && !parseFloat(rec.nightRate||0)) rec.nightRate = parseFloat(rec.nightAllowance||0) || 0;
    rec.nightMode = val;
    if(val === 'none') rec.nightRate = 0;
  } else if(key === 'nightRate') {
    rec.nightRate = parseFloat(val) || 0;
    if(!rec.nightMode) rec.nightMode = 'fixed'; // 舊資料直接改金額 → 視為固定每月
  } else {
    rec[key] = parseFloat(val) || 0; // 數字欄位
    // otHours 手動修改 → 設旗標，避免開 Modal 時被自動覆蓋
    if(key === 'otHours') rec.otHoursManual = true;
  }

  // 重新渲染 Modal Body 與 Total（維持當前 Tab）
  const emp2 = empList.find(e => e.name === empName) || {name:empName, role:rec.role};
  document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp2, rec, 0, isReadonly());
  document.getElementById('empModalTotal').textContent = `$${calcTotal(rec).toLocaleString()}`;
  // 切換到目前 Tab
  switchModalTab(currentModalTab, false);
  
  // 更新外層卡片列表總計（用 data-emp 精確識別，避免 displayName 不符）
  const cards = document.querySelectorAll('.emp-salary-card');
  cards.forEach(card => {
    if(card.dataset.emp === empName) {
      const totalEl = card.querySelector('.emp-salary-total');
      if(totalEl) totalEl.textContent = `$${calcTotal(rec).toLocaleString()}`;
    }
  });

  triggerAutoSave();
}

function getSalaryRecord(empName) {
  return salaryData.records.find(r => r.empName === empName);
}

// 夜班津貼發法跟著上個月往下帶（金額本月依班表重算）；沒設定過的人不帶任何欄位＝照原本
function nightCarry(prev) {
  if(!prev || !prev.nightMode) return {};
  return { nightMode: prev.nightMode, nightRate: prev.nightRate || 0 };
}

// 級距表換年度（1 月沿用 12 月的紀錄、或新表比薪資晚放）→ 列號與整月保費換成當年度的
function syncInsYear(rec) {
  if(!InsGrades.convert(rec, insuranceGradesData)) return false;
  syncInsExtra(rec);
  return true;
}
function buildDefaultRecord(emp) {
  const out = buildDefaultRecordRaw(emp);
  const prevRec = prevSalaryData.find(r => r.empName === emp.name);
  if(prevRec && prevRec.insuranceGrade != null) { if(prevRec.insYear) out.insYear = prevRec.insYear; }
  else InsGrades.stamp(out, insuranceGradesData);
  syncInsYear(out);
  applyInsProration(out, emp);   // 本月到職／離職 → 勞保、勞退按天數、健保照規則
  return out;
}
function buildDefaultRecordRaw(emp) {
  const _prev0 = prevSalaryData.find(r => r.empName === emp.name) || {};
  // 上個月按天數算過（月中到職）→ 沿用整月金額，不把打折後的數字帶過來；手動修正的值不沿用
  const prev = _prev0.insFull ? { ..._prev0, ..._prev0.insFull } : _prev0;
  const { totalH, otH } = calcEmpHours(emp.name);
  const base = {
    empName: emp.name,
    role: emp.role || ROLE_PART, // ✅ Bug1修正：永遠用員工主檔最新職稱
    payAsPartTime: !!emp.payAsPartTime, // 計薪模式旗標
  };

  if(effSalaryRole(emp) === ROLE_PART) {
    // 工讀生預設
    return {
      ...base,
      wage: prev.wage !== undefined ? prev.wage : (emp.wage || 0),
      roleBonus: prev.roleBonus !== undefined ? prev.roleBonus : 0,
      ...nightCarry(prev),
      hours: totalH,
      holidayHours: prev.holidayHours !== undefined ? prev.holidayHours : 0,
      extraHours: 0, // 額外時數每月手動填寫，不從上月帶入
      laborInsurance: prev.laborInsurance !== undefined ? prev.laborInsurance : (emp.laborInsurance || 0),
      healthInsurance: prev.healthInsurance !== undefined ? prev.healthInsurance : (emp.healthInsurance || 0),
      hasDependent: prev.hasDependent !== undefined ? prev.hasDependent : (emp.hasDependent || false),
      dependentCount: prev.dependentCount !== undefined ? prev.dependentCount : 0,
      dependentInsurance: prev.dependentInsurance !== undefined ? prev.dependentInsurance : 0,
      laborPension: prev.laborPension !== undefined ? prev.laborPension : (emp.laborPension || 0),
      insuranceGrade: prev.insuranceGrade ?? null,   // 0＝第一列，不可用 ||
      laborEr: prev.laborEr || 0, healthEr: prev.healthEr || 0, pensionEr: prev.pensionEr || 0,
      personalSickLeave: 0,
      otherDeduction: 0, otherDeductionNote: '', otherBonusNote: '',
      ...(emp.ptMonthly ? { ptm: ptmFromEmp(emp, prev.ptm), insExtraDeduct: prev.insExtraDeduct || 0 } : {})
    };
  } else {
    // 正職/店長預設
    return {
      ...base,
      baseSalary: prev.baseSalary || emp.baseSalary || 0,
      fullAttendBase: prev.fullAttendBase !== undefined ? prev.fullAttendBase : (prev.fullAttendBonus || 0),
      fullAttendBonus: prev.fullAttendBonus !== undefined ? prev.fullAttendBonus : 0,
      otherBase: prev.otherBase || 0,
      roleBonus: prev.roleBonus || 0,
      mgmtOps: prev.mgmtOps || 0, mgmtQuality: prev.mgmtQuality || 0, mgmtKPI: prev.mgmtKPI || 0, mgmtAccount: prev.mgmtAccount || 0, mgmtLeader: prev.mgmtLeader || 0,
      laborAllowance: prev.laborAllowance || 0, performance: prev.performance || 0, nightAllowance: prev.nightAllowance || 0, otherBonus: prev.otherBonus || 0,
      ...nightCarry(prev),
      lateMinutes: 0, otHours: otH, restDayOtHours: 0, restDayOtPay: 0, personalSickLeave: 0,
      laborInsurance: prev.laborInsurance !== undefined ? prev.laborInsurance : (emp.laborInsurance || 0),
      healthInsurance: prev.healthInsurance !== undefined ? prev.healthInsurance : (emp.healthInsurance || 0),
      hasDependent: prev.hasDependent !== undefined ? prev.hasDependent : (emp.hasDependent || false),
      dependentCount: prev.dependentCount !== undefined ? prev.dependentCount : 0,
      dependentInsurance: prev.dependentInsurance !== undefined ? prev.dependentInsurance : 0,
      laborPension: prev.laborPension !== undefined ? prev.laborPension : (emp.laborPension || 0),
      insuranceGrade: prev.insuranceGrade ?? null,   // 0＝第一列，不可用 ||
      laborEr: prev.laborEr || 0, healthEr: prev.healthEr || 0, pensionEr: prev.pensionEr || 0,
      otherDeduction: 0, otherDeductionNote: '', otherBonusNote: ''
    };
  }
}

// 夜班津貼欄位：選發法＋金額；每晚／每小時寫出本月班表算到幾晚
function renderNightField(emp, rec, ro) {
  const mode = rec.nightMode || (parseFloat(rec.nightAllowance||0) > 0 ? 'fixed' : 'none');
  const rate = rec.nightMode ? parseFloat(rec.nightRate||0) : parseFloat(rec.nightAllowance||0);
  const amt = parseFloat(rec.nightAllowance||0);
  const info = salaryData.status === 'published'
    ? { days: rec.nightDays || 0, hours: rec.nightHours || 0, list: [] }
    : calcNightShifts(emp.name);
  const unit = { fixed: '每月', perNight: '每晚', perHour: '每小時' }[mode];
  const cnt = mode === 'perHour' ? `${info.hours} 小時` : `${info.days} 晚`;
  let detail = '';
  if(mode === 'perNight' || mode === 'perHour') detail = `本月班表夜班 ${cnt} × $${rate} = <b>$${amt.toLocaleString()}</b>`;
  else if(info.days > 0) detail = `本月班表夜班 ${info.days} 晚`;
  const dates = (info.list || []).map(x => `${x.date}${x.store && x.store !== currentStore ? `（${x.store}）` : ''}`).join('、');
  const hint = detail ? `<div style="font-size:12px;color:var(--text-muted);margin:2px 0 6px;">${detail}${dates ? `<details style="font-size:12px;"><summary style="cursor:pointer;">看日期</summary>${dates}</details>` : ''}</div>` : '';
  if(ro) return `<div class="salary-row"><span class="salary-row-label">夜班津貼${mode !== 'none' && rec.nightMode ? `（${SalaryCalc.NIGHT_MODES[mode]}）` : ''}</span><span class="salary-row-val">${amt > 0 ? `$${amt.toLocaleString()}` : '-'}</span></div>${hint}`;
  const opts = Object.entries(SalaryCalc.NIGHT_MODES).map(([k, t]) => `<option value="${k}"${k === mode ? ' selected' : ''}>${t}</option>`).join('');
  return `<div class="salary-row">
      <span class="salary-row-label">夜班津貼</span>
      <span style="display:flex;gap:6px;align-items:center;">
        <select class="salary-input" style="width:auto;" onchange="updateFieldModal('${emp.name}','nightMode',this.value)">${opts}</select>
        ${mode !== 'none' ? `<input class="salary-input" style="width:90px;" type="number" min="0" value="${rate || ''}" placeholder="${unit}金額" aria-label="${unit}金額" onchange="updateFieldModal('${emp.name}','nightRate',this.value)">` : ''}
      </span>
    </div>${hint}`;
}

function renderSalaryForm(emp, rec, idx, readonly) {
  // ✅ Bug1修正：職稱以員工主檔（emp.role）為準，rec.role 僅為 fallback
  // 避免員工升遷後薪資結構仍顯示舊職稱
  const currentRole = emp.role || rec.role || ROLE_PART;
  if(rec.role !== currentRole) rec.role = currentRole; // 同步修正記錄內的職稱（存實際職務）
  rec.payAsPartTime = !!emp.payAsPartTime; // 存計薪模式旗標，供查看薪水/分析讀取
  // 部分工時月薪：草稿月份跟著主檔設定（月薪、約定天數）；已發布月份不動
  if(!readonly && salaryData.status !== 'published') {
    const fresh = ptmFromEmp(emp, rec.ptm);
    if(fresh) rec.ptm = { ...fresh, waiveDays: rec.ptm?.waiveDays || 0 };
    else if(rec.ptm) { delete rec.ptm; rec.insExtraDeduct = 0; }
  }
  const isPart = effSalaryRole(emp, rec) === ROLE_PART; // 計薪模式：payAsPartTime 亦視為工讀
  const isMgr = currentRole === ROLE_MANAGER && !isPart; // 以工讀計薪者不套用店長薪資欄位
  const ro = readonly;
  const { totalH } = calcEmpHours(emp.name);

  // 輸入框元件
  const inp = (key, val, label, ph="0", cls="salary-input") => {
    if(ro) return `<div class="salary-row"><span class="salary-row-label">${label}</span><span class="salary-row-val">${parseFloat(val||0)>0?`$${parseFloat(val||0).toLocaleString()}`:'-'}</span></div>`;
    return `<div class="salary-row">
      <span class="salary-row-label">${label}</span>
      <input class="${cls}" type="number" value="${parseFloat(val||0)||''}" placeholder="${ph}" onchange="updateFieldModal('${emp.name}','${key}',this.value)">
    </div>`;
  };

  const gross = calcGross(rec);
  const deduct = calcDeduct(rec);
  const rph = isPart ? 0 : hourlyRate(rec);

  // === 第一欄：薪資考勤項目 ===
  let col1 = `<div class="col-card"><div class="col-header c1"><span>2. 薪資考勤項目</span><span style="font-size:12px;">(加減項)</span></div>`;
  if(isPart && rec.ptm) {
    const b = ptmBreak(rec), p = b.parts;
    const money = v => `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString()}`;
    col1 += `<div class="salary-row"><span class="salary-row-label">部分工時月薪 <span style="font-size:11px;color:var(--text-muted);">日薪 $${b.dayRate.toLocaleString()}・時薪 $${b.hourRate.toLocaleString()}</span></span>
             <span class="salary-row-val">$${(rec.ptm.monthly||0).toLocaleString()}</span></div>`;
    col1 += `<div style="font-size:12px;color:var(--text-muted);padding:2px 0 6px;">本月算出勤 ${b.creditDays} 天（上班 ${p.workDays} 天 ${p.workH}h${p.leaveDays ? `＋特補休 ${p.leaveDays} 天` : ''}）／約定 ${b.agreed} 天</div>`;
    b.items.filter(x => ['extra','short','ot1','ot2','holiday','manual'].includes(x.key)).forEach(x => {
      col1 += `<div class="salary-row"><span class="salary-row-label">${x.label}</span><span class="salary-row-val" style="color:${x.amt<0?'var(--danger,#d93025)':'var(--accent)'};">${money(x.amt)}</span></div>`;
    });
    if(b.shortDays > 0) {
      col1 += ro
        ? (b.waivedDays > 0 ? `<div class="salary-row"><span class="salary-row-label">店家沒排、不扣</span><span class="salary-row-val">${b.waivedDays} 天</span></div>` : '')
        : `<div style="background:#fff7ed;border-radius:8px;padding:8px;margin:4px 0;font-size:12px;">
             少 ${b.shortDays} 天。她請假或自己劃假就照扣；<b>如果是店家沒排給她</b>，在這裡填不扣的天數：
             <input class="salary-input" type="number" min="0" step="0.5" value="${rec.ptm.waiveDays||''}" placeholder="0" style="width:70px;" onchange="onPtmWaiveChange('${emp.name}',this.value)"> 天
           </div>`;
    }
    col1 += `<div class="salary-row">
      <span class="salary-row-label">手動調整時數 <span style="font-size:11px;color:var(--text-muted);">× $${b.hourRate}/h，可填負數</span></span>
      ${ro ? `<span class="salary-row-val">${rec.extraHours||0}h</span>`
           : `<input class="salary-input" type="number" value="${rec.extraHours||''}" placeholder="0" style="width:80px;" onchange="updateFieldModal('${emp.name}','extraHours',this.value)">`}</div>`;
    col1 += inp('roleBonus', rec.roleBonus, '職務津貼');
    if(canApprove() && !ro) col1 += `<div style="text-align:right;margin:4px 0 8px;"><button class="btn-sm" onclick="openPtmSetting('${emp.name}')">部分工時月薪設定</button></div>`;
  } else if(isPart) {
    if(canApprove() && !ro) col1 += `<div style="text-align:right;margin:0 0 6px;"><button class="btn-sm" onclick="openPtmSetting('${emp.name}')">改成部分工時月薪</button></div>`;
    col1 += inp('wage', rec.wage, '時薪（元/hr）');
    col1 += `<div class="salary-row"><span class="salary-row-label">本薪小計 <span style="font-size:11px;color:var(--text-muted);">${totalH}h × $${rec.wage||0}</span></span>
             <span class="salary-row-val">$${Math.round(totalH*(rec.wage||0)).toLocaleString()}</span></div>`;
    col1 += inp('roleBonus', rec.roleBonus, '職務津貼');
    col1 += `<div class="salary-row">
      <span class="salary-row-label">額外時數 <span style="font-size:11px;color:var(--text-muted);">× $${rec.wage||0}/h</span></span>
      ${ro
        ? `<span class="salary-row-val">${rec.extraHours||0}h = $${Math.round((rec.extraHours||0)*(rec.wage||0)).toLocaleString()}</span>`
        : `<div style="display:flex;align-items:center;gap:6px;">
            <input class="salary-input" type="number" value="${rec.extraHours||''}" placeholder="0" style="width:80px;" onchange="updateFieldModal('${emp.name}','extraHours',this.value)">
            <span style="font-size:12px;color:var(--text-muted);">h</span>
            ${parseFloat(rec.extraHours||0)>0?`<span style="font-size:12px;color:var(--accent);">= $${Math.round((rec.extraHours||0)*(rec.wage||0)).toLocaleString()}</span>`:''}
           </div>`
      }</div>`;
    if(parseFloat(rec.annualLeaveEncash||0)>0)
      col1 += `<div class="salary-row"><span class="salary-row-label">特休折現</span><span class="salary-row-val">$${parseFloat(rec.annualLeaveEncash).toLocaleString()}</span></div>`;
    if(parseFloat(rec.compLeaveEncash||0)>0)
      col1 += `<div class="salary-row"><span class="salary-row-label">補休折現</span><span class="salary-row-val">$${parseFloat(rec.compLeaveEncash).toLocaleString()}</span></div>`;
  } else {
    col1 += inp('baseSalary', rec.baseSalary, '底薪');
    col1 += inp('fullAttendBonus', rec.fullAttendBonus, '全勤獎金');
    if(isMgr) {
      const mgmtTotal = ['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s,k)=>s+parseFloat(rec[k]||0),0);
      col1 += `<div class="salary-row"><span class="salary-row-label">管理責任獎金 <button class="btn-sm primary" onclick="openMgmtModal('${emp.name}')" ${ro?'disabled':''}>設定</button></span>
               <span class="salary-row-val">$${mgmtTotal.toLocaleString()}</span></div>`;
    } else {
      col1 += inp('roleBonus', rec.roleBonus, '職務津貼');
    }
  }
  
  col1 += inp('laborAllowance', rec.laborAllowance, '勞務津貼');
  col1 += inp('performance', rec.performance, '績效津貼');
  col1 += renderNightField(emp, rec, ro);
  col1 += inp('otherBonus', rec.otherBonus, '其他獎金/津貼');
  // 備註欄（比照「其他扣款」既有做法）：其他獎金常常是結清差額、特殊加班補差之類的一次性項目，
  // 只印金額的話事後查不出依據，勞檢或員工詢問時說不清楚。
  if(!ro) {
    col1 += `<div style="margin-top:4px;"><input class="salary-input input-text" type="text" value="${rec.otherBonusNote||''}" placeholder="請輸入獎金備註內容..." onchange="updateFieldModal('${emp.name}','otherBonusNote',this.value)"></div>`;
  } else if(rec.otherBonusNote) {
    col1 += `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">備註：${rec.otherBonusNote}</div>`;
  }
  
  col1 += `<div class="salary-row"><span class="salary-row-label">特別假津貼 <span style="font-size:11px;color:var(--text-muted);">請先至特補休系統結算才會匯入</span></span>
           <span class="salary-row-val">$${(rec.annualLeaveEncash||0).toLocaleString()}</span></div>`;
  col1 += `<div class="salary-row"><span class="salary-row-label">補休結算金額 <span style="font-size:11px;color:var(--warn);font-weight:700;">請先至特補休系統結算才會匯入</span></span>
           <span class="salary-row-val">$${(rec.compLeaveEncash||0).toLocaleString()}</span></div>`;
  
  // 平日加班：支援自訂時薪（用 customOtEnabled 旗標，允許設為 0）
  const hasCustomOt = !isPart && rec.customOtEnabled === true;
  const otBaseRate = hasCustomOt ? parseFloat(rec.customOtRate||0) : (isPart ? 0 : Math.ceil(rph));
  const otMultiplier = hasCustomOt ? (rec.customOtX134 !== false ? 1.34 : 1) : 1.34;
  const wdOtAmt = isPart ? 0 : Math.ceil(otBaseRate * otMultiplier * (rec.otHours||0));
  const otDetail = !isPart && (rec.otHours||0) > 0
    ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">$${otBaseRate}${otMultiplier>1?' ×1.34':''} × ${rec.otHours}h = $${wdOtAmt.toLocaleString()}</div>`
    : '';
  const customOtBtn = !isPart && !ro
    ? `<button class="btn-sm primary" onclick="openCustomOtModal('${emp.name}')" style="margin-left:4px;">${hasCustomOt?'✏️自訂':'自訂'}</button>`
    : (hasCustomOt ? '<span style="font-size:11px;color:var(--primary);margin-left:4px;">自訂</span>' : '<span style="font-size:11px;color:var(--text-muted);">系統結算</span>');
  if(!isPart) {
    col1 += `<div class="salary-row"><span class="salary-row-label">平日加班 ${customOtBtn}</span>
             <span class="salary-row-val" style="color:var(--accent);">+$${wdOtAmt.toLocaleString()}</span></div>${otDetail}`;
  }
  col1 += inp('restDayOtPay', rec.restDayOtPay, '休息日加班金額');
  if(!isPart) {
    const _hourlySupH = calcHourlySupportHours(emp.name);
    const _hourlyRate2 = parseFloat(rec.hourlySupportRate||0);
    const _hourlyAmt = Math.round(_hourlySupH * _hourlyRate2);
    if(_hourlySupH > 0 || _hourlyRate2 > 0) {
      const _rateBtn = !ro ? `<button class="btn-sm primary" onclick="openHourlySupportModal('${emp.name}')" style="margin-left:4px;">${_hourlyRate2>0?'✏️設定':'設定時薪'}</button>` : '';
      col1 += `<div class="salary-row">
        <span class="salary-row-label">時薪支援 <span style="font-size:11px;color:var(--text-muted);">${_hourlySupH}h × $${_hourlyRate2||'?'}</span>${_rateBtn}</span>
        <span class="salary-row-val" style="color:var(--accent);">+$${_hourlyAmt.toLocaleString()}</span>
      </div>`;
      if(_hourlySupH > 0 && _hourlyRate2 > 0)
        col1 += `<div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">$${_hourlyRate2} × ${_hourlySupH}h = $${_hourlyAmt.toLocaleString()}</div>`;
    }
  }
  
  // 工讀國定假日：正常工資已含1倍，額外加給1倍（不是×2）
  const holOtAmt = isPart
    ? Math.round((rec.wage||0)*(rec.holidayHours||0)*1)
    : parseFloat(rec.holidayOtPay||0);
  const holDetail = isPart && (rec.holidayHours||0) > 0
    ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">$${rec.wage||0} × ${rec.holidayHours}h × 1（額外加給） = $${holOtAmt.toLocaleString()}</div>${holHoursNote(emp.name)}`
    : '';
  const holLabel = isPart
    ? '國定假日加給 <span style="font-size:11px;color:var(--text-muted);">額外+1倍</span>'
    : '國定假日加班 <span style="font-size:11px;color:var(--text-muted);">系統結算</span>';
  col1 += `<div class="salary-row"><span class="salary-row-label">${holLabel}</span>
           <span class="salary-row-val" style="color:var(--accent);">+$${holOtAmt.toLocaleString()}</span></div>${holDetail}`;
  
  // 事病假與遲到扣款
  if(ro) {
    col1 += `<div class="salary-row"><span class="salary-row-label">事病假扣款</span><span class="salary-row-val" style="color:var(--danger);">-$${Math.abs(rec.personalSickLeave||0).toLocaleString()}</span></div>`;
  } else {
    col1 += `<div class="salary-row"><span class="salary-row-label">事病假扣款</span>
             <input class="salary-input" style="color:var(--danger);" type="number" value="${Math.abs(rec.personalSickLeave||0)||''}" placeholder="0" onchange="updateFieldModal('${emp.name}','personalSickLeave',this.value)"></div>`;
  }
  
  const lateDeduct = isPart ? 0 : Math.round(rph/60 * parseFloat(rec.lateMinutes||0));
  col1 += `<div class="salary-row"><span class="salary-row-label">遲到扣款 <span style="font-size:11px;color:var(--text-muted);">系統結算</span></span>
           <span class="salary-row-val" style="color:var(--danger);">-$${lateDeduct.toLocaleString()}</span></div>`;
           
  col1 += `<div class="salary-total-row"><span class="salary-total-label">小計 (應發薪資)</span><span class="salary-total-val" style="color:#1e3a8a;">$${gross.toLocaleString()}</span></div></div>`;

  // === 第二欄：代扣項目 ===
  let col2 = `<div class="col-card"><div class="col-header c2"><span>3. 代扣項目</span><span style="font-size:12px;">(減項)</span></div>`;
  col2 += renderInsuranceSection(emp.name, rec, idx);
  col2 += inp('otherDeduction', rec.otherDeduction, '其他扣款');

  if(!ro) {
    col2 += `<div style="margin-top:4px;"><input class="salary-input input-text" type="text" value="${rec.otherDeductionNote||''}" placeholder="請輸入扣款備註內容..." onchange="updateFieldModal('${emp.name}','otherDeductionNote',this.value)"></div>`;
  } else if(rec.otherDeductionNote) {
    col2 += `<div style="font-size:12px;color:var(--text-muted);margin-top:4px;">備註：${rec.otherDeductionNote}</div>`;
  }

  col2 += `<div class="salary-total-row"><span class="salary-total-label">小計 (代扣合計)</span><span class="salary-total-val" style="color:var(--danger);">-$${deduct.toLocaleString()}</span></div></div>`;

  // === 第 2.5 欄 + 第三欄：考勤紀錄 ===
  const leaveInfo = leaveDataMap[emp.name] || {};
  const _pa3 = payslipAnnual(emp.name);
  const annualDays = _pa3 ? _pa3.annual : '--';
  const usedAnnual = _pa3 ? _pa3.used : '--';
  const remainAnnual = _pa3 ? _pa3.remain : '--';
  // 優先用 compLogMap（從 leaveLog 即時計算）作為補休餘額來源，避免 leaves/{year} 文件過時造成顯示錯誤
  const _compBatchesForRemain = compLogMap[emp.name] || [];
  const remainComp = _compBatchesForRemain.length > 0
    ? _compBatchesForRemain.reduce((s, b) => s + Math.max(0, b.days - b.used), 0)
    : (typeof leaveInfo.earnedComp==='number' && typeof leaveInfo.usedComp==='number')
      ? leaveInfo.earnedComp - leaveInfo.usedComp : '--';

  let col3 = `<div class="col-card"><div class="col-header c3"><span>1. 考勤紀錄與餘額</span><span style="font-size:12px;">(紀錄)</span></div>`;
  
  if(!isPart) {
    const actOff = calcMonthOffDays(emp.name, currentMonth);
    const wHols = detectHolidayWork(emp.name, currentMonth);
    const shortRest = Math.max(0, getMonthWeekendDays(currentMonth).total - actOff);
    const compChecked = rec.unworkedCompGranted || false;

    // 應休未休三選一 UI
    let unworkedAction = rec.unworkedAction || null; // 'granted'/'partial'/'none'

    // 店長應休未休一律自動標記為不發放補休
    if(isMgr && shortRest > 0 && !unworkedAction) {
      rec.unworkedAction = 'none';
      rec.unworkedCompDays = 0;
      rec.unworkedCompGranted = false;
      unworkedAction = 'none';
      triggerAutoSave();
    }

    const unworkedDays = rec.unworkedCompDays || 0;
    const _payD = rec.unworkedPayDays || 0, _payRest = Math.max(0, shortRest - _payD - unworkedDays);
    const payLabel = `💰 休息日加班費 ${_payD} 天 +$${(rec.unworkedPayAmt||0).toLocaleString()}`
      + (unworkedDays > 0 ? `<br>🗓️ 補休 ${unworkedDays} 天` : '')
      + (_payRest > 0 ? `<br>⛔ 不發放 ${_payRest} 天` : '')
      + `<details style="font-size:12px;color:#475569;font-weight:600;margin-top:4px;"><summary style="cursor:pointer;color:#1e40af;">看公式（已加進下方休息日加班金額）</summary><div style="line-height:1.7;margin-top:4px;">${_payD > 0 ? unworkedPayFormulaLines(rec,_payD).join('<br>') : ''}</div></details>`;
    const empNameEsc6 = emp.name.replace(/'/g,"\\'");

    let unworkedHtml = '';
    if(ro) {
      // 唯讀模式：只顯示選擇結果
      const actionLabel = unworkedAction === 'granted' ? `✅ 已發放補休 ${unworkedDays} 天`
        : unworkedAction === 'partial' ? `✅ 部分發放補休 ${unworkedDays} 天`
        : unworkedAction === 'pay' ? payLabel
        : unworkedAction === 'none' ? '⛔ 不發放（已確認）'
        : '（尚未處理）';
      const actionColor = unworkedAction ? '#065f46' : '#94a3b8';
      unworkedHtml = `<div style="text-align:center;font-size:12px;color:${actionColor};font-weight:700;margin-top:8px;">${actionLabel}</div>`;
    } else if(unworkedAction) {
      // 已選擇：顯示結果 + 取消按鈕
      const actionLabel = unworkedAction === 'granted' ? `✅ 已發放補休 ${unworkedDays} 天`
        : unworkedAction === 'partial' ? `✅ 部分發放補休 ${unworkedDays} 天`
        : unworkedAction === 'pay' ? payLabel
        : '⛔ 不發放（已確認）';
      unworkedHtml = `
        <div style="background:#f0fdf4;border:1.5px solid #86efac;border-radius:8px;padding:8px 10px;margin-top:8px;display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:12px;font-weight:800;color:#065f46;">${actionLabel}</span>
          <button class="btn-sm danger" onclick="cancelUnworkedAction('${empNameEsc6}')" style="white-space:nowrap;">↩️ 取消重選</button>
        </div>`;
    } else if(shortRest <= 0) {
      unworkedHtml = `<div style="text-align:center;font-size:12px;color:var(--accent);font-weight:700;margin-top:8px;">✅ 本月無需補休</div>`;
    } else {
      // 未選擇：顯示三個選項按鈕
      unworkedHtml = `
        <div style="margin-top:8px;">
          <div style="font-size:12px;color:#92400e;font-weight:700;margin-bottom:6px;">請選擇處理方式（未休 ${shortRest} 天）：</div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            <button onclick="doUnworkedAction('${empNameEsc6}','granted',${shortRest})"
              style="width:100%;padding:8px;background:#dcfce7;color:#065f46;border:1.5px solid #86efac;border-radius:8px;font-size:12px;font-weight:800;cursor:pointer;">
              🗓️ 發放補休（全部 ${shortRest} 天）
            </button>
            <button onclick="doUnworkedAction('${empNameEsc6}','partial',${shortRest})"
              style="width:100%;padding:8px;background:#fef9c3;color:#92400e;border:1.5px solid #fcd34d;border-radius:8px;font-size:12px;font-weight:800;cursor:pointer;">
              📋 部分發放（填入天數）
            </button>
            <button onclick="doUnworkedAction('${empNameEsc6}','pay',${shortRest})"
              style="width:100%;padding:8px;background:#dbeafe;color:#1e40af;border:1.5px solid #93c5fd;border-radius:8px;font-size:12px;font-weight:800;cursor:pointer;">
              💰 發休息日加班費（每天 +$${unworkedPayAmount(rec,1).toLocaleString()}，可跟補休混用）
            </button>
            <button onclick="doUnworkedAction('${empNameEsc6}','none',${shortRest})"
              style="width:100%;padding:8px;background:#fee2e2;color:#991b1b;border:1.5px solid #fca5a5;border-radius:8px;font-size:12px;font-weight:800;cursor:pointer;">
              ⛔ 不發放
            </button>
          </div>
        </div>`;
    }

    col3 += `<div style="background:#fffbeb;border:1px dashed #fcd34d;padding:10px;border-radius:8px;margin-bottom:12px;">
      <div style="font-size:12px;font-weight:800;color:#b45309;margin-bottom:6px;">⚡ 應休未休補休發放</div>
      ${restDetailRows(emp.name, actOff)}
      <div class="salary-row"><span class="salary-row-label">未休天數（應補休）</span><span class="salary-row-val" style="color:${shortRest>0?'#d93025':'#1e293b'};">${shortRest} 天</span></div>
      <div class="salary-row" style="font-size:12px;color:var(--text-muted);"><span id="holidayCompNote-${emp.name.replace(/[^a-zA-Z0-9]/g,'_')}">※ 國定假日補休確認中...</span></div>
      ${unworkedHtml}
    </div>`;

    // 非同步查詢國定假日補休發放狀態（填入 holidayCompNote）
    {
      const _empN = emp.name;
      const _ym = currentMonth;
      const _worked = detectHolidayWork(_empN, _ym);
      const _noteId = `holidayCompNote-${_empN.replace(/[^a-zA-Z0-9]/g,'_')}`;
      if(_worked.length > 0) {
        window.db.collection('employees').doc(_empN).collection('leaveLog').doc(_ym).get()
          .then(snap => {
            const recs2 = snap.exists ? (snap.data().records||[]) : [];
            // 看淨額（發放 − 撤銷）：撤銷後 comp_earn 還在，只看有沒有 earn 會誤報「已發放」（2026-10-15）
            const _net = d => lvHolidayCompNet(recs2, d); // 規則在 leave-rules.js
            const allGranted = _worked.every(h => _net(h.date) > 0);
            const noneGranted = !_worked.some(h => _net(h.date) > 0);
            const holidayNames = _worked.map(h => `${parseInt(h.date.slice(5,7))}/${parseInt(h.date.slice(8,10))} ${h.name}${h.by ? `，特例：${h.by}` : ''}`).join('、');
            const el2 = document.getElementById(_noteId);
            if(!el2) return;
            if(allGranted) {
              el2.innerHTML = `<span style="color:#16a34a;font-weight:700;">✅ 國定假日補休已自動完成發放（${holidayNames}）</span>`;
            } else if(noneGranted) {
              el2.innerHTML = _ym >= HOL_PAY_FROM && salaryData.status !== 'published' ? `國定假日上班（${holidayNames}）：送出薪資時發 ${_worked.length} 天補休` : `<span style="color:#d97706;font-weight:700;">⚠️ 國定假日（${holidayNames}）補休尚未發放，請至排班系統完成</span>`;
            } else {
              el2.innerHTML = `<span style="color:#d97706;font-weight:700;">⚠️ 國定假日（${holidayNames}）部分補休未發放，請至排班系統完成</span>`;
            }
          }).catch(() => {
            const el2 = document.getElementById(_noteId);
            if(el2) el2.textContent = '※ 國定假日補休已由排班系統處理';
          });
      } else {
        const el2 = document.getElementById(_noteId);
        if(el2) el2.textContent = '※ 本月國定假日無需補休';
      }
    }
  }

  col3 += `<div class="salary-row"><span class="salary-row-label">年度剩餘補休天數</span><span class="salary-row-val" style="color:var(--accent);">${remainComp} 天</span></div>`;
  col3 += `<div class="salary-row"><span class="salary-row-label">年度特休 (發放/已用/剩餘)</span><span class="salary-row-val">${annualDays} / ${usedAnnual} / ${remainAnnual}</span></div>`;
  
  // ✅ Bug6：補休餘額改為按發放批次分列，明確標注來源
  const compBatches = compLogMap[emp.name] || [];
  const hasLegacyComp = typeof remainComp === 'number' && remainComp > 0 && compBatches.length === 0;
  // ✅ Bug6：解析 source 欄位，支援 schedule:YYYY-MM-DD 格式
  function parseSourceLabel(source) {
    if(!source) return '來源不明（舊記錄）';
    if(source === 'unworked') return '例休未休';
    if(source === 'holiday')  return '國定假日';
    if(source === 'manual')   return '手動發放';
    if(source.startsWith('schedule:')) {
      const d = source.replace('schedule:','').split('-');
      return d.length===3 ? `${parseInt(d[1])}/${parseInt(d[2])} 排班使用` : '排班使用';
    }
    return '來源不明（舊記錄）';
  }
  let compBatchHtml = '';
  if(compBatches.length > 0) {
    const activeBatches = compBatches.filter(b => b.days - b.used > 0);
    if(activeBatches.length > 0) {
      compBatchHtml = activeBatches.map(b => {
        const rem = Math.max(0, b.days - b.used);
        const srcLabel = parseSourceLabel(b.source);
        const dateLabel = b.date ? b.date.slice(0,7) + ' ' : '';
        return `<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 8px;background:#f0fdf4;border-radius:6px;margin-top:3px;font-size:12px;">
          <span style="color:#065f46;font-weight:700;">${dateLabel}${srcLabel}</span>
          <span style="font-weight:800;color:var(--accent);">剩 ${rem} 天</span>
        </div>`;
      }).join('');
    } else {
      compBatchHtml = `<div style="font-size:12px;color:var(--text-muted);padding:4px 0;">（本年度補休已全數使用）</div>`;
    }
  } else if(hasLegacyComp) {
    compBatchHtml = `<div style="font-size:12px;color:#d97706;padding:4px 0;">⚠️ 舊記錄，來源不明：${remainComp} 天</div>`;
  }
  col3 += `<div style="padding:6px 0 0;">
    <div style="font-size:12px;font-weight:800;color:var(--text-muted);margin-bottom:4px;">補休餘額明細（依發放日 FIFO）</div>
    ${compBatchHtml || '<div style="font-size:12px;color:var(--text-muted);">（無補休記錄）</div>'}
    <div style="display:flex;justify-content:space-between;margin-top:6px;padding-top:6px;border-top:1px solid var(--border);">
      <span style="font-size:12px;font-weight:800;">補休合計剩餘</span>
      <span style="font-size:14px;font-weight:900;color:var(--accent);">${remainComp} 天</span>
    </div>
  </div>`;
  
  const carried = (batchDataMap[emp.name]||[]).filter(b=>b.carried&&!b.settled).reduce((a,b)=>a+Math.max(0,(b.days||0)-(b.used||0)),0);
  col3 += `<div class="salary-row"><span class="salary-row-label">前年度遞延特休剩餘</span><span class="salary-row-val">${carried} 天</span></div>`;
  
  col3 += `<div style="border-top:1px solid #e2e8f0;margin:8px 0;"></div>`;
  if(!isPart) {
    // 正職與店長：顯示加班時數（排班自動同步，可手動覆寫）
    const { otH: schedOtH } = calcEmpHours(emp.name);
    const savedOtH = parseFloat(rec.otHours||0);
    const otMismatch = !ro && schedOtH !== savedOtH;
    const mgrTag = isMgr ? `<span style="font-size:11px;color:#94a3b8;margin-left:4px;">（有加班再填）</span>` : '';
    col3 += `<div class="salary-row" style="${otMismatch?'background:#fffbeb;border-radius:8px;padding:6px 8px;margin:0 -4px;':''}">
      <span class="salary-row-label">平日加班時數${mgrTag}${otMismatch?`<br><span style="font-size:11px;color:#b45309;font-weight:700;">⚠️ 排班計算 ${schedOtH}h</span>`:''}</span>
      <div style="display:flex;align-items:center;gap:6px;">
        ${ro
          ? `<span class="salary-row-val">${savedOtH} h</span>`
          : `<input class="salary-input" type="number" value="${savedOtH||''}" placeholder="0" style="width:80px;"
               onchange="updateFieldModal('${emp.name.replace(/'/g,"\'")}','otHours',this.value)">`
        }
        ${otMismatch && !ro ? `<button class="btn-sm accent" onclick="syncOtHours('${emp.name.replace(/'/g,"\'")}',${schedOtH})">同步 ${schedOtH}h</button>` : ''}
      </div>
    </div>`;
    if(!isMgr) {
      col3 += inp('restDayOtHours', rec.restDayOtHours, '休息日加班時數', '0', 'salary-input');
      col3 += `<div class="salary-row"><span class="salary-row-label">國定假日時數</span><span class="salary-row-val">${rec.holidayHours||0} h</span></div>`;
    }
} else {
    // 工讀生：不顯示加班時數欄，國定假日出勤改為系統自動帶入（不可修改）
    col3 += `<div class="salary-row" style="background:#f8fafc;border-radius:8px;padding:8px 10px;margin:4px 0;">
      <span class="salary-row-label">國定假日出勤時數 <span style="font-size:11px;color:var(--text-muted);background:#e2e8f0;padding:2px 6px;border-radius:4px;margin-left:4px;">系統自動帶入</span></span>
      <span class="salary-row-val" style="color:var(--primary);font-weight:900;font-size:15px;">${rec.holidayHours || 0} h</span>
    </div>`;
    col3 += `<div style="font-size:12px;color:var(--text-muted);padding:2px 0 6px;margin-left:4px;">↑ 國定假日出勤薪資加倍計算</div>`;
  }
  col3 += inp('lateMinutes', rec.lateMinutes, '遲到分鐘數', '0', 'salary-input');
  
  if(!isPart) {
    // 正職與店長均顯示加班費計算基礎
    // 若 rph=0 但有底薪，顯示以底薪試算的預設值供參考
    const defaultRph = rph > 0 ? rph : (parseFloat(rec.baseSalary||0) / 30 / 8);
    const rphDisplay = rph > 0
      ? `$${rph.toFixed(1)}/hr`
      : (defaultRph > 0
          ? `<span style="color:#d97706;font-size:12px;">⚠️ 未設定（底薪試算約 $${defaultRph.toFixed(1)}/hr，請點設定確認）</span>`
          : `<span style="color:#94a3b8;font-size:12px;">未設定（需先填入底薪）</span>`);
    col3 += `<div class="salary-row" style="margin-top:8px;background:#f8fafc;padding:8px;border-radius:8px;">
      <span class="salary-row-label">加班費計算基礎 <button class="btn-sm primary" onclick="openOtBaseModal('${emp.name}')" ${ro?'disabled':''}>設定</button></span>
      <span class="salary-row-val" style="font-size:13px;">${rphDisplay}</span>
    </div>`;
  }
  col3 += `</div>`;

  // ===== Tab 架構 =====
  const empNameEsc = emp.name.replace(/'/g, "\\'");
  const tabs = ['考勤紀錄', '薪資項目', '代扣項目'];
  const tabBar = tabs.map((t, i) => {
    const isActive = i === currentModalTab;
    return `<button onclick="switchModalTab(${i})"
      style="flex:1;padding:10px 4px;border:none;border-bottom:3px solid ${isActive?'var(--primary)':'transparent'};
      background:${isActive?'#f0f7ff':'white'};font-size:13px;font-weight:800;cursor:pointer;
      color:${isActive?'var(--primary)':'var(--text-muted)'};position:relative;">
      ${t}
    </button>`;
  }).join('');

  // Tab 內容（考勤先、薪資項目次、代扣最後）
  const tabContents = [
    // Tab 0：考勤紀錄
    `<div id="modal-tab-0">${col3}${renderCalendar(emp.name, effSalaryRole(emp, rec))}</div>`,
    // Tab 1：薪資項目
    `<div id="modal-tab-1" style="display:none;">${col1}</div>`,
    // Tab 2：代扣項目
    `<div id="modal-tab-2" style="display:none;">${col2}</div>`,
  ].join('');

  let confirmBtn = '';
  if(!isReadonly()) {
    if(currentModalTab === 0 || currentModalTab === 1) {
      const nextLabel = currentModalTab === 0 ? '薪資項目' : '代扣項目';
      confirmBtn = `
        <div style="padding:12px 0 0;border-top:1px solid var(--border);margin-top:12px;display:flex;gap:8px;">
          <button onclick="triggerAutoSave(); showToast('✅ 已儲存');"
            style="flex:1;padding:13px;background:#f1f5f9;color:var(--primary);border:1.5px solid var(--primary);border-radius:12px;font-size:14px;font-weight:800;cursor:pointer;">
            💾 儲存
          </button>
          <button onclick="triggerAutoSave(); switchModalTab(${currentModalTab + 1});"
            style="flex:2;padding:13px;background:var(--primary);color:white;border:none;border-radius:12px;font-size:14px;font-weight:800;cursor:pointer;">
            下一頁：${nextLabel} →
          </button>
        </div>`;
    } else {
      confirmBtn = `
        <div style="padding:12px 0 0;border-top:1px solid var(--border);margin-top:12px;display:flex;gap:8px;">
          <button onclick="triggerAutoSave(); closeEmpModal();"
            style="width:100%;padding:13px;background:var(--primary);color:white;border:none;border-radius:12px;font-size:15px;font-weight:800;cursor:pointer;">
            💾 儲存並關閉
          </button>
        </div>`;
    }
  }

  const _calHtml = renderCalendar(emp.name, effSalaryRole(emp, rec));
  const _tabContentsNew = [
    `<div id="modal-tab-0">${col3}${_calHtml}</div>`,
    `<div id="modal-tab-1" style="display:none;">${col1}${_calHtml}</div>`,
    `<div id="modal-tab-2" style="display:none;">${col2}${_calHtml}</div>`,
  ].join('');

  return `
    <div style="display:flex;border-bottom:1px solid var(--border);margin-bottom:12px;">${tabBar}</div>
    ${_tabContentsNew}
    ${confirmBtn}
  `;
}

// ===== Modal Tab 切換 =====
function switchModalTab(idx, saveState) {
  currentModalTab = idx;
  for(let i = 0; i <= 2; i++) {
    const el = document.getElementById('modal-tab-' + i);
    if(el) el.style.display = i === idx ? 'block' : 'none';
  }
  // Tab bar 高亮（重繪）
  if(saveState !== false && currentEmpModal) {
    const emp = empList.find(e => e.name === currentEmpModal);
    const rec = getSalaryRecord(currentEmpModal);
    if(emp && rec) {
      document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
      switchModalTab(idx, false);
      return;
    }
  }
  // 切換後捲回最上方
  const modalBox = document.querySelector('#empEditModal .modal-box');
  if(modalBox) modalBox.scrollTop = 0;
}


// ===== 月曆生成 =====
function buildCalendarData(empName, role) {
  const [y, m] = currentMonth.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const dayNames = ['週一','週二','週三','週四','週五','週六','週日'];
  
  // 整理當月所有排班記錄
  const empRecs = {};
  // 實際出勤工作班（非休假、非時薪另計）→ 出勤月曆優先顯示，避免正職當天既有正職班
  //（如17-23）又有時薪另計（如23-07）時，出勤打勾被「時薪另計」蓋掉
  const _isWorkRec = rr => rr.shift && !['排休','指休','特休','補休'].includes(rr.shift) && !rr.isHourly;
  Object.entries(scheduleData).forEach(([ws, recs]) => {
    recs.forEach(r => {
      if(!recBelongsTo(r, empName)) return;
      // 找這筆記錄對應的日期
      const wDates = getWeekDatesFromStr(ws);
      const dIdx = dayNames.indexOf(r.day);
      if(dIdx < 0) return;
      const dateStr = wDates[dIdx]; // "4/1"
      if(!dateStr) return;
      const [dm, dd] = dateStr.split('/').map(Number);
      if(dm !== m) return; // 只要當月
      // 同日跨店多筆（本名 + 支援格）：實際工作班優先於 isHourly／休假
      if(!empRecs[dd]) empRecs[dd] = r;
      else if(_isWorkRec(r) && !_isWorkRec(empRecs[dd])) empRecs[dd] = r;
    });
  });
  return { empRecs, daysInMonth, firstWeekday: new Date(y, m-1, 1).getDay() };
}

function getWeekDatesFromStr(weekStr) {
  const [yr, wk] = weekStr.split('-W').map(Number);
  const d = new Date(yr, 0, 1);
  const day = d.getDay();
  d.setDate(d.getDate() + (wk-1)*7);
  const offset = day <= 4 ? 1-day : 8-day;
  d.setDate(d.getDate() + offset);
  const res = [];
  for(let i=0;i<7;i++){
    res.push(`${d.getMonth()+1}/${d.getDate()}`);
    d.setDate(d.getDate()+1);
  }
  return res;
}

// 例／休／國（2026-12 起，只給店長以上看；只是標示，不影響薪資）。規則同勞檢出勤表 rest-days.js：
// 每週一～日最後一個休的日子＝例假，其餘＝休；國定假日沒上班＝國。跨月的週看完整一週。
function restMarks(empName) {
  const st = SalaryCalc.empDayStates(empName, { scheduleData }), hol = SalaryCalc.empHolidays(empName, { scheduleData, holidays: TW_HOLIDAYS }), emp = empList.find(e => e.name === empName) || {};
  const [y, m] = currentMonth.split('-').map(Number), last = `${currentMonth}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  const rg = rdWeekRange(`${currentMonth}-01`, last), days = [];
  for(let d = rg.from; d <= rg.to; d = shiftDateAdd(d, 1)) days.push({ date: d, rest: st[d] === 'off' && !hol[d], known: !!st[d],
    employed: !((emp.startDate && d < emp.startDate) || (emp.retireDate && d >= emp.retireDate)) });
  rdLabelWeeks(days);
  const mark = {}, week = {};
  days.forEach((x, i) => {
    if(st[x.date] === 'off') mark[x.date] = hol[x.date] ? '國' : x.restLabel === '例假' ? '例' : '休';
    const end = days[i - i % 7 + 6].date;
    // 給店長、加盟主看有沒有違法可能：可補救的寫要做什麼，不行的寫不行（使用者 2026-12-28）
    if(x.star) week[end] = '少 1 天休息日，要員工同意並給加班費或補休';
    if(x.noRest) week[end] = '沒有例假，員工同意也不行，要調班';
  });
  return { mark, week, st, hol, from: rg.from, to: rg.to };
}
function renderCalendar(empName, role) {
  const { empRecs, daysInMonth, firstWeekday } = buildCalendarData(empName, role);
  const [cy, cm] = currentMonth.split('-').map(Number);
  const isPartTime = role === ROLE_PART;
  const dayLabels = ['一','二','三','四','五','六','日'];
  // firstWeekday: 0=日,1=一,...
  // 轉換為週一開頭的偏移
  const startOffset = firstWeekday === 0 ? 6 : firstWeekday - 1;
  
  let totalH = 0, totalOT = 0, totalOff = 0, workDays = 0;
  // ✅ Bug3修正：細分統計欄位
  let offRegular = 0;    // 例休天數（排休/指休）
  let offCompAnnual = 0; // 補特休天數（補休/特休）
  let offHourly = 0;     // 時薪另計天數（視為休假）
  
  const heads = dayLabels.map(d => `<div class="cal-head">${d}</div>`).join('');
  const restInfo = !isPartTime && currentMonth >= SalaryCalc.REST_V2_FROM ? restMarks(empName) : null;
  // 跨月的那幾天用淺灰色補滿整週，方便判斷例休；不計入下面的統計（使用者 2026-12-27）
  const outCells = (from, to) => {
    let h = '';
    for(let ds = from; ds <= to; ds = shiftDateAdd(ds, 1)) {
      const s = restInfo.st[ds], v = restInfo.mark[ds] || { work: '✓', annual: '特休', comp: '補休', hourly: '時薪' }[s] || '';
      h += `<div class="cal-cell cal-out"><div class="cal-cell-date">${+ds.slice(5, 7)}/${+ds.slice(8, 10)}</div><div class="cal-cell-val" style="font-size:${restInfo.mark[ds] ? 14 : 11}px;">${v}</div></div>`;
    }
    return h;
  };
  const empties = restInfo ? outCells(restInfo.from, shiftDateAdd(`${currentMonth}-01`, -1)) : Array(startOffset).fill('<div class="cal-cell"></div>').join('');
  const tails = restInfo ? outCells(shiftDateAdd(`${currentMonth}-${String(daysInMonth).padStart(2, '0')}`, 1), restInfo.to) : '';
  const cntMark = { 例: 0, 休: 0, 國: 0 };
  // 哪一週少休什麼：放在統計下方，灰色小字（使用者 2026-12-27）
  const md = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
  const weekNotes = restInfo ? Object.keys(restInfo.week).sort().map(e => `${md(shiftDateAdd(e, -6))}～${md(e)} ${restInfo.week[e]}`) : [];
  const cells = Array.from({length: daysInMonth}, (_, i) => {
    const d = i + 1;
    const rec = empRecs[d];
    const shift = rec?.shift || '';
    const h = parseFloat(rec?.actualHours || 0);
    const isHourlyDay = rec?.isHourly || false;
    const isRegOff = shift === '排休' || shift === '指休'; // 排休/指休
    const isAnnual = shift === '特休'; // 特休
    const isComp = shift === '補休';   // 補休
    const isOff = isRegOff || isAnnual || isComp; // 所有休假類型
    const isOT = rec?.isOT || h > 8;
    const otH = isOT ? Math.max(0, h-8) : 0;

    // 判斷是否週六(6)或週日(0)
    const weekday = new Date(cy, cm-1, d).getDay();
    const isWeekend = weekday === 0 || weekday === 6;

    if(isOff) {
      totalOff++;
      if(isRegOff) offRegular++;
      else offCompAnnual++; // 特休/補休
    }
    // ✅ Bug5修正：時薪另計視為休假，計入統計
    else if(isHourlyDay) { totalOff++; offHourly++; }
    else if(shift) { workDays++; totalH += h; totalOT += otH; }

    let cellClass = 'cal-cell';
    let valHtml = '';
    let cellStyle = '', swapNote = '';

    // 國定假日判斷
    const dateStr2 = `${String(cy).padStart(4,'0')}-${String(cm).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const holiday = TW_HOLIDAYS[dateStr2];
    const isHoliday = !!holiday;

    // 週末無排班 → 淡灰底
    if(isWeekend && !shift && !isHourlyDay) cellStyle += 'background:#f1f3f4;';

    if(isHourlyDay) {
      cellClass += ' leave';
      valHtml = `<div class="cal-cell-val" style="color:#7c3aed;font-size:11px;font-weight:800;line-height:1.2;">時薪<br>另計</div>`;
    } else if(isAnnual) {
      // 特休：藍紫色
      cellStyle += 'background:#f5f3ff;border:1.5px solid #c4b5fd;';
      valHtml = `<div class="cal-cell-val" style="color:#7c3aed;font-size:11px;font-weight:800;">特休</div>`;
    } else if(isComp) {
      // 補休：青藍色
      cellStyle += 'background:#ecfeff;border:1.5px solid #a5f3fc;';
      valHtml = `<div class="cal-cell-val" style="color:#0891b2;font-size:11px;font-weight:800;">補休</div>`;
    } else if(isRegOff) {
      // 排休/指休：淡紅灰色
      cellClass += ' leave';
      const ds = `${currentMonth}-${String(d).padStart(2, '0')}`, mk = (restInfo && restInfo.mark[ds]) || '休';
      if(restInfo) cntMark[mk]++;
      swapNote = mk === '國' && !TW_HOLIDAYS[ds] ? '國調' : '';
      if(mk === '例') cellStyle += 'background:#fef3c7;border:1.5px solid #fbbf24;';
      valHtml = `<div class="cal-cell-val" style="font-size:${restInfo ? 14 : 11}px;${mk === '例' ? 'color:#92400e;' : mk === '國' ? 'color:#c0392b;' : ''}">${mk}</div>`;
    } else if(shift) {
      if(isOT && !isPartTime) {
        cellClass += ' ot';
        valHtml = isPartTime
          ? `<div class="cal-cell-val">${h}h</div>`
          : `<div class="cal-cell-val" style="font-size:11px;font-weight:800;">加班</div><div style="font-size:11px;color:var(--accent);font-weight:800;">+${Math.round(otH*10)/10}h</div>`;
      } else {
        cellClass += ' work';
        valHtml = isPartTime
          ? `<div class="cal-cell-val">${h}h</div>`
          : `<div class="cal-cell-val">✓</div>`;
      }
    }

    // 國定假日標記（紅色日期 + 假日名稱）
    if(isHoliday && !isOff) cellStyle += 'border:1.5px solid #fca5a5;';
    if(isHoliday && isRegOff && !(restInfo && !restInfo.hol[dateStr2])) cellStyle += 'background:#fce8e6;';
    const holidayBadge = isHoliday
      ? `<div style="font-size:11px;color:#c0392b;font-weight:800;line-height:1.2;margin-top:1px;word-break:keep-all;">${holiday}${restInfo && !restInfo.hol[dateStr2] ? '（已調）' : ''}</div>`
      : swapNote ? `<div style="font-size:11px;color:#c0392b;font-weight:800;">${swapNote}</div>` : '';

    return `<div class="${cellClass}" style="${cellStyle}">
      <div class="cal-cell-date" style="${isHoliday ? 'color:#c0392b;font-weight:900;' : isWeekend ? 'color:#94a3b8;' : ''}">${d}</div>
      ${valHtml}
      ${holidayBadge}
    </div>`;
  }).join('');
  
  const totalR = Math.round(totalH*10)/10;
  const totalOTR = Math.round(totalOT*10)/10;
  
  let summaryHtml = '';
  if(isPartTime) {
    // ✅ Bug3修正：工讀生顯示時數（非天數）
    summaryHtml = `
      <div class="cal-summary-item">⏱️ 出勤時數 ${totalR}h</div>
      <div class="cal-summary-item" style="color:var(--danger);">😴 例休 ${offRegular}天</div>
      ${offCompAnnual > 0 ? `<div class="cal-summary-item" style="color:#7c3aed;">📋 補特休 ${offCompAnnual}天</div>` : ''}
      ${offHourly > 0 ? `<div class="cal-summary-item" style="color:#7c3aed;">⏱️ 時薪另計 ${offHourly}天</div>` : ''}`;
  } else {
    // ✅ Bug3修正：正職顯示出勤天數/例休天數/加班時數/補特休天數
    summaryHtml = `
      <div class="cal-summary-item">📅 出勤 ${workDays}天</div>
      <div class="cal-summary-item" style="color:var(--danger);">😴 ${restInfo ? `例 ${cntMark.例}・休 ${cntMark.休}${cntMark.國 ? `・國 ${cntMark.國}` : ''} 天` : `例休 ${offRegular}天`}</div>
      <div class="cal-summary-item" style="color:var(--accent);">⚡ 加班 ${totalOTR}h</div>
      ${offCompAnnual > 0 ? `<div class="cal-summary-item" style="color:#7c3aed;">📋 補特休 ${offCompAnnual}天</div>` : ''}
      ${offHourly > 0 ? `<div class="cal-summary-item" style="color:#7c3aed;">⏱️ 時薪另計 ${offHourly}天</div>` : ''}`;
  }
  
  return `<div class="cal-wrap">
    <div class="cal-title">📅 ${currentMonth.replace('-','年')}月 出勤月曆</div>
    <div class="cal-grid">
      ${heads}${empties}${cells}${tails}
    </div>
    <div class="cal-summary">${summaryHtml}</div>
    ${weekNotes.length ? `<div style="font-size:12px;color:var(--text-muted);line-height:1.7;margin-top:6px;">${weekNotes.join('<br>')}</div>` : ''}
  </div>`;
}

// ===== 新增：管理責任獎金與加班費設定視窗控制 =====
// ===== 新增：管理責任獎金與加班費設定視窗控制 =====
function openMgmtModal(empName) {
  currentEmpModal = empName; // 共用原本記錄目前操作員工的變數
  const rec = getSalaryRecord(empName) || {};
  
  // 修正：明確指定變數名稱，避免大小寫 (KPI) 轉換錯誤
  document.getElementById('m_ops').value = rec.mgmtOps || 0;
  document.getElementById('m_quality').value = rec.mgmtQuality || 0;
  document.getElementById('m_kpi').value = rec.mgmtKPI || 0; // 這裡是 mgmtKPI
  document.getElementById('m_account').value = rec.mgmtAccount || 0;
  document.getElementById('m_leader').value = rec.mgmtLeader || 0;
  
  openModal('mgmtEditModal');
}

function saveMgmtBonus() {
  if(!currentEmpModal) return;
  let rec = getSalaryRecord(currentEmpModal);
  
  // 修正：明確指定變數名稱存檔
  rec.mgmtOps = parseFloat(document.getElementById('m_ops').value) || 0;
  rec.mgmtQuality = parseFloat(document.getElementById('m_quality').value) || 0;
  rec.mgmtKPI = parseFloat(document.getElementById('m_kpi').value) || 0; // 這裡是 mgmtKPI
  rec.mgmtAccount = parseFloat(document.getElementById('m_account').value) || 0;
  rec.mgmtLeader = parseFloat(document.getElementById('m_leader').value) || 0;
  
  closeModal('mgmtEditModal');
  updateFieldModal(currentEmpModal, 'dummy', 0); // 觸發重新渲染
}

function openOtBaseModal(empName) {
  currentEmpModal = empName;
  const rec = getSalaryRecord(empName);
  const emp = empList.find(e => e.name === empName) || {};
  document.getElementById('ot_baseSalary').textContent = `$${(rec.baseSalary||0).toLocaleString()}`;
  document.getElementById('ot_fullAttend').value = rec.fullAttendBase || 0;
  document.getElementById('ot_otherBase').value  = rec.otherBase    || 0;

  // 判斷是否目前已是勞基法模式（全勤基準 = 全勤獎金，其他基準 = 職務+勞務）
  const statutoryFullAttend = rec.fullAttendBonus || 0;
  const statutoryOther = (rec.roleBonus||0) + (rec.laborAllowance||0);
  const isStatutory =
    parseFloat(rec.fullAttendBase||0) === parseFloat(statutoryFullAttend) &&
    parseFloat(rec.otherBase||0)       === parseFloat(statutoryOther);
  document.getElementById('ot_useStatutory').checked = isStatutory;

  syncOtPreview();
  openModal('otBaseEditModal');
}

// 勞基法快速填入
function applyStatutoryBase() {
  const checked = document.getElementById('ot_useStatutory').checked;
  if(!checked) return;
  const rec = getSalaryRecord(currentEmpModal) || {};
  // 全勤獎金基準 = 全勤獎金
  document.getElementById('ot_fullAttend').value = rec.fullAttendBonus || 0;
  // 其他基準 = 職務津貼 + 勞務津貼（不含管理責任）
  const other = (rec.roleBonus||0) + (rec.laborAllowance||0);
  document.getElementById('ot_otherBase').value = other;
  syncOtPreview();
}

function syncOtPreview() {
  const rec  = getSalaryRecord(currentEmpModal) || {};
  const base = parseFloat(rec.baseSalary||0);
  const f    = parseFloat(document.getElementById('ot_fullAttend').value||0);
  const o    = parseFloat(document.getElementById('ot_otherBase').value||0);
  const rate = (base + f + o) / 30 / 8;
  document.getElementById('ot_previewRate').textContent = `$${rate.toFixed(1)}/hr`;
}

function saveOtBase() {
  if(!currentEmpModal) return;
  let rec = getSalaryRecord(currentEmpModal);
  rec.fullAttendBase = parseFloat(document.getElementById('ot_fullAttend').value) || 0;
  rec.otherBase      = parseFloat(document.getElementById('ot_otherBase').value)  || 0;
  closeModal('otBaseEditModal');
  updateFieldModal(currentEmpModal, 'dummy', 0);
}
// ===== 同步排班加班時數 =====
function syncOtHours(empName, schedOtH) {
  let rec = getSalaryRecord(empName);
  if(!rec) return;
  rec.otHours = schedOtH;
  rec.otHoursManual = false; // 同步後清除手動旗標，允許下次自動更新
  triggerAutoSave();
  const emp = empList.find(e => e.name === empName);
  if(emp) {
    document.getElementById('empModalBody').innerHTML = renderSalaryForm(emp, rec, 0, isReadonly());
    switchModalTab(currentModalTab, false);
  }
  showToast(`✅ 已同步加班時數 ${schedOtH}h`);
}

// ===== 自動儲存 =====
let autoSaveTimer = null;
function triggerAutoSave() {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => autoSaveDraft(), 2000);
  try{ renderLeaveSettleBanner(); renderExpirySettleBanner(); }catch(e){}   // 即時回饋；autoSaveDraft 內也會再繪一次
  // 顯示儲存中提示
  const badge = document.getElementById('statusBadge');
  if(badge && salaryData.status === 'draft') {
    badge.textContent = '儲存中...';
    badge.style.opacity = '0.7';
  }
}

async function autoSaveDraft() {
  if(isReadonly()) return;
  collectRecords();
  // 存檔前同步計算值（供 analytics/export 直接讀取，避免重算差異）
  salaryData.records.forEach(rec => {
    const emp = empList.find(e => e.name === rec.empName);
    if(!emp) return;
    if(effSalaryRole(emp, rec) === ROLE_PART) {
      // 工讀生（含 payAsPartTime）：同步最新工時
      rec.hours = calcEmpHours(emp.name).totalH;
    } else {
      // 正職/店長：同步時薪另計金額
      const hH = calcHourlySupportHours(rec.empName||'');
      rec.hourlySupportAmt = Math.round(hH * parseFloat(rec.hourlySupportRate||0));
    }
  });
  stampPayHashes(); // 存檔前打上金額指紋（供員工簽收比對）
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData,
      status: 'draft',
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'draft';
    updateStatusBadge();
    // 結清橫幅重繪的「單一收口」：應休未休三選一／發放／撤回／結清都會影響硬擋狀態。
    // 放這裡而不是各動作裡——散著加必然漏掉一條。
    // ⚠️ 2026-08-29：發放/撤回改成直接 await autoSaveDraft() 之後就繞過了 triggerAutoSave，
    //    橫幅因此不再更新（使用者回報「發放補休後立刻看仍會是 0」），所以兩邊都要有。
    try{ renderLeaveSettleBanner(); renderExpirySettleBanner(); }catch(e){}
  } catch(e) {
    console.error('自動儲存失敗:', e);
  }
}

// updateField 保留（供薪資單 Modal 內部舊有邏輯使用）
// 新版 Modal 使用 updateFieldModal，但 renderInsuranceSection 仍傳 idx=0 給 updateField
function updateField(empName, key, val, cardIdx) {
  // 統一呼叫 updateFieldModal（Modal 版）
  updateFieldModal(empName, key, val);
}

const PUBLISH_HOLD_MS = 3000;
let publishHoldUntil = 0, publishHoldTimer = null;
// ===== 底部按鈕 =====
function renderBottomAction() {
  const el = document.getElementById('bottomAction');
  const s = salaryData.status || 'draft';
  const perm = currentUser.permission;

  // 2026-12-07 選單整併：勞檢資料（薪資單・出勤記錄表・輪班表）從選單移到這裡，帶同一家店、同一個月
  const lrBtn = (perm === 'manager' || perm === 'owner' || perm === 'admin')
    ? `<button class="action-btn" style="background:#475569;color:white;flex-shrink:0;" onclick="location.href='labor-record.html?store='+encodeURIComponent(currentStore)+'&ym='+encodeURIComponent(currentMonth)+'&ref='+encodeURIComponent('salary.html')">🗃️ 勞檢資料</button>`
    : '';
  if(!canEditSalary()) { el.style.display = lrBtn ? 'flex' : 'none'; el.innerHTML = lrBtn; return; }
  el.style.display = 'flex';
  el.style.flexWrap = 'wrap';

  if(perm === 'manager' || perm === 'owner' || perm === 'admin') {
    const printBtn = '';   // 2026-12-07「🖨️ 薪資單」併進「🗃️ 勞檢資料」（同一份薪資單，店長也看得到已發布的）
    if(s === 'draft') {
      // 草稿：店長可送出
      el.innerHTML = `<button class="action-btn accent" onclick="submitSalary()">📤 送出薪資</button>`;
    } else if(s === 'submitted') {
      const hold = publishHoldUntil - Date.now();   // 剛送出那幾秒先不能按發布，防連點
      if(hold > 0) { clearTimeout(publishHoldTimer); publishHoldTimer = setTimeout(renderBottomAction, hold + 50); }
      if(isMainApprover()) {
        // 加盟主：可修正儲存、審核發布、退回
        el.innerHTML = `<button class="action-btn" style="background:#c2560a;color:white;" onclick="rejectSalary()">↩️ 退回</button>
          <button class="action-btn primary" onclick="saveDraft()">✏️ 修正</button>
          <button class="action-btn accent" onclick="publishSalary()"${hold > 0 ? ' disabled' : ''}>✅ 發布</button>${printBtn}`;
      } else if(canApprove()) {
        // 系統管理員：自己的店＝收回；別店＝退回（會通知該店店長）
        el.innerHTML = `<span class="wait-approve">等加盟主審核</span>` + (currentStore === currentUser.store
          ? `<button class="action-btn" style="background:#c2560a;color:white;" onclick="recallSalary()">↩️ 收回修改</button>`
          : `<button class="action-btn" style="background:#c2560a;color:white;" onclick="rejectSalary()">↩️ 退回</button>`);
      } else {
        // 店長：可收回（加盟主還沒審核前）
        el.innerHTML = `<button class="action-btn" style="background:#c2560a;color:white;" onclick="recallSalary()">↩️ 收回修改</button>`;
      }
    } else if(s === 'published') {
      if(canApprove()) {
        // 加盟主：已發布可退回重改
        el.innerHTML = `<button class="action-btn" style="background:#c2560a;color:white;" onclick="rejectSalary()">↩️ 退回重改</button>${printBtn}`;
      } else {
        el.innerHTML = `<button class="action-btn primary" disabled>✅ 已發布</button>`;
      }
    } else {
      el.innerHTML = `<button class="action-btn primary" disabled>等待審核中...</button>`;
    }
    el.innerHTML += `<button class="action-btn" style="background:#0891b2;color:white;flex-shrink:0;" onclick="openCostModal()">📊 人事成本</button>`;
    el.innerHTML += lrBtn;
    if(s === 'submitted' && canApprove() && !isMainApprover())
      el.innerHTML += `<button class="proxy-publish" onclick="publishSalary()"${publishHoldUntil > Date.now() ? ' disabled' : ''}>代加盟主發布</button>`;
  }
}

// ===== 儲存/送出/發布 =====
function collectRecords() {
  // 確保所有員工都有記錄
  const emps = empList.filter(e => {
    if(e.role === ROLE_MANAGER) return canEditManagerSalary() || e.name === currentUser?.empName;
    return true;
  });
  emps.forEach(emp => {
    if(!getSalaryRecord(emp.name)) {
      salaryData.records.push(buildDefaultRecord(emp));
    }
  });
  // 移除「已不屬本月本店」的殘留記錄（如調走生效者：7/1 調走者其原店 7 月不應再有其記錄）
  // 僅在未發布時清理，發布月為鎖定快照不動。empList 已依離職/調走正確過濾。
  if((salaryData.status || 'draft') !== 'published') {
    const validNames = new Set(empList.map(e => e.name));
    const before = salaryData.records.length;
    salaryData.records = salaryData.records.filter(r => validNames.has(r.empName));
    if(salaryData.records.length !== before) console.log(`collectRecords 清除 ${before - salaryData.records.length} 筆不屬本月本店的記錄`);
  }
}

// ===== 薪資簽收：內容指紋 payHash（步驟1）=====
// 只有 salary.html 計算並寫入 record.payHash；my-salary/home 只讀比對（單一來源，避免多處算法不一致）
function cyrb53(str, seed=0){
  let h1=0xdeadbeef^seed, h2=0x41c6ce57^seed;
  for(let i=0,ch;i<str.length;i++){ ch=str.charCodeAt(i); h1=Math.imul(h1^ch,2654435761); h2=Math.imul(h2^ch,1597334677); }
  h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);
  h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);
  return (h2>>>0).toString(16).padStart(8,'0')+(h1>>>0).toString(16).padStart(8,'0');
}
const PAYHASH_FIELDS = ['insExtraDeduct','baseSalary','fullAttendBonus','mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader','laborAllowance','performance','nightAllowance','roleBonus','otherBonus','annualLeaveEncash','compLeaveEncash','otHours','restDayOtPay','holidayOtPay','hourlySupportRate','hourlySupportAmt','wage','extraHours','holidayHours','lateMinutes','personalSickLeave','laborInsurance','healthInsurance','dependentInsurance','laborPension','otherDeduction'];
function computePayHash(rec){
  const parts = PAYHASH_FIELDS.map(k => `${k}=${rec[k]!=null?rec[k]:''}`);
  parts.push(`_gross=${calcGross(rec)}`);
  parts.push(`_deduct=${calcDeduct(rec)}`);
  return cyrb53(parts.join('|'));
}
function stampPayHashes(){
  (salaryData.records||[]).forEach(rec => {
    syncNightAllowance(rec); // 夜班津貼先依班表更新，指紋才會包含它（已發布月份不動）
    if(rec.ptm && salaryData.status !== 'published') syncInsExtra(rec); // 差額先更新，指紋才會包含它
    rec.payHash = computePayHash(rec);
    // 存實發金額快照：my-salary／analytics 直接讀「發給員工多少」，不再各自重算（免飄移/四捨五入分歧）
    if(rec.ptm) { if(salaryData.status !== 'published' || !rec.ptmCalc) rec.ptmCalc = JSON.parse(JSON.stringify(ptmBreak(rec))); } else delete rec.ptmCalc;
    rec.grossAmt  = calcGross(rec);
    rec.deductAmt = calcDeduct(rec);
    rec.netAmt    = rec.grossAmt - rec.deductAmt;
  });
}


async function saveDraft() {
  collectRecords();
  stampPayHashes();
  showLoading('儲存中...');
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData,
      status: 'draft',
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'draft';
    updateStatusBadge();
    renderBottomAction();
    showToast('✅ 草稿已儲存');
  } catch(e) { showToast('❌ 儲存失敗：' + e.message); }
  hideLoading();
}

// 國定假日補休 2027-01 起在送出薪資時才發（使用者 2026-12-28）：請後端依目前班表對齊整個月；重跑安全
const HOL_PAY_FROM = '2027-01';
async function alignHolidayComp() {
  if(currentMonth < HOL_PAY_FROM) return null;
  return (await firebase.app().functions('asia-east1').httpsCallable('alignHolidayComp')({ store: currentStore, ym: currentMonth })).data;
}
/** 辦結算前再對齊一次（開頁後可能又收回、改過班；Codex 12/28）。失敗就不讓結算，不然會少付又標記成已結清 */
async function alignBeforeSettle() {
  if(currentMonth < HOL_PAY_FROM || salaryData.status === 'published') return true;
  try { await alignHolidayComp(); return true; }
  catch(e) { hideLoading(); await uiAlert('❌ 當月國定假日補休還沒算進來，先不能結算，請再試一次。\n\n' + (e.message || e)); return false; }
}
// 國定假日「加給」和「補休」只能擇一：領工讀薪水（有國定假日加給）的人，同一天不該又有補休（2026-12-27）
async function holidayDoubleList() {
  const out = [];
  await Promise.all((salaryData.records || []).map(async r => {
    const emp = empList.find(e => e.name === r.empName);
    if(!emp || effSalaryRole(emp, r) !== ROLE_PART || !(parseFloat(r.holidayHours) > 0)) return;
    const s = await window.db.collection('employees').doc(r.empName).collection('leaveLog').doc(currentMonth).get();
    const logs = s.exists ? (s.data().records || []) : [];
    detectHolidayWork(r.empName, currentMonth).map(h => h.date).forEach(d => { if(lvHolidayCompNet(logs, d) > 0) out.push(`${getDisplayName(r.empName)}：${+d.slice(5,7)}/${+d.slice(8)} ${TW_HOLIDAYS[d]}`); });
  }));
  return out;
}
async function submitSalary() {
  // ✅ 送審前：檢查「本月該辦特補休結清的人」是否都辦完（2026-08-29 加）
  // Why 要擋在送審：結清只有「目標薪資月」這一次機會——離職／轉工讀生效後，
  // 那個月一旦發布就鎖住（published 不可改），未折發的特補休就再也付不出去。
  // 應休未休是「結清的前置」，結清才是「錢真的進薪資」的那一步，兩道都要擋。
  const unsettled = [];
  empList.forEach(emp => {
    const c = settleCaseOf(emp);
    if(c) unsettled.push(`${getDisplayName(emp.name)}（${c.kind} ${c.effectDate} 生效）`);
  });
  if(unsettled.length > 0) {
    await uiAlert(
      `🧾 尚有 ${unsettled.length} 位員工的特補休結清未辦理：\n\n` +
      unsettled.map(n => `• ${n}`).join('\n') +
      `\n\n${currentMonth} 是他們最後一次以原身分計薪的月份，也是唯一能結清的月份。\n` +
      `一旦發布就無法再改，未折發的特補休將付不出去。\n\n` +
      `請先到頁面上方的「特補休結清」橫幅完成處理（沒有餘額也要確認一次留痕）。`
    );
    return;
  }

  // ✅ 送審前：到期的特休、補休都要結算或遞延（2026-12-30）
  if(!await expiryAllHandled('送出')) return;

  // ✅ 送審前：檢查應休未休補休是否全員處理完畢
  const unhandled = [];
  empList.forEach(emp => {
    if(unworkedPendingDays(emp.name) > 0) unhandled.push(getDisplayName(emp.name));
  });
  if(unhandled.length > 0) {
    await uiAlert(
      `⚡ 尚有 ${unhandled.length} 位員工的應休未休補休尚未處理：\n\n` +
      unhandled.map(n => `• ${n}`).join('\n') +
      '\n\n請先為每位員工選擇「🗓️ 發放補休」、「📋 部分發放」或「⛔ 不發放」後再送審。'
    );
    return;
  }

  // ✅ 送審前：掃描加班時數差異
  const mismatches = [];
  empList.forEach(emp => {
    if(effSalaryRole(emp) === ROLE_PART) return; // 工讀(含以工讀計薪)無加班，跳過
    if(emp.role === '店長') return; // 店長加班為選填，跳過自動檢查
    const rec = getSalaryRecord(emp.name);
    if(!rec) return;
    const { otH: schedOtH } = calcEmpHours(emp.name);
    const savedOtH = parseFloat(rec.otHours || 0);
    if(schedOtH > 0 && Math.abs(schedOtH - savedOtH) >= 0.5) {
      mismatches.push({
        name: getDisplayName(emp.name),
        saved: savedOtH,
        sched: schedOtH
      });
    }
  });

  if(mismatches.length > 0) {
    const detail = mismatches.map(m =>
      `• ${m.name}：薪資記錄 ${m.saved}h，排班計算 ${m.sched}h`
    ).join('\n');
    const proceed = await uiConfirm(
      `⚠️ 發現 ${mismatches.length} 位員工加班時數與排班不符：\n\n${detail}\n\n` +
      `建議先至各員工薪資卡片點「同步」更新後再送出。\n\n確定要繼續送出嗎？`, { ok: '繼續送出', cancel: '先不要' }
    );
    if(!proceed) return;
  }

  let dbl;
  try { dbl = await holidayDoubleList(); } catch(e) { await uiAlert('❌ 讀不到補休紀錄，請重新整理後再送審。'); return; }
  if(dbl.length) {
    await uiAlert(`❌ 國定假日重複給了，不能送審：\n\n${dbl.map(x => '• ' + x).join('\n')}\n\n這個月領工讀薪水，已經有國定假日加給，不能再有補休。\n請到特補休頁撤銷那天的補休。`);
    return;
  }
  if(!insTableReady('送審') || !(await confirmWageLow('送審'))) return;
  if(!(await uiConfirm(`確定送出 ${getMonthLabel(currentMonth)} 薪資？\n\n送出後若發現錯誤，可點「↩️ 收回修改」自行收回重填，\n無需等待加盟主退回。`))) return;
  clearTimeout(autoSaveTimer);   // 剛改完欄位就送出：排隊中的自動儲存會把狀態寫回草稿
  collectRecords();
  stampPayHashes();
  showLoading('送出中...');
  try { await alignHolidayComp(); }
  catch(e) { hideLoading(); await uiAlert('❌ 國定假日補休沒有發成功，薪資先不送出，請再試一次。\n\n' + (e.message || e)); return; }
  // 剛發的國定假日補休也可能今年底到期 → 再查一次
  if(currentMonth >= HOL_PAY_FROM) { if(!await expiryAllHandled('送出')) return; showLoading('送出中...'); }
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData,
      status: 'submitted',
      submittedAt: new Date().toISOString(),
      submittedBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'submitted';
    publishHoldUntil = Date.now() + PUBLISH_HOLD_MS;
    updateStatusBadge();
    renderBottomAction();
    renderEmpList();
    renderMonthInfo(); // 🎉 補上這行，流程圖就會立刻變色！
    showToast('✅ 薪資已送出，等待審核');
  } catch(e) { showToast('❌ 送出失敗：' + e.message); }
  hideLoading();
}

// 發布確認視窗：寫清楚哪一店、幾人、多少錢。回傳 true＝確定發布
let _publishAnswer = null;
function askPublish() {
  collectRecords();
  const recs = (salaryData.records || []).filter(r => empList.some(e => e.name === r.empName));
  const row = (l, v) => `<div class="pub-row"><span>${l}</span><b>${v}</b></div>`;
  document.getElementById('publishTitle').textContent = `發布${currentStore}薪資？`;
  document.getElementById('publishBody').innerHTML = row('門市', currentStore) + row('月份', getMonthLabel(currentMonth)) + row('人數', `${recs.length} 人`)
    + row('實發總額', `$${Math.round(recs.reduce((t, r) => t + calcTotal(r), 0)).toLocaleString()}`);
  document.getElementById('publishGo').textContent = `發布${currentStore}薪資`;
  answerPublish(false);
  openModal('publishModal');
  return new Promise(res => { _publishAnswer = res; });
}
function answerPublish(yes) {
  closeModal('publishModal');
  const f = _publishAnswer; _publishAnswer = null;
  if(f) f(yes);
}
async function publishSalary() {
  if(Date.now() < publishHoldUntil || salaryData.status !== 'submitted') return;
  if(!insTableReady('發布') || !(await confirmWageLow('發布'))) return;
  if(!await expiryAllHandled('發布')) return;   // 送出後又發補休、或舊版頁面送出的，在這裡擋
  if(!await askPublish()) return;
  clearTimeout(autoSaveTimer);
  collectRecords();
  stampPayHashes();
  showLoading('發布中...');
  try {
    await window.db.collection('stores').doc(currentStore).collection('salary').doc(currentMonth).set({
      ...salaryData,
      status: 'published',
      publishedAt: new Date().toISOString(),
      publishedBy: currentUser.displayName || currentUser.empName
    });
    salaryData.status = 'published';
    updateStatusBadge();
    renderBottomAction();
    renderEmpList();
    renderMonthInfo(); // 🎉 補上這行
    showToast('✅ 薪資已發布');
  } catch(e) { showToast('❌ 發布失敗：' + e.message); }
  hideLoading();
}

// ===== 初始化 =====
window.onload = async () => {
  showLoading('驗證登入狀態...');
  const saved = localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser');
  if(!saved) { window.location.replace('home.html'); return; }
  try { currentUser = JSON.parse(saved); } catch(e) { window.location.replace('home.html'); return; }

  const _fbAuth = await new Promise(r => { const u = firebase.auth().onAuthStateChanged(fb => { u(); r(fb); }); });
  if (!_fbAuth) { localStorage.removeItem('currentUser'); sessionStorage.removeItem('currentUser'); window.location.replace('home.html'); return; }
  await syncHolidayMapInto(TW_HOLIDAYS, [new Date().getFullYear() - 1, new Date().getFullYear(), new Date().getFullYear() + 1]); // 國定假日跟著系統設定（holidays.js）

  showLoading('載入系統設定...');
  try {
    const cachedConfig = localStorage.getItem('appConfig');
    if(cachedConfig) try { appConfig = JSON.parse(cachedConfig); } catch(e) {}
    try {
      const snap = await Promise.race([
        window.db.collection('settings').doc('globalConfig').get(),
        new Promise((_,rej) => setTimeout(()=>rej(new Error('timeout')),5000))
      ]);
      if(snap.exists) { appConfig = snap.data(); localStorage.setItem('appConfig', JSON.stringify(appConfig)); }
    } catch(e) {}

    // 月份：10號後→當月，10號前→上月
    const now = new Date();
    let targetM, targetY;
    if(now.getDate() >= 10) {
      targetM = now.getMonth() + 1;
      targetY = now.getFullYear();
    } else {
      targetM = now.getMonth() === 0 ? 12 : now.getMonth();
      targetY = now.getMonth() === 0 ? now.getFullYear()-1 : now.getFullYear();
    }
    currentMonth = `${targetY}-${String(targetM).padStart(2,'0')}`;
    // ?month=YYYY-MM 直接開到指定月份（員工管理標記離職後導引過來用）
    try {
      const qm = new URLSearchParams(location.search).get('month');
      if(qm && /^\d{4}-\d{2}$/.test(qm)) currentMonth = qm;
    } catch(e) {}
    document.getElementById('monthLabel').textContent = getMonthLabel(currentMonth);

    // 門市選擇器
    const sel = document.getElementById('storeSelector');
    (appConfig.stores || []).forEach(s => sel.innerHTML += `<option value="${s}">${s}</option>`);

    // 加盟主以上顯示門市選擇器
    if(canApprove() && (appConfig.stores||[]).length > 1) {
      sel.style.display = 'block';
    }
    currentStore = currentUser.store || appConfig.stores[0] || '';
    // ?store=門市：勞檢資料嵌入用（加盟主以上任一店；店長只能自己的店）
    try {
      const qs = new URLSearchParams(location.search).get('store');
      if(qs && (appConfig.stores || []).includes(qs) && (canApprove() || qs === currentUser.store)) currentStore = qs;
    } catch(e) {}
    sel.value = currentStore;

    // 確認 currentStore 有值
    if(!currentStore) {
      hideLoading();
      await uiAlert('無法取得門市資料，請返回首頁重新登入');
      window.location.replace('home.html');
      return;
    }

    document.getElementById('appShell').classList.add('active');
    updateHeaderInfo();
    // ✅ 預覽模式：需同時滿足 sessionStorage 有 isPreviewMode=1
    // 且 sessionStorage 的 currentUser permission 與 localStorage 不同
    let isPreview = false;
    if(sessionStorage.getItem('isPreviewMode') === '1') {
      const realStr  = localStorage.getItem('currentUser');
      const sessStr  = sessionStorage.getItem('currentUser');
      if(realStr && sessStr) {
        try {
          const real = JSON.parse(realStr);
          const sess = JSON.parse(sessStr);
          isPreview = real.permission !== sess.permission;
        } catch(e) {}
      }
    }
    const previewBanner = document.getElementById('salaryPreviewBanner');
    if(previewBanner) previewBanner.style.display = isPreview ? 'block' : 'none';
    hideLoading();
    await loadSalaryData();
    // ?payslip=員工：勞檢資料嵌入用 → 直接打開這個人的薪資單（2026-11-25）
    // ?pack=esign|blank：勞檢資料「💰 薪資單」嵌入用 → 直接產生全店 A4 預覽（兩人一頁）
    const qpack = new URLSearchParams(location.search).get('pack');
    if(qpack === 'esign' || qpack === 'blank') {
      if(!canApprove() && (salaryData.status || 'draft') !== 'published') {
        document.body.insertAdjacentHTML('afterbegin', '<div style="padding:24px;font-size:16px;font-weight:700;">這個月薪資還沒發布，發布後才看得到薪資單</div>');
      } else await printAllPayslips(qpack, true);
    }
    const qp = new URLSearchParams(location.search).get('payslip');
    if(qp) {
      _embedPayslip = qp;
      openPayslipModal();
      const ps = document.getElementById('payslipEmpSelect');
      if(ps && [...ps.options].some(o => o.value === qp)) { ps.value = qp; renderPayslip(); }
    }
  } catch(e) {
    hideLoading();
    await uiAlert('載入失敗：' + e.message);
  }
};
/** 勞檢資料嵌入時要打開的員工；店長在嵌入模式下也能看已發布月份的薪資單（勞檢資料本來就是店長以上用） */
let _embedPayslip = '';


if('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .then(reg => {
        console.log('[PWA] Service Worker 已註冊');
        // 有新版本時提示用戶
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          newWorker.addEventListener('statechange', () => {
            if(newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              // 有新版本，靜默更新
              newWorker.postMessage('SKIP_WAITING');
              window.location.reload();
            }
          });
        });
      })
      .catch(err => console.warn('[PWA] SW 註冊失敗:', err));
  });
}

// ===== 人事成本分析 =====
const _COST_DAYS = ['週一','週二','週三','週四','週五','週六','週日'];
const _COST_STORE_COLORS = ['#1a73e8','#34a853','#f9ab00','#9334e6','#d93025','#0891b2'];

function _costStoreColor(store) {
  const idx = (appConfig.stores||[]).indexOf(store);
  return _COST_STORE_COLORS[Math.max(0, idx) % _COST_STORE_COLORS.length];
}

// ===== 該月身分與費率（守歷史不可變鐵則）=====
// ⚠️ 2026-08-31：支援費率原本「角色取員工現況、金額取當月薪資紀錄」，兩者錯配。
//    實例：金玲 7 月是工讀(wage 196)、8 月轉正職 → 回頭看 7 月時用「現況＝正職」走底薪公式，
//    但 7 月那筆工讀紀錄根本沒有 baseSalary → 時薪算成 0 → 她 7 月在美德的 53h 支援費全歸零。
//    三店 5–8 月共 21 筆、合計少計 $24,908，且畫面印「$0/h」毫無警告。
//    規則：費率一律用「該月份的身分」算，日後轉正職／調薪／離職都不得改變過去月份的成本。
function roleOfMonth(salRec, empData, frozen) {
  // 已發布(凍結)月份 → 以當月薪資紀錄為準；草稿月 → 以員工現況為準（編輯中的真相在 employees）
  if (frozen && salRec) {
    if (salRec.payAsPartTime) return ROLE_PART;
    if (salRec.role) return salRec.role;
  }
  if (empData && empData.payAsPartTime) return ROLE_PART;
  return (empData && empData.role) || (salRec && salRec.role) || '';
}

// 人工指定費率：settings/supportRateOverrides = { "YYYY-MM": { "門市-員工": 215 } }
// 用途＝該月薪資紀錄真的查無底薪也查無時薪（例：聯鑫·蔣 2026-05，role 正職但無 baseSalary），
// 由管理者指定一個成本費率。刻意做成獨立文件而不是去改已發布的薪資紀錄——published 的
// 薪資是歷史，不能為了算成本去動它（見 feedback：歷史資料不可變）。
let supportRateOverrides = {};
function supportRateOverrideOf(homeStore, empName) {
  const m = supportRateOverrides[currentMonth];
  if (!m) return null;
  const v = parseFloat(m[`${homeStore}-${empName}`]);
  return (isFinite(v) && v > 0) ? v : null;
}
async function loadSupportRateOverrides() {
  try {
    const snap = await window.db.collection('settings').doc('supportRateOverrides').get();
    supportRateOverrides = snap.exists ? (snap.data() || {}) : {};
  } catch(e) { supportRateOverrides = {}; }
}

// 依身分算時薪。⚠️ 算不出來一律回 null，**絕不可回 0**——
// 0 會被當成「這筆支援不用錢」靜靜吃掉，UI 的「時薪待確認」警告判的是 != null，0 不會觸發。
// override 為人工指定費率，優先於一切推算。
function supportHourlyRate(role, salRec, empData, override) {
  if (override != null) return override;
  if (role === ROLE_PART) {
    const w = parseFloat((salRec && salRec.wage) || (empData && empData.wage) || 0);
    return w > 0 ? w : null;
  }
  const base   = parseFloat((salRec && salRec.baseSalary)      || (empData && empData.baseSalary)      || 0);
  const attend = parseFloat((salRec && salRec.fullAttendBonus) || (empData && empData.fullAttendBonus) || 0);
  const sum = base + attend;
  return sum > 0 ? sum / 30 / 8 : null;
}

// supportEmp 格式：'{homeStore}-{empName}'，儲存在接收門市的 weeks collection
// 支援別人（本店員工去外店）：在其他門市的 records 中找 homeStore === currentStore 的記錄
function getSupportOut() {
  const [, cm] = currentMonth.split('-').map(Number);
  const result = [];
  Object.entries(scheduleData).forEach(([ws, recs]) => {
    const wDates = getWeekDatesFromStr(ws);
    recs.forEach(r => {
      if(r._store === currentStore) return;  // 只看其他門市的記錄
      if(!r.supportEmp || r.approvalStatus !== 'approved') return;
      const dIdx = _COST_DAYS.indexOf(r.day);
      if(dIdx < 0) return;
      const [dm] = (wDates[dIdx]||'').split('/').map(Number);
      if(dm !== cm) return;
      const dashIdx = r.supportEmp.indexOf('-');
      if(dashIdx < 0) return;
      const homeStore = r.supportEmp.substring(0, dashIdx);
      if(homeStore !== currentStore) return;  // 只找本店員工
      const empName = r.supportEmp.substring(dashIdx + 1);
      const emp = empList.find(e => e.name === empName);
      if(!emp) return;
      const targetStore = r._store;  // 去支援的那間門市
      const salRec = getSalaryRecord(empName) || {};
      const hours = parseFloat(r.actualHours || 0);
      // 身分／費率一律走「該月份」（見 roleOfMonth 註解）；算不出費率回 null，不當成 0
      const role = roleOfMonth(salRec, emp, salaryData.status === 'published');
      const ovr = supportRateOverrideOf(currentStore, empName);
      const hrRate = supportHourlyRate(role, salRec, emp, ovr);
      // 夜班津貼（每晚／每小時發法）跟著班走：成本歸實際上班那家店（2026-11-19 使用者決定）
      const nightCost = SalaryCalc.nightCostOfShift(salRec, r.shift);
      result.push({ empName, role, targetStore, date: wDates[dIdx], hours, hrRate, isOverride: ovr != null, nightCost,
                    cost: hrRate == null ? null : Math.round(hrRate * hours) + nightCost });
    });
  });
  return result;
}

// 被支援（外店員工來本店）：在本店自己的 records 中找 homeStore !== currentStore 的記錄
function getSupportIn() {
  const [, cm] = currentMonth.split('-').map(Number);
  const result = [];
  Object.entries(scheduleData).forEach(([ws, recs]) => {
    const wDates = getWeekDatesFromStr(ws);
    recs.forEach(r => {
      if(r._store !== currentStore) return;  // 只看本店自己的記錄
      if(!r.supportEmp || r.approvalStatus !== 'approved') return;
      const dIdx = _COST_DAYS.indexOf(r.day);
      if(dIdx < 0) return;
      const [dm] = (wDates[dIdx]||'').split('/').map(Number);
      if(dm !== cm) return;
      const dashIdx = r.supportEmp.indexOf('-');
      if(dashIdx < 0) return;
      const homeStore = r.supportEmp.substring(0, dashIdx);
      if(homeStore === currentStore) return;  // 排除本店員工（不應出現，但防呆）
      const empName = r.supportEmp.substring(dashIdx + 1);
      // 被支援者若本月已由本店發薪（出現在本店員工名單），其成本已計入本店薪資，
      // 不重複列入「被支援費用」（例：原以支援身分排班、後來調回本店計薪者，如楷岳）
      if(empList.some(e => e.name === empName)) return;
      result.push({ empName, fromStore: homeStore, date: wDates[dIdx], hours: parseFloat(r.actualHours||0), shift: r.shift, hrRate: null, cost: null, nightCost: 0, role: '' });
    });
  });
  return result;
}

async function fetchSupportInRates(supportInList) {
  const uniqueStores = [...new Set(supportInList.map(s => s.fromStore))];
  const salByStore = {}, empByStore = {}, frozenByStore = {};
  // 2026-12-07 店長只能讀本店薪資 → 支援人員原店的計費欄位改問伺服器（只回有來支援本店的人、幾個計費欄位）
  let remote = {};
  if(uniqueStores.length) {
    try {
      const fn = firebase.app().functions('asia-east1').httpsCallable('getSupportInSalary');
      remote = ((await fn({ store: currentStore, month: currentMonth })).data || {}).stores || {};
    } catch(e) { console.warn('支援人員薪資欄位讀取失敗:', e); }
  }
  await Promise.all(uniqueStores.map(async store => {
    try {
      const [empSnap, accSnap] = await Promise.all([
        window.db.collection('stores').doc(store).collection('employees').get(),
        window.db.collection('account').where('store','==',store).get().catch(()=>null)
      ]);
      // 該月是否已凍結：以「來源門市自己那個月的狀態」判斷，不是用本店的
      frozenByStore[store] = !!(remote[store] && remote[store].frozen);
      salByStore[store] = (remote[store] && remote[store].records) || [];
      empByStore[store] = {};
      empSnap.forEach(d => { empByStore[store][d.id] = d.data(); });
      // 補充外店員工的 displayName
      if(accSnap) accSnap.forEach(d => {
        const acc = d.data();
        if(acc.empName && acc.displayName) displayNameMap[acc.empName] = acc.displayName;
      });
    } catch(e) {
      salByStore[store] = null; empByStore[store] = null;
    }
  }));
  supportInList.forEach(s => {
    const emps = empByStore[s.fromStore];
    if(!emps) return;
    const empData = emps[s.empName];
    if(!empData) return;
    const recs = salByStore[s.fromStore] || [];
    const salRec = recs.find(r => r.empName === s.empName);
    // 身分取「該月份」而非現況（見 roleOfMonth）；費率算不出來回 null → UI 顯示「時薪待確認」
    s.role = roleOfMonth(salRec, empData, !!frozenByStore[s.fromStore]);
    const ovr = supportRateOverrideOf(s.fromStore, s.empName);
    s.isOverride = ovr != null;
    s.hrRate = supportHourlyRate(s.role, salRec, empData, ovr);
    s.nightCost = SalaryCalc.nightCostOfShift(salRec, s.shift); // 夜班津貼成本歸上班那店（本店）
    s.cost = s.hrRate == null ? null : Math.round(s.hrRate * s.hours) + s.nightCost;
  });
}

function _renderSalaryBreakdown(empName) {
  const pf = v => parseFloat(v||0);
  const fmt = v => v ? `$${Math.round(v).toLocaleString()}` : '—';
  const emp = empList.find(e => e.name === empName) || {};
  const rec = getSalaryRecord(empName) || {};
  const role = effSalaryRole(emp, rec);
  const isPart = role === ROLE_PART;
  const rph = isPart ? 0 : hourlyRate(rec);
  const rows = [];

  if(isPart) {
    const wage = pf(rec.wage);
    const { totalH } = calcEmpHours(empName);
    const extraH = pf(rec.extraHours), holH = pf(rec.holidayHours);
    const roleBonus = pf(rec.roleBonus), sick = Math.abs(pf(rec.personalSickLeave));
    if(wage) rows.push(['時薪', `$${wage}/h`]);
    rows.push([`本薪（${totalH}h × $${wage}）`, fmt(Math.round(wage * totalH))]);
    if(extraH) rows.push([`其他工時（${extraH}h × $${wage}）`, fmt(Math.round(wage * extraH))]);
    if(holH) rows.push([`國假加給（${holH}h × $${wage}）`, fmt(Math.round(wage * holH))]);
    if(roleBonus) rows.push(['職務津貼', fmt(roleBonus)]);
    if(rec.nightMode && pf(rec.nightAllowance)) rows.push([SalaryCalc.nightLabel(rec), fmt(pf(rec.nightAllowance))]);
    if(pf(rec.annualLeaveEncash)) rows.push(['特休折現', fmt(pf(rec.annualLeaveEncash))]);
    if(pf(rec.compLeaveEncash)) rows.push(['補休折現', fmt(pf(rec.compLeaveEncash))]);
    if(sick) rows.push(['病假扣款', `<span class="cost-br-val deduct">-$${sick.toLocaleString()}</span>`]);
  } else {
    const isMgr = role === ROLE_MANAGER;
    const base = pf(rec.baseSalary), attend = pf(rec.fullAttendBonus);
    const mgmt = ['mgmtOps','mgmtQuality','mgmtKPI','mgmtAccount','mgmtLeader'].reduce((s,k)=>s+pf(rec[k]),0);
    const laborAllow = pf(rec.laborAllowance), perf = pf(rec.performance);
    const night = pf(rec.nightAllowance), roleBonus = pf(rec.roleBonus);
    const otherBonus = pf(rec.otherBonus), annualEncash = pf(rec.annualLeaveEncash), compEncash = pf(rec.compLeaveEncash);
    const hasCustomOt = rec.customOtEnabled === true;
    const otRate = hasCustomOt ? pf(rec.customOtRate) : Math.ceil(rph);
    const otMult = hasCustomOt ? (rec.customOtX134 !== false ? 1.34 : 1) : 1.34;
    const wdOt = Math.ceil(otRate * otMult * pf(rec.otHours));
    const restOt = pf(rec.restDayOtPay), holOt = pf(rec.holidayOtPay);
    const supH = calcHourlySupportHours(empName), supRate = pf(rec.hourlySupportRate);
    const supAmt = Math.round(supH * supRate);
    const lateDeduct = Math.round(rph / 60 * pf(rec.lateMinutes));
    const sick = Math.abs(pf(rec.personalSickLeave));

    if(base) rows.push(['底薪', fmt(base)]);
    if(attend) rows.push(['全勤獎金', fmt(attend)]);
    if(mgmt) rows.push([isMgr ? '管理責任獎金' : '管理類獎金', fmt(mgmt)]);
    if(roleBonus) rows.push(['職務津貼', fmt(roleBonus)]);
    if(laborAllow) rows.push(['勞工保險補貼', fmt(laborAllow)]);
    if(perf) rows.push(['表現獎金', fmt(perf)]);
    if(night) rows.push([SalaryCalc.nightLabel(rec), fmt(night)]);
    if(otherBonus) rows.push(['其他獎金', fmt(otherBonus)]);
    if(annualEncash) rows.push(['年假折現', fmt(annualEncash)]);
    if(compEncash) rows.push(['補休折現', fmt(compEncash)]);
    if(wdOt) rows.push([`平日加班費（${pf(rec.otHours)}h）`, fmt(wdOt)]);
    if(restOt) rows.push(['休息日加班費', fmt(restOt)]);
    if(holOt) rows.push(['國假加班費', fmt(holOt)]);
    if(supAmt) rows.push([`時薪支援（${supH}h × $${supRate}）`, fmt(supAmt)]);
    if(lateDeduct) rows.push(['遲到扣款', `<span class="cost-br-val deduct">-$${lateDeduct.toLocaleString()}</span>`]);
    if(sick) rows.push(['病假扣款', `<span class="cost-br-val deduct">-$${sick.toLocaleString()}</span>`]);
  }

  return rows.map(([label, val]) =>
    `<div class="cost-br-row"><span class="cost-br-label">${label}</span><span class="cost-br-val">${val}</span></div>`
  ).join('');
}

async function openCostModal() {
  document.getElementById('costModalSub').textContent = `${currentStore} · ${getMonthLabel(currentMonth)}`;
  document.getElementById('costModalBody').innerHTML =
    `<div style="text-align:center;padding:30px;color:var(--text-muted);"><div style="width:32px;height:32px;border:3px solid #e2e8f0;border-top-color:var(--primary);border-radius:50%;animation:spin 0.8s linear infinite;margin:0 auto 12px;"></div>計算中...</div>`;
  openModal('costModal');
  await loadSupportRateOverrides();   // getSupportOut 會用到，必須先載入
  const supportOut = getSupportOut();
  const supportIn = getSupportIn();
  await fetchSupportInRates(supportIn);
  // ⚠️ 守歷史不可變：已發布月份的支援成本一律讀薪資發布當下凍結的 perfSnapshot，不即時重算。
  //    重算會被「日後的職稱異動／調薪」污染（2026-08-31：金玲轉正職後，7 月美德的含負擔總成本
  //    從 256,707 變成 246,318）。明細仍即時列出供對照，但合計以凍結值為準。
  let frozen = null;
  if(salaryData.status === 'published') {
    try {
      const snap = await window.db.collection('stores').doc(currentStore)
        .collection('perfSnapshot').doc(currentMonth).get();
      if(snap.exists) {
        const d = snap.data() || {};
        if(d.supportInCost != null || d.supportOutCost != null)
          frozen = { inCost: Number(d.supportInCost||0), outCost: Number(d.supportOutCost||0),
                     inHours: Number(d.supportInHours||0), outHours: Number(d.supportOutHours||0) };
      }
    } catch(e) {}
  }
  renderCostModal(supportOut, supportIn, frozen);
  fillCostLeave();
}

// 結算特補休（特休折現＋補休折現）：一次性的錢，跟每月薪資分開列，才看得出薪資漲跌的原因（使用者 2026-12-27）
const encashOf = rec => (parseFloat(rec && rec.annualLeaveEncash) || 0) + (parseFloat(rec && rec.compLeaveEncash) || 0);
/** 上月應發與結算；上月有人沒有金額快照就不比（不可用本月班表重算上月） */
function prevCostBase() {
  const rs = (prevSalaryData || []).filter(r => r && r.empName);
  if(!rs.length || rs.some(r => r.grossAmt == null)) return null;
  const enc = rs.reduce((s, r) => s + encashOf(r), 0);
  return { enc, pay: rs.reduce((s, r) => s + (parseFloat(r.grossAmt) || 0), 0) - enc };
}
/** 比上月多／少的原因：金額由 SalaryCalc.explainCost 拆，加總必等於應發差額 */
const costPrevMonth = () => { const [y, m] = currentMonth.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const costPrevList = () => (prevSalaryData || []).filter(r => r && r.empName).map(rec => ({ rec, role: rec.payAsPartTime ? ROLE_PART : rec.role, gross: rec.grossAmt }));
function costCurList(salRows) {
  const pub = salaryData.status === 'published';   // 已發布看當時的職稱，不看現在的
  return salRows.map(({ emp, gross, rec }) => ({ rec: { ...rec, empName: emp.name }, gross,
    role: pub && rec.role ? (rec.payAsPartTime ? ROLE_PART : rec.role) : effSalaryRole(emp, rec) }));
}
function costLeaveDays(list, sched, ym) {
  return list.filter(x => x.role !== ROLE_PART && !x.rec.ptm).reduce((t, x) => t + Object.entries(SalaryCalc.empDayStates(x.rec.empName, { scheduleData: sched }))
    .filter(([d, v]) => d.startsWith(ym) && (v === 'annual' || v === 'comp')).length, 0);
}
/** 發薪給本店的人當月總工時（含去別店支援），跟薪資同一群人才比得起來 */
const costTotalHours = (list, sched, ym) => Math.round(list.reduce((t, x) => t + SalaryCalc.calcEmpHours(x.rec.empName, { scheduleData: sched, currentMonth: ym }).totalH, 0));
function costWhyHtml(salRows) {
  const w = SalaryCalc.explainCost(costPrevList(), costCurList(salRows));
  const comma = v => Math.round(v).toLocaleString();
  const esc = t => String(t).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const diff = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}$${comma(Math.abs(v))}`, col = v => v > 0 ? '#c5221f' : '#137333';
  const h = v => Math.round(v * 10) / 10;
  const sub = { ptHours: `${h(w.hours.prev)} → ${h(w.hours.cur)} 小時`, ft: w.ft.prev !== w.ft.cur ? `${w.ft.prev} → ${w.ft.cur} 人` : '' };
  const line = (id, label, note, amt, who) => `<div onclick="toggleCostSection('${id}')" style="display:flex;align-items:center;padding:5px 0;cursor:pointer;">
      <span style="flex:1;">${label}${note ? `<span style="font-size:12px;color:var(--text-muted);margin-left:6px;">${note}</span>` : ''}</span><b style="color:${col(amt)};">${diff(amt)}</b><span id="arrow-${id}" style="margin-left:8px;color:var(--text-muted);">›</span></div>
    <div id="detail-${id}" style="display:none;font-size:12px;color:var(--text-muted);padding:0 0 6px 10px;line-height:1.7;">${who.slice().sort((a, b) => Math.abs(b.amt) - Math.abs(a.amt)).map(x => `${esc(getDisplayName(x.name))} ${diff(x.amt)}`).join('、')}</div>`;
  const rows = w.causes.map(c => line('why-' + c.key, c.label, sub[c.key], c.amt, c.who));
  const hol = ym => SalaryCalc.monthHolidays(ym, TW_HOLIDAYS).length;
  return `<div style="background:#f8fafc;border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:10px;font-size:13px;">
    <div style="display:flex;font-size:14px;font-weight:800;margin-bottom:4px;"><span style="flex:1;">應發比上月</span><span style="color:${col(w.diff)};">${diff(w.diff)}</span></div>
    ${rows.slice(0, 5).join('')}${rows.length > 5 ? `<details><summary style="cursor:pointer;padding:5px 0;color:var(--text-muted);">其他 ${rows.length - 5} 項</summary>${rows.slice(5).join('')}</details>` : ''}
    <div style="border-top:1px solid var(--border);margin-top:6px;padding-top:4px;">${w.er.diff ? line('why-er', '公司負擔勞健保', '', w.er.diff, w.er.who) : ''}
    <div style="display:flex;padding:5px 0;"><span style="flex:1;">總工時<span style="font-size:12px;color:var(--text-muted);margin-left:6px;">正職＋工讀</span></span><span id="costWhyHours">…</span></div>
    <div style="display:flex;padding:5px 0;"><span style="flex:1;">正職休特補休</span><span id="costWhyLeave">…</span></div>
    <div style="display:flex;padding:5px 0;"><span style="flex:1;">國定假日</span><span>${hol(currentMonth)} 天（上月 ${hol(costPrevMonth())} 天）</span></div></div></div>`;
}
/** 上月班表平常不載入，打開人事成本才讀（三店都要：有人去別店支援） */
async function fillCostLeave() {
  const el = document.getElementById('costWhyLeave'), elH = document.getElementById('costWhyHours'); if(!el || !elH) return;
  const store = currentStore, ym = currentMonth, pm = costPrevMonth(), stores = appConfig.stores || [store];
  const cur = costCurList(empList.map(emp => ({ emp, gross: 0, rec: getSalaryRecord(emp.name) || buildDefaultRecord(emp) }))), prev = costPrevList();
  const now = costLeaveDays(cur, scheduleData, ym), nowH = costTotalHours(cur, scheduleData, ym).toLocaleString();
  try {
    const sched = {};
    await Promise.all(SalaryCalc.monthWeeks(pm).map(async ws => {
      const ds = await Promise.all(stores.map(st => window.db.collection('stores').doc(st).collection('weeks').doc(ws).get()));
      sched[ws] = ds.flatMap((d, i) => d.exists ? (d.data().records || []).map(r => ({ ...r, _store: stores[i] })) : []);
    }));
    if(store !== currentStore || ym !== currentMonth) return;
    el.textContent = `${now} 天（上月 ${costLeaveDays(prev, sched, pm)} 天）`;
    elH.textContent = `${nowH} 小時（上月 ${costTotalHours(prev, sched, pm).toLocaleString()}）`;
  } catch(e) { el.textContent = `${now} 天`; elH.textContent = `${nowH} 小時`; }
}
function renderCostModal(supportOut, supportIn, frozen) {
  const pf = v => parseFloat(v||0);
  const comma = v => Math.round(pf(v)).toLocaleString();

  // 薪資合計
  const salRows = empList.map(emp => {
    const rec = getSalaryRecord(emp.name) || buildDefaultRecord(emp);
    return { emp, gross: calcGross(rec), enc: encashOf(rec), rec };
  });
  const totalSalary = salRows.reduce((s, r) => s + r.gross, 0);
  const totalEnc = salRows.reduce((s, r) => s + r.enc, 0), prevB = prevCostBase();
  const diff = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}$${comma(Math.abs(v))}`;

  // 被支援／支援別人合計：已發布月份用凍結值（frozen），草稿才即時加總
  const liveIn  = supportIn.reduce((s, r) => s + (r.cost||0), 0);
  const liveOut = supportOut.reduce((s, r) => s + (r.cost||0), 0);
  const totalIn  = frozen ? frozen.inCost  : liveIn;
  const totalOut = frozen ? frozen.outCost : liveOut;
  const driftIn  = frozen ? (liveIn  - frozen.inCost)  : 0;
  const driftOut = frozen ? (liveOut - frozen.outCost) : 0;

  // 公司負擔合計
  const erRows = empList.map(emp => {
    const rec = getSalaryRecord(emp.name) || buildDefaultRecord(emp);
    const laborEr  = pf(rec.laborEr||0);
    const healthEr = pf(rec.healthEr||0);
    const pensionEr= (rec.insuranceGrade != null)
      ? pf(rec.pensionEr||0)
      : (effSalaryRole(emp, rec)===ROLE_PART ? 0 : Math.round((pf(rec.baseSalary)+pf(rec.fullAttendBonus))*0.06));
    return { emp, laborEr, healthEr, pensionEr, total: laborEr + healthEr + pensionEr };
  });
  const totalEr = erRows.reduce((s, r) => s + r.total, 0);

  // 實際成本
  const actual = totalSalary + totalIn - totalOut;

  // 國定假日費用
  const holRows = empList.map(emp => {
    const rec = getSalaryRecord(emp.name) || {};
    const isPart = effSalaryRole(emp, rec) === ROLE_PART;
    const amt = isPart ? Math.round(pf(rec.wage)*pf(rec.holidayHours)) : pf(rec.holidayOtPay);
    return { emp, amt };
  }).filter(r => r.amt > 0);
  const totalHol = holRows.reduce((s, r) => s + r.amt, 0);

  const arrowEl = id => `<div style="color:var(--text-muted);font-size:16px;transition:transform 0.2s;" id="arrow-${id}">›</div>`;

  let html = '';
  if(prevB) html += costWhyHtml(salRows);

  // ── 薪資合計 ──
  html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('sal')">
    <div class="cost-header-title">💼 本月薪資合計${totalEnc ? '<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">不含結算特補休</span>' : ''}</div>
    <div class="cost-header-amount">$${comma(totalSalary - totalEnc)}</div>${arrowEl('sal')}</div>
    <div id="detail-sal" style="display:none;" class="cost-detail-area">`;
  salRows.forEach(({ emp, gross, enc }) => {
    html += `<div class="cost-emp-row" onclick="toggleCostSection('emp-${emp.name}')">
      <div class="cost-emp-name">${getDisplayName(emp.name)}<span class="cost-emp-role-tag">${emp.role||''}</span></div>
      <div class="cost-emp-amount">$${comma(gross - enc)}</div>${arrowEl('emp-' + emp.name)}</div>
      <div id="detail-emp-${emp.name}" style="display:none;" class="cost-emp-breakdown">
        ${_renderSalaryBreakdown(emp.name)}
        <div class="cost-br-row" style="border-top:1.5px solid var(--border);margin-top:4px;padding-top:8px;">
          <span class="cost-br-label" style="color:var(--text);font-weight:800;">應發合計</span>
          <span style="font-weight:900;color:var(--primary);">$${comma(gross)}</span>
        </div>${enc ? `<div style="font-size:12px;color:var(--text-muted);text-align:right;">含結算特補休 $${comma(enc)}（另列在下面）</div>` : ''}
      </div>`;
  });
  html += `</div></div>`;

  // ── 結算特補休 ──
  if(totalEnc) {
    html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('enc')">
      <div class="cost-header-title">🧾 結算特補休<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">沒休完折發，不是每月都有</span></div>
      <div class="cost-header-amount">$${comma(totalEnc)}</div>${arrowEl('enc')}</div>
      <div id="detail-enc" style="display:none;" class="cost-detail-area">` + salRows.filter(r => r.enc).map(({ emp, enc, rec }) => {
        const a = pf(rec.annualLeaveEncash), c = pf(rec.compLeaveEncash);
        return `<div class="cost-holiday-row"><span style="flex:1;font-weight:700;">${getDisplayName(emp.name)}<span class="cost-emp-role-tag">${emp.role||''}</span></span>
          <span style="font-size:12px;color:var(--text-muted);margin-right:12px;">${[a ? `特休 $${comma(a)}` : '', c ? `補休 $${comma(c)}` : ''].filter(Boolean).join('＋')}</span>
          <span style="font-weight:800;">$${comma(enc)}</span></div>`;
      }).join('') + `</div></div>`;
  }

  // ── 公司負擔 ──
  html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('er')">
    <div class="cost-header-title">🏢 公司負擔合計<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">勞保＋健保＋勞退</span></div>
    <div class="cost-header-amount">$${comma(totalEr)}</div>${arrowEl('er')}</div>
    <div id="detail-er" style="display:none;" class="cost-detail-area">`;
  erRows.filter(r => r.total > 0).forEach(({ emp, laborEr, healthEr, pensionEr, total }) => {
    html += `<div class="cost-emp-row" onclick="toggleCostSection('er-${emp.name}')">
      <div class="cost-emp-name">${getDisplayName(emp.name)}<span class="cost-emp-role-tag">${emp.role||''}</span></div>
      <div class="cost-emp-amount">$${comma(total)}</div>${arrowEl('er-' + emp.name)}</div>
      <div id="detail-er-${emp.name}" style="display:none;" class="cost-emp-breakdown">
        ${laborEr  > 0 ? `<div class="cost-br-row"><span class="cost-br-label">勞保（雇主端）</span><span>$${comma(laborEr)}</span></div>` : ''}
        ${healthEr > 0 ? `<div class="cost-br-row"><span class="cost-br-label">健保（雇主端）</span><span>$${comma(healthEr)}</span></div>` : ''}
        ${pensionEr> 0 ? `<div class="cost-br-row"><span class="cost-br-label">勞退提撥（6%）</span><span>$${comma(pensionEr)}</span></div>` : ''}
        <div class="cost-br-row" style="border-top:1.5px solid var(--border);margin-top:4px;padding-top:8px;">
          <span class="cost-br-label" style="color:var(--text);font-weight:800;">小計</span>
          <span style="font-weight:900;color:var(--primary);">$${comma(total)}</span>
        </div>
      </div>`;
  });
  if(!erRows.some(r => r.total > 0))
    html += `<div style="font-size:12px;color:var(--text-muted);padding:6px 0;">尚未設定投保級距</div>`;
  html += `</div></div>`;

  // ── 被支援費用 ──
  html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('sin')">
    <div class="cost-header-title">🔵 被支援費用<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">外店員工來本店</span></div>
    <div class="cost-header-amount pos">+$${comma(totalIn)}</div>${arrowEl('sin')}</div>
    <div id="detail-sin" style="display:none;" class="cost-detail-area">`;
  if(!supportIn.length) {
    html += `<div style="font-size:12px;color:var(--text-muted);padding:6px 0;">本月無外店員工來店支援記錄</div>`;
  } else {
    supportIn.forEach(s => {
      const badge = `<span class="cost-support-badge" style="background:${_costStoreColor(s.fromStore)};">${s.fromStore}</span>`;
      const ovrTag = s.isOverride ? `<span style="font-size:11px;font-weight:800;color:#c2410c;background:#fff7ed;border:1px solid #fed7aa;border-radius:4px;padding:1px 4px;margin-left:4px;">指定</span>` : '';
      const rateStr = (s.hrRate != null ? `$${Math.round(s.hrRate)}/h × ${s.hours}h${s.nightCost ? ` ＋夜班津貼 $${comma(s.nightCost)}` : ''} = <strong>$${comma(s.cost)}</strong>` : `${s.hours}h（時薪待確認）`) + ovrTag;
      html += `<div class="cost-support-row">${badge}<strong>${getDisplayName(s.empName)}</strong><span style="color:var(--text-muted);font-size:11px;margin-left:4px;">${s.role}</span>　${s.date}　${rateStr}</div>`;
    });
    if(supportIn.some(s => s.cost == null))
      html += `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">⚠️ 部分時薪無法取得（外店薪資讀取權限不足，或該月薪資紀錄缺底薪／時薪）</div>`;
    if(frozen && driftIn)
      html += `<div style="font-size:11px;color:#c2410c;margin-top:4px;">🔒 合計採發布當下的凍結值 $${comma(frozen.inCost)}；以現在的員工資料重算會是 $${comma(liveIn)}（差 ${driftIn>0?'+':''}${comma(driftIn)}，多半是事後職稱異動／調薪造成，不影響已發布數字）</div>`;
  }
  html += `</div></div>`;

  // ── 支援別人 ──
  html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('sout')">
    <div class="cost-header-title">🟢 支援別人（成本轉出）<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">本店員工去外店</span></div>
    <div class="cost-header-amount neg">-$${comma(totalOut)}</div>${arrowEl('sout')}</div>
    <div id="detail-sout" style="display:none;" class="cost-detail-area">`;
  if(!supportOut.length) {
    html += `<div style="font-size:12px;color:var(--text-muted);padding:6px 0;">本月無本店員工外出支援記錄</div>`;
  } else {
    supportOut.forEach(s => {
      const badge = `<span class="cost-support-badge" style="background:${_costStoreColor(s.targetStore)};">${s.targetStore}</span>`;
      const ovrTag = s.isOverride ? `<span style="font-size:11px;font-weight:800;color:#c2410c;background:#fff7ed;border:1px solid #fed7aa;border-radius:4px;padding:1px 4px;margin-left:4px;">指定</span>` : '';
      const rateStr = (s.hrRate != null ? `$${Math.round(s.hrRate)}/h × ${s.hours}h${s.nightCost ? ` ＋夜班津貼 $${comma(s.nightCost)}` : ''} = <strong>$${comma(s.cost)}</strong>` : `${s.hours}h（時薪待確認）`) + ovrTag;
      html += `<div class="cost-support-row"><strong>${getDisplayName(s.empName)}</strong><span style="color:var(--text-muted);font-size:11px;margin-left:4px;">${s.role}</span> → ${badge}　${s.date}　${rateStr}</div>`;
    });
    if(supportOut.some(s => s.cost == null))
      html += `<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">⚠️ 部分時薪無法取得（該月薪資紀錄缺底薪／時薪）</div>`;
    if(frozen && driftOut)
      html += `<div style="font-size:11px;color:#c2410c;margin-top:4px;">🔒 合計採發布當下的凍結值 $${comma(frozen.outCost)}；以現在的員工資料重算會是 $${comma(liveOut)}（差 ${driftOut>0?'+':''}${comma(driftOut)}）</div>`;
  }
  html += `</div></div>`;

  // ── 實際成本 ──
  html += `<div class="cost-total-box">
    <div class="cost-total-label">實際人事成本</div>
    <div class="cost-total-amount">$${comma(actual)}</div>
  </div>
  <div class="cost-total-box" style="background:#f0fdf4;border-color:#86efac;margin-top:8px;">
    <div class="cost-total-label" style="color:#166534;">含公司負擔總成本</div>
    <div class="cost-total-amount" style="color:#166534;">$${comma(actual + totalEr)}</div>
  </div>`;

  // ── 國定假日費用 ──
  html += `<div class="cost-section"><div class="cost-header-row" onclick="toggleCostSection('hol')">
    <div class="cost-header-title">🏖️ 國定假日費用<span style="font-size:11px;font-weight:600;color:var(--text-muted);margin-left:6px;">已含於薪資合計</span></div>
    <div class="cost-header-amount">$${comma(totalHol)}</div>${arrowEl('hol')}</div>
    <div id="detail-hol" style="display:none;" class="cost-detail-area">`;
  if(!holRows.length) {
    html += `<div style="font-size:12px;color:var(--text-muted);padding:6px 0;">本月無國定假日費用</div>`;
  } else {
    holRows.forEach(r => {
      const rec = getSalaryRecord(r.emp.name)||{};
      const isPart = effSalaryRole(r.emp, rec) === ROLE_PART;
      const note = isPart ? `${pf(rec.holidayHours)}h × $${pf(rec.wage)}` : '假日加班費';
      html += `<div class="cost-holiday-row">
        <span style="flex:1;font-weight:700;">${getDisplayName(r.emp.name)}<span class="cost-emp-role-tag">${r.emp.role||''}</span></span>
        <span style="font-size:12px;color:var(--text-muted);margin-right:12px;">${note}</span>
        <span style="font-weight:800;">$${comma(r.amt)}</span>
      </div>`;
    });
  }
  html += `</div></div>`;

  document.getElementById('costModalBody').innerHTML = html;
}

function toggleCostSection(id) {
  const detail = document.getElementById('detail-' + id);
  const arrow = document.getElementById('arrow-' + id);
  if(!detail) return;
  const open = detail.style.display === 'none';
  detail.style.display = open ? 'block' : 'none';
  if(arrow) { arrow.textContent = open ? '⌄' : '›'; arrow.style.transform = open ? 'rotate(90deg)' : ''; }
}


// ===== 部分工時月薪設定（加盟主／admin）=====
function ptmRowHtml(r) {
  return `<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px;">
      <input type="month" class="salary-input ptm-from" value="${r.from||''}" style="width:150px;"> 起
      <input type="number" class="salary-input ptm-amt" value="${r.amount||''}" placeholder="月薪" style="width:110px;"> 元
      <button class="btn-sm" type="button" onclick="this.parentElement.remove()">刪</button></div>`;
}
function addPtmRow() { document.getElementById('ptmRows').insertAdjacentHTML('beforeend', ptmRowHtml({ from: '', amount: '' })); }
// 存在員工主檔 employees/{名字}.ptMonthly：約定天數＋各生效月份的月薪。
// 草稿月份會跟著改；已發布的月份是快照，不受影響（歷史不可變）。
function openPtmSetting(empName) {
  const emp = empList.find(e => e.name === empName); if(!emp) return;
  const cfg = emp.ptMonthly || { agreedDays: 15, monthly: [{ from: currentMonth, amount: 0 }] };
  const rows = (cfg.monthly || []).slice().sort((a, b) => a.from.localeCompare(b.from));
  const rowHtml = ptmRowHtml;
  const box = document.createElement('div');
  box.id = 'ptmSettingOverlay';
  box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px;';
  box.innerHTML = `<div style="background:#fff;border-radius:12px;max-width:460px;width:100%;padding:18px;max-height:90vh;overflow:auto;">
    <h3 style="margin:0 0 6px;">部分工時月薪：${getDisplayName(empName)}</h3>
    <p style="font-size:13px;color:#64748b;margin:0 0 12px;">照勞動契約填。日薪＝月薪÷約定天數、時薪＝日薪÷8；多上一天加一日薪、少一天扣一日薪。已發布的月份不會改。</p>
    <label style="display:block;margin-bottom:10px;">每月約定天數 <input type="number" id="ptmAgreed" class="salary-input" value="${cfg.agreedDays||15}" min="1" max="31" style="width:80px;"> 天（每天 8 小時）</label>
    <div style="font-weight:700;margin-bottom:6px;">月薪（可以先填好之後的調薪）</div>
    <div id="ptmRows">${rows.map(rowHtml).join('')}</div>
    <button class="btn-sm" type="button" onclick="addPtmRow()">加一筆調薪</button>
    <div id="ptmErr" style="color:#d93025;font-size:13px;margin-top:8px;"></div>
    <div style="display:flex;gap:8px;justify-content:space-between;margin-top:16px;">
      ${emp.ptMonthly ? `<button class="btn-sm" type="button" style="color:#d93025;" onclick="savePtmSetting('${empName}', true)">取消部分工時月薪（回到時薪）</button>` : '<span></span>'}
      <span><button class="btn-sm" type="button" onclick="document.getElementById('ptmSettingOverlay').remove()">先不要</button>
      <button class="btn-sm primary" type="button" onclick="savePtmSetting('${empName}', false)">儲存</button></span>
    </div></div>`;
  document.getElementById('ptmSettingOverlay')?.remove();
  document.body.appendChild(box);
}

async function savePtmSetting(empName, remove) {
  const emp = empList.find(e => e.name === empName); if(!emp) return;
  const err = document.getElementById('ptmErr');
  let value = null;
  if(!remove) {
    const agreed = parseInt(document.getElementById('ptmAgreed').value);
    const monthly = [...document.querySelectorAll('#ptmRows > div')].map(d => ({
      from: d.querySelector('.ptm-from').value, amount: Math.round(parseFloat(d.querySelector('.ptm-amt').value) || 0) }))
      .filter(r => r.from || r.amount);
    if(!(agreed >= 1 && agreed <= 31)) { err.textContent = '約定天數要在 1～31 天之間'; return; }
    if(!monthly.length || monthly.some(r => !/^\d{4}-\d{2}$/.test(r.from) || !(r.amount > 0))) { err.textContent = '每一筆月薪都要有生效月份和金額'; return; }
    if(new Set(monthly.map(r => r.from)).size !== monthly.length) { err.textContent = '同一個月份不能填兩筆'; return; }
    monthly.sort((a, b) => a.from.localeCompare(b.from));
    value = { agreedDays: agreed, monthly };
  }
  try {
    const ref = window.db.collection('stores').doc(currentStore).collection('employees').doc(empName);
    await ref.update({ ptMonthly: value ? value : firebase.firestore.FieldValue.delete() });
    if(value) emp.ptMonthly = value; else delete emp.ptMonthly;
    document.getElementById('ptmSettingOverlay')?.remove();
    const rec = getSalaryRecord(empName);
    if(rec && salaryData.status !== 'published') {
      if(value) rec.ptm = ptmFromEmp(emp, rec.ptm); else { delete rec.ptm; rec.insExtraDeduct = 0; }
      syncInsExtra(rec);
      _rerenderModal(empName, rec);
      triggerAutoSave();
    }
    showToast(value ? '已儲存部分工時月薪設定' : '已改回時薪計算');
  } catch(e) {
    err.textContent = '沒有存成功：' + (e.message || e.code || e);
  }
}
