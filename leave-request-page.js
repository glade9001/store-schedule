// ===== 全域狀態 =====
let currentUser = null, appConfig = { stores:[], shifts:[] };
let currentStore = ''; // 目前選擇的門市（加盟主/admin 可切換）
const isMultiStore = () => ['owner','admin'].includes(currentUser?.permission);
let holidayMap = {};   // { 'YYYY-MM-DD': '節日名稱' }
let blockedDates = []; // ['YYYY-MM-DD', ...]
let isBlockMode = false; // 店長禁休模式
// ✅ 下週劃休手動開放設定
let leaveWindowCfg = { nextWeekOpen: false, closeDate: '', closeDateTime: '', openedBy: '' };

// ===== 內建假日資料 =====
// 國定假日：全專案唯一來源在 holidays.js（原本各頁一份拷貝、五份互相矛盾且全錯）
const BUILTIN_HOLIDAYS = builtinHolidaysByYear();
let currentTab = 'cal';
let viewYear = 0, viewMonth = 0; // 0-based month
let myRequests = []; // 本人所有申請
let storeRequests = []; // 本店所有申請（看名額）
let publishData = {}; // weekStr -> published bool
let annualBalance = 0; // 特休可用天數
let compBalance = 0;   // 補休可用天數（已生效）
let compExpected = []; // 國定假日上班、送出薪資時才發的補休 [日期]
let compPending = [];  // 還沒生效的國定假日補休 [{date, n}]
let weekReqCount = 0;  // 本週排休已申請天數（正職用）
let displayNameMap = {};

// 申請 Modal 狀態
let applyDate = '';    // YYYY-MM-DD
let applyType = 'off'; // off | annual | comp
let applyShift = 'full'; // full，或 morning／evening／night 用 + 連（可複選，2026-12-07）；判斷與文字見 shift-utils.js leaveParts*
let cancelTargetId = '';

// 設定值
const MAX_FULL_PER_DAY_SEATING = { full: 2, part: 1 }; // 預設，後面從 config 讀
let dailyLimits = { fullTime: 2, partTime: 1 };
let partTimeUnlimited = false;   // 工讀不受每日上限（由 config 覆寫）
let WEEKLY_OFF_LIMIT_FULL = 2;   // 正職排休每週上限（由 config 覆寫）
let quotaHardBlock = false;      // 每日上限強制擋（達上限即無法送出排休；特補休不受限）

// 目前選取日/假別是否應「強制擋」無法送出
// 特休=法定權利，永不硬擋(候補→協商)；補休=一般劃假(比照排休，硬擋看 config)；排休另受每週上限
// 每日名額一律「所有假別」一起計(特/補/排都佔一個人力名額)
function isApplyBlocked(){
  if(!applyDate) return false;
  if(applyType==='annual') return false; // 特休永不硬擋
  const alive = r => !['cancelled','unfulfilled'].includes(r.status);
  const full = isFullTime();
  if(!full && partTimeUnlimited && !quotaHardBlock) return false;
  // 每日強制擋(排休/補休，quotaHardBlock 時)——計入所有假別
  if(quotaHardBlock && !(!full && partTimeUnlimited)){
    const myLimit = dailyLimits[full ? 'fullTime' : 'partTime'];
    const usedDaily = storeRequests.filter(r=>r.date===applyDate && alive(r) && isFullTimeReq(r)===full).length;
    if(usedDaily >= myLimit) return true;
  }
  // 每週上限只擋排休(off)；特休/補休免週上限
  if(full && applyType==='off'){
    const used = weekReqCount[dateToWeekStr(applyDate)] || 0;
    if(used + 1 > WEEKLY_OFF_LIMIT_FULL) return true;
  }
  return false;
}
function syncSubmitBtn(){
  const b = document.getElementById('applyConfirmBtn'); if(!b) return;
  const bl = isApplyBlocked(); b.disabled = bl; b.style.opacity = bl ? '0.5' : '1';
}
// 劃休頁每日名額公告（強制擋時紅色警示）
function renderQuotaNotice(){
  let el = document.getElementById('quotaNotice');
  if(!el){
    el = document.createElement('div'); el.id='quotaNotice';
    const mc = document.getElementById('mainContent');
    if(mc && mc.parentNode) mc.parentNode.insertBefore(el, mc); else return;
  }
  const fullN = dailyLimits.fullTime ?? 2;
  const partTxt = partTimeUnlimited ? '不限' : `${dailyLimits.partTime ?? 1} 人`;
  const _open = lrNewestOpenSunday();
  const _rule = `<div style="margin:8px 12px 0;padding:10px 12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;font-size:13px;color:#166534;font-weight:600;line-height:1.6;">🗓️ 劃休開放未來 ${canSchedule() ? '8 週（店長以上；員工 4 週）' : '4 週'}：<b>每週一 16:00 開放新的一週</b>（目前開放到 ${fmtDate(_open)}）；每週的截止時間是前一週週一 23:59。</div>`;
  el.innerHTML = _rule + (quotaHardBlock
    ? `<div style="margin:8px 12px;padding:10px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:10px;font-size:13px;color:#b91c1c;font-weight:700;line-height:1.6;">⛔ 每日名額上限（強制）：正職 ${fullN} 人／天、工讀 ${partTxt}／天（特／補／排一起計）。<br>額滿後排休／補休<b>無法送出</b>；特休為法定權利仍可送出（候補→可請店長協商）。</div>`
    : `<div style="margin:8px 12px;padding:10px 12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;font-size:13px;color:#1d4ed8;font-weight:600;line-height:1.6;">📋 每日名額：正職 ${fullN} 人／天、工讀 ${partTxt}／天（特／補／排一起計）。額滿仍可送出（候補，先送先優先）。</div>`);
}

// ===== 禁休模式切換 =====
function toggleBlockMode() {
  isBlockMode = !isBlockMode;
  renderCalendar();
}

async function toggleBlockDate(dateStr) {
  const idx = blockedDates.indexOf(dateStr);
  if(idx !== -1) {
    blockedDates.splice(idx, 1);
    showToast(`✅ 已解除 ${fmtDateFull(dateStr)} 禁休`);
  } else {
    blockedDates.push(dateStr);
    showToast(`🚫 已設定 ${fmtDateFull(dateStr)} 全店禁休`);
  }
  await saveBlockedDates();
  renderCalBody();
}

// ===== 假日資料 =====
async function loadHolidays() {
  const now = new Date();
  const years = [now.getFullYear(), now.getFullYear()+1];
  holidayMap = {};
  for(const yr of years) {
    // 先用內建
    Object.assign(holidayMap, BUILTIN_HOLIDAYS[String(yr)] || {});
    // Firestore 有就覆蓋
    try {
      const snap = await window.db.collection('settings').doc('holidays').collection('years').doc(String(yr)).get();
      if(snap.exists && snap.data().dates) Object.assign(holidayMap, snap.data().dates);
    } catch(e) {}
  }
  // 12月提醒更新（只對加盟主以上）
  if(now.getMonth() === 11 && ['owner','admin'].includes(currentUser?.permission)) {
    const nextYr = now.getFullYear()+1;
    const hasNext = Object.keys(holidayMap).some(d=>d.startsWith(String(nextYr)));
    if(!hasNext) showToast(`⚠️ 請至 ☰ →「設定」→「國定假日設定」更新 ${nextYr} 年`);
  }
}

// ===== 禁休日期 =====
async function loadBlockedDates() {
  blockedDates = [];
  try {
    const snap = await window.db.collection('stores').doc(currentStore)
      .collection('config').doc('blockedDates').get();
    if(snap.exists && snap.data().dates) blockedDates = snap.data().dates;
  } catch(e) {}
}

// ===== 下週劃休開放設定 =====
// 劃休截止提醒：原本「截止前 2 天用 LINE 提醒」的勾選已移除（2026-09-22），改由首頁提醒統一通知

// ===== 店長代劃休（2026-09-22）=====
// 員工口頭／LINE 告知的休假，由店長在這裡代為登記：一樣進系統、照送出時間排順位，名單上標「店長代登」。
let lrProxyEmps = []; // [{name, part}] 本店在職員工（店長以上才讀）
async function lrLoadProxyEmps(){
  lrProxyEmps = [];
  if(!canSchedule()) return;
  const snap = await window.db.collection('stores').doc(currentStore).collection('employees').get().catch(()=>null);
  if(snap) snap.forEach(d=>{
    const e = d.data();
    if(d.id.startsWith('🆘') || empGone(e)) return;
    lrProxyEmps.push({ name: d.id, part: e.role === '工讀' || !!e.payAsPartTime });
  });
}
function lrApplyTarget(){
  const sel = document.getElementById('applyFor');
  return (canSchedule() && sel && sel.value) ? sel.value : currentUser.empName;
}

async function loadLeaveWindow() {
  leaveWindowCfg = { nextWeekOpen: false, closeDate: '', closeDateTime: '', openedBy: '' };
  try {
    const snap = await window.db.collection('stores').doc(currentStore)
      .collection('config').doc('leaveWindow').get();
    if(snap.exists) leaveWindowCfg = { ...leaveWindowCfg, ...snap.data() };
  } catch(e) {}
}

async function saveLeaveWindow(open, closeDate, closeTime) {
  const today_ = today();
  const closeDateTime = (closeDate && closeTime) ? `${closeDate}T${closeTime}` : (closeDate ? `${closeDate}T23:59` : '');
  leaveWindowCfg = {
    nextWeekOpen: open,
    closeDate: closeDate || '',
    closeDateTime,
    openedBy: currentUser.empName || '',
    updatedAt: today_
  };
  await window.db.collection('stores').doc(currentStore)
    .collection('config').doc('leaveWindow').set(leaveWindowCfg);
}

async function saveBlockedDates() {
  try {
    await window.db.collection('stores').doc(currentStore)
      .collection('config').doc('blockedDates').set({ dates: blockedDates });
  } catch(e) { showToast('❌ 儲存失敗：'+e.message); }
}

// ===== 門市切換（加盟主/admin）=====
async function switchStoreTab(store) {
  if(currentStore === store) return;
  currentStore = store;
  // 更新 bar 高亮
  document.querySelectorAll('.store-tab-btn').forEach(b =>
    b.classList.toggle('active', b.textContent === store)
  );
  // 重新讀 displayName
  displayNameMap = {};
  await lrLoadProxyEmps();
  const accSnap = await window.db.collection('users').where('store','==',store).get().catch(()=>null);
  if(accSnap) accSnap.forEach(d=>{ const a=d.data(); if(a.empName&&a.displayName) displayNameMap[a.empName]=a.displayName; });
  // 重新讀門市 config（每日上限）
  try {
    const cfgSnap = await window.db.collection('stores').doc(store).collection('config').doc('shifts').get();
    if(cfgSnap.exists && cfgSnap.data().leaveQuota){
      dailyLimits.fullTime = cfgSnap.data().leaveQuota.fullTime ?? 2;
      dailyLimits.partTime = cfgSnap.data().leaveQuota.partTime ?? 1;
    }
  } catch(e) {}
  // 重新讀禁休資料和申請資料
  await Promise.all([loadBlockedDates(), loadLeaveWindow()]);
  await loadRequests();
  renderTab();
}

// ===== 工具函式 =====
function showLoading(m){ const o=document.getElementById('loadingOverlay'); o.classList.remove('hidden'); o.style.display='flex'; o.querySelector('div+div').textContent=m||'載入中...'; }
function hideLoading(){ document.getElementById('loadingOverlay').classList.add('hidden'); setTimeout(()=>{ document.getElementById('loadingOverlay').style.display='none'; },400); }
function showToast(m){ const t=document.getElementById('toast'); t.textContent=m; t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),2500); }
function openModal(id){ document.getElementById(id).classList.add('active'); }
function closeModal(id){ document.getElementById(id).classList.remove('active'); }
function today(){ return lvLocalYmd(); } // leave-rules.js
function fmtDate(s){ if(!s)return '--'; const[y,m,d]=s.split('-'); return `${parseInt(m)}/${parseInt(d)}`; }
function fmtDateFull(s){ if(!s)return '--'; const[y,m,d]=s.split('-'); return `${y}年${parseInt(m)}月${parseInt(d)}日`; }
function getDN(n){ return displayNameMap[n]||n; }
// 以工讀採計的特例（店長但以工讀時薪計，劃休規則走工讀）— 規則寫死
const PAY_AS_PART_NAMES = ['楷岳'];
function isFullTime(){
  if(PAY_AS_PART_NAMES.includes(currentUser?.empName)) return false;
  return !((currentUser?.role||'').includes('工讀'));
}
function canSchedule(){ return ['manager','owner','admin'].includes(currentUser?.permission); }


// ===== 週次工具 =====
function dateToWeekStr(dateStr){
  const d = new Date(dateStr + 'T00:00:00');
  // ISO 8601：週四所在年份為該週年份
  const tmp = new Date(d);
  tmp.setDate(tmp.getDate() + 3 - ((tmp.getDay() + 6) % 7));
  const year = tmp.getFullYear();
  const jan4 = new Date(year, 0, 4);
  const weekNum = 1 + Math.round(
    ((tmp - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7
  );
  return `${year}-W${String(weekNum).padStart(2,'0')}`;
}

// 目標週的申請截止日（前一週的週一）
function getDeadlineForWeek(weekStr){
  const [yr, wk] = weekStr.split('-W').map(Number);
  const d = new Date(yr, 0, 1);
  const day = d.getDay();
  d.setDate(d.getDate() + (wk-1)*7);
  const offset = day <= 4 ? 1 - day : 8 - day;
  const weekMon = new Date(yr, d.getMonth(), d.getDate() + offset);
  // 前一週週一 = weekMon - 7天
  const deadline = new Date(weekMon);
  deadline.setDate(weekMon.getDate() - 7);
  deadline.setHours(23, 59, 59, 0);
  return deadline;
}

// ===== 開放範圍（使用者 2026-09-22）=====
// 只開放未來 4 週（店長以上 8 週）：每週一 16:00 開放新的一週（週一 16:00 後最新開放到「本週＋5 週」那週，之前到「＋4 週」）。
// 各週截止仍是前一週週一 23:59（getDeadlineForWeek），所以平常同時開放的剛好是 4 週。
function lrYmd(d){ return lvLocalYmd(d); } // leave-rules.js
function lrNewestOpenSunday(){
  const now = new Date();
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  mon.setDate(mon.getDate() - ((mon.getDay()+6)%7));
  const openAt = new Date(mon); openAt.setHours(16,0,0,0);
  // 店長以上開放 8 週（使用者 2026-09-22），員工 4 週
  const extra = canSchedule() ? 28 : 0;
  const sun = new Date(mon); sun.setDate(mon.getDate() + (now >= openAt ? 35 : 28) + extra + 6);
  return lrYmd(sun);
}
function isNotYetOpen(dateStr){ return dateStr > lrNewestOpenSunday(); }

// 還沒到職的日子不能劃休（使用者 2026-11-01）；店長以上要幫別人代劃，不套用自己的到職日
function isBeforeStart(dateStr){ return !canSchedule() && !!lrStartDate && dateStr < lrStartDate; }

function isDateLocked(dateStr){
  if(isNotYetOpen(dateStr)) return true; // 還沒開放
  if(isBeforeStart(dateStr)) return true;
  const weekStr = dateToWeekStr(dateStr);
  const deadline = getDeadlineForWeek(weekStr);
  const locked = new Date() > deadline;
  if(!locked) return false; // 正常截止期內，不鎖

  // ✅ 手動開放：若此日屬於「下週」且開放設定有效，則不鎖
  if(leaveWindowCfg.nextWeekOpen) {
    const nextWeekStr = getNextWeekString();
    const closeDateTime = leaveWindowCfg.closeDateTime || (leaveWindowCfg.closeDate ? leaveWindowCfg.closeDate + 'T23:59' : '');
    const nowStr = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16); // YYYY-MM-DDTHH:mm
    if(weekStr === nextWeekStr && (!closeDateTime || nowStr <= closeDateTime)) {
      return false;
    }
  }
  return true;
}

// 取下週 ISO week string（第二週）
function getNextWeekString(){
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return dateToWeekStr(lrYmd(d)); // 本機日期：toISOString 在台灣 0～8 點會是前一天（週一凌晨會算成本週）
}

// 取下下週 ISO week string（第三週）
function getWeekAfterNext(){
  const d = new Date();
  d.setDate(d.getDate() + 14);
  return dateToWeekStr(lrYmd(d));
}

// 取該 ISO week 的 M/D 字串陣列（週一～週日）
function getWeekDatesFromStr(weekStr) {
  const [yr, wk] = weekStr.split('-W').map(Number);
  const jan4 = new Date(yr, 0, 4);
  const firstMon = new Date(jan4);
  firstMon.setDate(jan4.getDate() - ((jan4.getDay()+6)%7));
  const weekStart = new Date(firstMon);
  weekStart.setDate(firstMon.getDate() + (wk-1)*7);
  const result = [];
  for(let i=0;i<7;i++){
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate()+i);
    result.push(`${d.getMonth()+1}/${d.getDate()}`);
  }
  return result;
}

// ===== 下週劃休開放 Modal =====
function openLeaveWindowModal() {
  const nextWeekStr = getNextWeekString();
  const nwDates = getWeekDatesFromStr(nextWeekStr);
  const nowStr3 = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);
  const cdtCheck2 = leaveWindowCfg.closeDateTime || (leaveWindowCfg.closeDate ? leaveWindowCfg.closeDate+'T23:59' : '');
  const isOpen = leaveWindowCfg.nextWeekOpen && (!cdtCheck2 || nowStr3 <= cdtCheck2);

  // 預設截止日：本週日
  let defaultClose = leaveWindowCfg.closeDate || '';
  let defaultTime  = leaveWindowCfg.closeDateTime ? leaveWindowCfg.closeDateTime.slice(11,16) : '23:59';
  if(!defaultClose) {
    const now = new Date();
    const dow = now.getDay() || 7;
    const thisSun = new Date(now);
    thisSun.setDate(now.getDate() + (7 - dow));
    defaultClose = lrYmd(thisSun);
  }

  const modal = document.createElement('div');
  modal.className = 'modal-overlay active';
  modal.id = 'leaveWindowModal';
  modal.onclick = (e) => { if(e.target===modal) modal.remove(); };
  modal.innerHTML = `
    <div class="modal-box">
      <div class="modal-handle"></div>
      <div class="modal-title">🗓️ 下週劃休開放設定</div>
      <div class="modal-sub">下週（${nwDates[0]}～${nwDates[6]}）</div>
      <div class="modal-body">
        <div style="background:${isOpen?'#e8f5e9':'#f8fafc'};border:1.5px solid ${isOpen?'#a5d6a7':'var(--border)'};border-radius:12px;padding:14px;margin-bottom:16px;">
          <div style="font-size:13px;font-weight:800;margin-bottom:4px;">目前狀態</div>
          <div style="font-size:13px;color:${isOpen?'#2e7d32':'var(--text-muted)'};">
            ${isOpen
              ? `🟢 開放中，截止：${leaveWindowCfg.closeDate} ${defaultTime}`
              : '🔴 尚未開放'}
          </div>
        </div>

        <div class="form-field">
          <label>劃休截止日</label>
          <input type="date" id="lwCloseDate" value="${defaultClose}"
            min="${today()}"
            style="width:100%;padding:11px 13px;border:1.5px solid var(--border);border-radius:10px;font-size:14px;background:#f8fafc;">
        </div>

        <div class="form-field">
          <label>截止時間</label>
          <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
            ${['08:00','12:00','18:00','23:59'].map(t =>
              `<button onclick="setCloseTime('${t}')" id="timeBtn_${t.replace(':','')}"
                style="padding:10px 4px;border:1.5px solid ${defaultTime===t?'var(--primary)':'var(--border)'};
                border-radius:10px;background:${defaultTime===t?'#e8f0fe':'white'};
                font-size:13px;font-weight:700;cursor:pointer;color:${defaultTime===t?'var(--primary)':'var(--text)'};">
                ${t}
              </button>`
            ).join('')}
          </div>
          <input type="time" id="lwCloseTime" value="${defaultTime}"
            style="width:100%;padding:11px 13px;border:1.5px solid var(--border);border-radius:10px;font-size:14px;background:#f8fafc;margin-top:8px;"
            oninput="syncTimeBtns(this.value)">
          <div style="font-size:12px;color:var(--text-muted);margin-top:4px;">員工可在此時間前提交申請</div>
        </div>

        <button onclick="confirmOpenLeaveWindow()" class="modal-action" style="background:var(--accent);">
          ✅ 開放下週劃休
        </button>
        ${isOpen ? `<button onclick="confirmCloseLeaveWindow()" class="modal-action" style="background:var(--danger);margin-top:8px;">
          🔴 立即關閉劃休
        </button>` : ''}
        <button class="modal-cancel" onclick="document.getElementById('leaveWindowModal').remove()">取消</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
}

function setCloseTime(t) {
  document.getElementById('lwCloseTime').value = t;
  syncTimeBtns(t);
}
function syncTimeBtns(val) {
  ['08:00','12:00','18:00','23:59'].forEach(t => {
    const btn = document.getElementById('timeBtn_'+t.replace(':',''));
    if(!btn) return;
    const active = val === t;
    btn.style.borderColor = active ? 'var(--primary)' : 'var(--border)';
    btn.style.background  = active ? '#e8f0fe' : 'white';
    btn.style.color       = active ? 'var(--primary)' : 'var(--text)';
  });
}

async function confirmOpenLeaveWindow() {
  const closeDate = document.getElementById('lwCloseDate').value;
  const closeTime = document.getElementById('lwCloseTime').value || '23:59';
  if(!closeDate) { showToast('⚠️ 請選擇截止日'); return; }
  try {
    await saveLeaveWindow(true, closeDate, closeTime);
    document.getElementById('leaveWindowModal')?.remove();
    showToast(`✅ 下週劃休已開放，截止 ${closeDate} ${closeTime}`);
    renderCalendar();
  } catch(e) { showToast('❌ 儲存失敗：'+e.message); }
}

async function confirmCloseLeaveWindow() {
  if(!(await uiConfirm('確定立即關閉下週劃休申請？'))) return;
  try {
    await saveLeaveWindow(false, '');
    document.getElementById('leaveWindowModal')?.remove();
    showToast('✅ 已關閉劃休申請');
    renderCalendar();
  } catch(e) { showToast('❌ 儲存失敗：'+e.message); }
}
function getAllowedMonthRange(){
  const now = new Date();
  const curY = now.getFullYear(), curM = now.getMonth();
  // 下個月
  let nextM = curM + 1, nextY = curY;
  if(nextM > 11){ nextM = 0; nextY++; }
  // 下下個月（只有店長以上）
  let nnM = nextM + 1, nnY = nextY;
  if(nnM > 11){ nnM = 0; nnY++; }

  const min = { year: curY, month: curM }; // 最早可申請月份：當月
  // 員工：看到開放範圍的最後一個月；店長：當月 + 下月 + 下下月（可預先查看）
  const open = lrNewestOpenSunday();
  const oY = +open.slice(0,4), oM = +open.slice(5,7) - 1;
  // 店長以上：下下月與開放範圍取較遠的那個（8 週可能跨到第三個月）
  const max = canSchedule()
    ? ((oY > nnY || (oY === nnY && oM > nnM)) ? { year: oY, month: oM } : { year: nnY, month: nnM })
    : { year: oY, month: oM };
  return { min, max };
}

// ===== 初始化 =====
window.onload = async () => {
  showLoading('驗證登入狀態...');
  const saved = localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser');
  if(!saved){ window.location.replace('home.html'); return; }
  try{ currentUser = JSON.parse(saved); } catch(e){ window.location.replace('home.html'); return; }
  if(currentUser && currentUser.resigned){ window.location.replace('my-salary.html'); return; }

  const _fbAuth = await new Promise(r => { const u = firebase.auth().onAuthStateChanged(fb => { u(); r(fb); }); });
  if (!_fbAuth) { localStorage.removeItem('currentUser'); sessionStorage.removeItem('currentUser'); window.location.replace('home.html'); return; }

  document.getElementById('headerEmp').textContent = currentUser.displayName || currentUser.empName || '--';
  currentStore = currentUser.store || appConfig.stores?.[0] || '';

  showLoading('載入設定...');
  try{
    const cached = localStorage.getItem('appConfig');
    if(cached) try{ appConfig = JSON.parse(cached); }catch(e){}
    try{
      const snap = await Promise.race([
        window.db.collection('settings').doc('globalConfig').get(),
        new Promise((_,rej)=>setTimeout(()=>rej(new Error('timeout')),5000))
      ]);
      if(snap.exists){
        appConfig = snap.data();
        localStorage.setItem('appConfig', JSON.stringify(appConfig));
      }
    }catch(e){}

    // 讀取假日資料（Firestore 優先，否則用內建）
    await loadHolidays();
    // 讀取禁休日期 + 下週開放設定 + 個人劃休提醒偏好
    await Promise.all([loadBlockedDates(), loadLeaveWindow()]);

    // 加盟主/admin：建立門市切換 bar
    if(isMultiStore()) {
      const bar = document.getElementById('storeBar');
      bar.style.display = 'flex';
      bar.innerHTML = (appConfig.stores||[]).map(s =>
        `<button class="store-tab-btn ${s===currentStore?'active':''}" onclick="switchStoreTab('${s}')">${s}</button>`
      ).join('');
    }

    // 讀取每日上限設定（從門市 config/shifts 文件）
    try {
      const cfgSnap = await window.db.collection('stores').doc(currentStore).collection('config').doc('shifts').get();
      if(cfgSnap.exists && cfgSnap.data().leaveQuota){
        const lq = cfgSnap.data().leaveQuota;
        dailyLimits.fullTime = lq.fullTime ?? 2;
        dailyLimits.partTime = lq.partTime ?? 1;
        partTimeUnlimited = lq.partTimeUnlimited === true;
        if(lq.weeklyFull != null) WEEKLY_OFF_LIMIT_FULL = lq.weeklyFull;
        quotaHardBlock = lq.hardBlock === true;
      }
      renderQuotaNotice();
    } catch(e) {}

    // 讀取顯示名稱
    await lrLoadProxyEmps();
    const accSnap = await window.db.collection('users').where('store','==',currentStore).get().catch(()=>null);
    if(accSnap) accSnap.forEach(d=>{ const a=d.data(); if(a.empName&&a.displayName) displayNameMap[a.empName]=a.displayName; });

    // 讀取餘額
    await loadBalance();

    // 預設顯示當月
    const { min } = getAllowedMonthRange();
    viewYear = min.year;
    viewMonth = min.month;

    // 讀取申請資料
    await loadRequests();

    await lrCheckMissClock();
    const meDoc = await window.db.collection('stores').doc(currentStore).collection('employees').doc(currentUser.empName || '-').get().catch(()=>null);
    lrStartDate = (meDoc && meDoc.exists && meDoc.data().startDate) || '';

    document.getElementById('appShell').classList.add('active');
    renderTab();
    hideLoading();
    lrShowMissNotice();
  }catch(e){ hideLoading(); await uiAlert('載入失敗：'+e.message); }
};

// ===== 缺卡未補：滿 5 天提醒、滿 7 天擋劃休（使用者 2026-11-01，全假別；只算當月、已送出補登不算）=====
// 店長以上要用這頁審核，不擋整頁，只擋自己送出（代劃休不擋）。讀不到資料就不擋：不能因為網路問題讓人不能劃休。
const LR_MISS_WARN = 5, LR_MISS_BLOCK = 7;
let lrMissDays = 0, lrStartDate = '';
async function lrCheckMissClock(){
  const me = currentUser.empName; if(!me) return;
  const stores = (appConfig.stores||[]).filter(s=>s!=='人力支援');
  const read = async () => {
    const recs=[], reqs=[];
    await Promise.all(stores.map(async st=>{
      const ref=window.db.collection('stores').doc(st);
      const [a,r]=await Promise.all([
        ref.collection('attendance').where('empName','==',me).get(),
        ref.collection('attendanceRequests').where('empName','==',me).get()
      ]);
      a.forEach(d=>recs.push(d.data())); r.forEach(d=>reqs.push(d.data()));
    }));
    return lvOpenMissDays(recs, reqs, today().slice(0,7)).length;
  };
  try{ lrMissDays = await Promise.race([read(), new Promise(r=>setTimeout(()=>r(0),6000))]); }
  catch(e){ console.warn('[劃休缺卡檢查]', e); lrMissDays = 0; }
}
function lrMissBlocked(){ return lrMissDays >= LR_MISS_BLOCK; }
function lrShowMissNotice(){
  if(lrMissDays < LR_MISS_WARN) return;
  const block = lrMissBlocked() && !canSchedule();
  const el=document.createElement('div');
  el.style.cssText='position:fixed;inset:0;z-index:9000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;';
  el.innerHTML=`<div style="background:#fff;border-radius:16px;padding:20px;max-width:360px;width:100%;">
    <div style="font-size:17px;font-weight:900;margin-bottom:8px;">🔴 本月有 ${lrMissDays} 天缺卡還沒補登</div>
    <div style="font-size:14px;line-height:1.7;margin-bottom:16px;">${lrMissBlocked() ? '補登後才能劃休。送出補登就會解除，不用等店長審核。' : `滿 ${LR_MISS_BLOCK} 天就不能劃休，請先補登。`}</div>
    <button type="button" onclick="location.href='my-attendance.html'" style="width:100%;min-height:44px;border:0;border-radius:10px;background:var(--primary,#1a73e8);color:#fff;font-size:15px;font-weight:800;cursor:pointer;">去補登</button>
    <button type="button" id="lrMissLater" style="width:100%;min-height:44px;border:0;background:none;font-size:14px;font-weight:700;color:#64748b;cursor:pointer;margin-top:6px;">${block ? '回首頁' : '知道了'}</button>
  </div>`;
  document.body.appendChild(el);
  document.getElementById('lrMissLater').onclick = () => { if(block) location.href='home.html'; else el.remove(); };
}
// 補完按返回會回到快取的舊畫面，要重讀才會解除
window.addEventListener('pageshow', e => { if(e.persisted && lrMissDays >= LR_MISS_WARN) location.reload(); });

// ===== 讀取餘額 =====
async function loadBalance(){
  const empName = currentUser.empName;
  const yr = new Date().getFullYear();

  // 特休：leaveBatches
  const bSnap = await window.db.collection('employees').doc(empName).collection('leaveBatches').get().catch(()=>null);
  const todayStr = today();
  annualBalance = 0;
  if(bSnap){
    bSnap.forEach(d=>{
      const b = d.data();
      if(b.settled) return;
      const rem = (b.days||0) - (b.used||0);
      const exp = b.carried ? lvCarryExpire(b.expireDate) : b.expireDate;
      if(rem > 0 && exp >= todayStr) annualBalance += rem;
    });
  }

  // 補休：只算「已生效」的——國定假日補休要過了那天才能用（comp-avail.js，2026-09-22）
  try{
    const ca = await caCompAvailability(empName);
    compBalance = ca.effective;           // 允許負數（撤回補休時）
    compPending = ca.pending;             // 還沒生效的國定假日補休
    compExpected = lvIsPayPartTime(currentUser) ? [] : await caHolidayExpected(empName, appConfig.stores || [currentStore]).catch(() => []);
  }catch(e){ compBalance = 0; compPending = []; }
}

function addMonths(dateStr, months){
  if(!dateStr) return '';
  const d = new Date(dateStr);
  d.setMonth(d.getMonth() + months);
  d.setDate(d.getDate() - 1);
  return d.toISOString().split('T')[0];
}

// ===== 讀取申請資料 =====
async function loadRequests(){
  const snap = await window.db.collection('stores').doc(currentStore).collection('leaveRequests')
    .orderBy('createdAt','desc').get().catch(()=>null);
  storeRequests = [];
  myRequests = [];
  if(typeof lshInvalidate === 'function') lshInvalidate(); // 劃休有變 → 缺人提醒重算
  if(snap){
    snap.forEach(d=>{
      const r = { id: d.id, ...d.data() };
      storeRequests.push(r);
      if(r.empName === currentUser.empName) myRequests.push(r);
    });
  }
  // 計算本週排休已申請數（正職）
  calcWeekOffCount();
  if(canSchedule()) lrAutoClosePending(); // 背景：過期的特休／補休自動結案
}

// ===== 特休、補休日期過後自動結案（2026-09-22）=====
// 店長多半直接排進班表、沒回來按核准，員工一直看到「待確認」。
// 店長以上打開本頁時：待確認、日期已過的特休／補休 → 對班表：那天是特休／補休＝已安排，否則＝未安排；留下結案紀錄。
async function lrAutoClosePending(){
  const t = today();
  const due = storeRequests.filter(r=>r.status==='pending' && ['annual','comp'].includes(r.type) && r.date < t);
  if(!due.length) return;
  try{
    const ref = window.db.collection('stores').doc(currentStore);
    const weeks = {};
    await Promise.all([...new Set(due.map(r=>shiftWeekStr(r.date)))].map(async w=>{
      const sn = await ref.collection('weeks').doc(w).get();
      weeks[w] = sn.exists ? (sn.data().records || []) : [];
    }));
    const now = new Date().toISOString();
    let n = 0;
    for(const r of due){
      const want = r.type==='annual' ? '特休' : '補休';
      const cell = (weeks[shiftWeekStr(r.date)] || []).find(x=>x.name===r.empName && x.day===shiftDayName(r.date) && !String(x.location||'').startsWith('支援'));
      const sh = cell ? String(cell.shift||'').trim() : '';
      const st = sh === want ? 'fulfilled' : 'unfulfilled';
      await ref.collection('leaveRequests').doc(r.id).update({
        status: st, updatedAt: now, closedAt: now, closedBy: '系統（日期過後自動結案）',
        closeNote: sh === want ? `班表已排${want}` : `班表那天是「${sh || '空白'}」`
      });
      r.status = st; n++;
    }
    if(n){ showToast(`已自動結案 ${n} 筆過期的特休／補休申請`); renderTab(); }
  }catch(e){ console.warn('特補休自動結案失敗:', e); }
}

function calcWeekOffCount(){
  // 找「本週」（下週，即預設申請週）排休申請數
  weekReqCount = {};
  myRequests.forEach(r=>{
    if(r.type !== 'off') return;
    if(['noted','pending'].includes(r.status)){
      const wk = dateToWeekStr(r.date);
      weekReqCount[wk] = (weekReqCount[wk]||0) + 1;
    }
  });
}

// ===== Tab 切換 =====
function switchTab(tab){
  currentTab = tab;
  document.querySelectorAll('.tab-item').forEach(el=>el.classList.remove('active'));
  document.getElementById('tab-'+tab)?.classList.add('active');
  renderTab();
}

function renderTab(){
  if(currentTab === 'cal') renderCalendar();
  else renderMyList();
}

// ===== 月曆渲染 =====
function renderCalendar(){
  const el = document.getElementById('mainContent');
  const { min, max } = getAllowedMonthRange();

  // 餘額卡片
  let html = `<div class="balance-row">
    <div class="balance-card">
      <div class="balance-label">🏖️ 特休可用</div>
      <div class="balance-val annual">${annualBalance}</div>
      <div class="balance-sub">天</div>
    </div>
    <div class="balance-card" style="${compBalance < 0 ? 'border:1.5px solid var(--danger);' : ''}">
      <div class="balance-label">🗓️ 補休可用</div>
      <div class="balance-val comp" style="${compBalance < 0 ? 'color:var(--danger);' : ''}">${compBalance}</div>
      <div class="balance-sub">${compBalance < 0 ? '<span style="color:var(--danger);font-size:11px;">待下次發放抵銷</span>' : '天'}${compPending.length ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">另有國定假日補休：${caPendingText(compPending)}</div>` : ''}${compExpected.length ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">預計再有 ${compExpected.length} 天（${compExpected.map(d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`).join('、')} 上班），結算薪資後發放</div>` : ''}</div>
    </div>
  </div>`;

  // ===== 橫幅提示 =====
  const nextWeekStr = getNextWeekString();    // 第二週
  const nwDates = getWeekDatesFromStr(nextWeekStr);
  const nowStr = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,16);
  const cdtManual = leaveWindowCfg.closeDateTime || (leaveWindowCfg.closeDate ? leaveWindowCfg.closeDate + 'T23:59' : '');
  const isManualOpen = leaveWindowCfg.nextWeekOpen && (!cdtManual || nowStr <= cdtManual);

  // 🟢 第二週手動開放橫幅
  if(isManualOpen) {
    const closeD = new Date(leaveWindowCfg.closeDate);
    const dows = ['日','一','二','三','四','五','六'];
    const closeLabel = `${closeD.getMonth()+1}/${closeD.getDate()}（${dows[closeD.getDay()]}）`;
    const timeLabel = leaveWindowCfg.closeDateTime ? leaveWindowCfg.closeDateTime.slice(11,16) : '23:59';
    html += `<div class="info-box green" style="margin-bottom:8px;display:flex;align-items:center;gap:8px;">
      <div style="font-size:18px;">🟢</div>
      <div>
        <div style="font-weight:800;">下週（${nwDates[0]}～${nwDates[6]}）劃休開放中</div>
        <div style="font-size:12px;margin-top:2px;">於 ${closeLabel} ${timeLabel} 結束劃休申請</div>
      </div>
    </div>`;
  }

  // 📅 第三週常態截止橫幅（永遠顯示）
  {
    const nnwStr = getWeekAfterNext();         // 第三週
    const nnwDates = getWeekDatesFromStr(nnwStr);
    const now = new Date();
    const dow = now.getDay();
    // 截止日 = 下週一（dow=1 今天就是週一，否則往後算到下一個週一）
    const monOffset = (8 - dow) % 7;
    const closeMon = new Date(now);
    closeMon.setDate(now.getDate() + monOffset);
    const monM = closeMon.getMonth() + 1;
    const monD = closeMon.getDate();
    html += `<div class="info-box blue" style="margin-bottom:8px;display:flex;align-items:center;gap:8px;">
      <div style="font-size:18px;">📅</div>
      <div>
        <div style="font-weight:800;">下下週（${nnwDates[0]}～${nnwDates[6]}）劃休申請</div>
        <div style="font-size:12px;margin-top:2px;">截止：${monM}/${monD}（一）23:59</div>
      </div>
    </div>`;
  }

  // 月份導航
  const canPrev = !(viewYear === min.year && viewMonth === min.month);
  const canNext = !(viewYear === max.year && viewMonth === max.month);
  const blockBtnHtml = canSchedule()
    ? `<button onclick="toggleBlockMode()" style="background:${isBlockMode?'var(--danger)':'#fce8e6'};color:${isBlockMode?'white':'var(--danger)'};border:1.5px solid var(--danger);border-radius:8px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer;">${isBlockMode?'✕ 取消':'🚫 禁休'}</button>`
    : '';
  const isWindowOpen = isManualOpen;
  const windowBtnHtml = canSchedule()
    ? `<button onclick="openLeaveWindowModal()" style="background:${isWindowOpen?'#e8f5e9':'#e8f0fe'};color:${isWindowOpen?'#2e7d32':'var(--primary)'};border:1.5px solid ${isWindowOpen?'#a5d6a7':'var(--primary)'};border-radius:8px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer;">🗓️ 開放</button>`
    : '';
  html += `<div class="month-nav">
    <button class="month-nav-btn" onclick="changeMonth(-1)" ${canPrev?'':'disabled style="opacity:0.3;"'}>‹</button>
    <div class="month-label">${viewYear} 年 ${viewMonth+1} 月</div>
    <div style="display:flex;gap:6px;">${windowBtnHtml}${blockBtnHtml}</div>
    <button class="month-nav-btn" onclick="changeMonth(1)" ${canNext?'':'disabled style="opacity:0.3;"'}>›</button>
  </div>`;

  // 日曆本體
  html += `<div class="calendar">
    <div class="cal-header">
      <div class="cal-dow">一</div><div class="cal-dow">二</div><div class="cal-dow">三</div>
      <div class="cal-dow">四</div><div class="cal-dow">五</div><div class="cal-dow">六</div>
      <div class="cal-dow" style="color:#ffcdd2;">日</div>
    </div>
    <div class="cal-body" id="calBody"></div>
  </div>`;

  el.innerHTML = html;
  renderCalBody();
}


function renderCalBody(){
  const body = document.getElementById('calBody');
  if(!body) return;

  const todayStr = today();
  const firstDay = new Date(viewYear, viewMonth, 1);
  const lastDay = new Date(viewYear, viewMonth+1, 0);
  let startDow = firstDay.getDay() - 1;
  if(startDow < 0) startDow = 6;

  let html = '';
  for(let i=0;i<startDow;i++) html += `<div class="cal-cell empty"></div>`;

  for(let d=1; d<=lastDay.getDate(); d++){
    const dateStr = `${viewYear}-${String(viewMonth+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const dow = new Date(dateStr).getDay();
    const isToday = dateStr === todayStr;
    const isPast = dateStr < todayStr;
    const isLocked = isDateLocked(dateStr);
    const isBlocked = blockedDates.includes(dateStr);
    const isHoliday = !!holidayMap[dateStr];
    const holidayName = holidayMap[dateStr] || '';

    // 我的申請
    const myReqs = myRequests.filter(r=>r.date===dateStr && !['cancelled','unfulfilled'].includes(r.status));
    // 其他人（不顯示備註）
    const othersReqs = storeRequests.filter(r=>r.date===dateStr && r.empName!==currentUser.empName && !['cancelled','unfulfilled'].includes(r.status));

    const hasMyReq = myReqs.length > 0;

    // 禁休模式下：店長點擊切換禁休
    // 一般模式：非過去、非禁休才可點
    const canClick = isBlockMode
      ? (!isPast && canSchedule())
      : (!isPast && !isLocked && !isBlocked);

    let cls = 'cal-cell';
    if(isBlocked && !isBlockMode) cls += ' blocked';  // 禁休：淡紅底
    else if(isPast) cls += ' past';                   // 過去：灰
    else if(isLocked && !hasMyReq) cls += ' locked';  // 截止：灰
    if(isToday) cls += ' today';
    if(isHoliday) cls += ' holiday';                  // 假日：紅色日期
    if(dow === 6) cls += ' saturday';                 // 週六：藍色日期

    let tags = '';

    // ── 我的申請（優先顯示）──
    myReqs.forEach(r=>{
      const shiftLabel = leavePartsText(r.shift, true) ? ' ' + leavePartsText(r.shift, true) : '';
      if(r.type==='annual')      tags += `<div class="cal-tag mine-annual">我 排特休${shiftLabel}</div>`;
      else if(r.type==='comp')   tags += `<div class="cal-tag mine-comp">我 排補休${shiftLabel}</div>`;
      else                        tags += `<div class="cal-tag mine-off">我 排休${shiftLabel}</div>`;
    });

    // ── 其他人：顯示「某某 排休/特休/補休」，不顯示備註 ──
    othersReqs.forEach(r=>{
      const name = getDN(r.empName);
      const shiftLabel = leavePartsText(r.shift, true) ? ' ' + leavePartsText(r.shift, true) : '';
      if(r.type==='annual')      tags += `<div class="cal-tag others-annual">${name} 排特休${shiftLabel}</div>`;
      else if(r.type==='comp')   tags += `<div class="cal-tag others-comp">${name} 排補休${shiftLabel}</div>`;
      else                        tags += `<div class="cal-tag others-off">${name} 排休${shiftLabel}</div>`;
    });

    // 禁休標籤
    if(isBlocked) tags = `<div class="cal-tag blocked-tag">🚫 禁休</div>` + tags;
    // 假日名稱（inline，不用 tag）
    const holidayHtml = isHoliday ? `<span class="cal-holiday-name">${holidayName}</span>` : '';

    let onclick = '';
    if(isBlockMode && !isPast && canSchedule()) {
      onclick = `onclick="toggleBlockDate('${dateStr}')"`;
    } else if(!isBlockMode) {
      // 灰色（過去／已截止／未開放／禁休）也能點：唯讀看劃休名單（使用者 2026-09-22）
      onclick = `onclick="openApplyModal('${dateStr}')"`;
    }
    // ── 每日熱度：依正職滿度上色(計入所有假別)，引導避開額滿日 ──
    const _dayAll = storeRequests.filter(r=>r.date===dateStr && !['cancelled','unfulfilled'].includes(r.status));
    const _offFull = _dayAll.filter(r=>isFullTimeReq(r)).length;
    const _limitFull = dailyLimits.fullTime || 0;
    // 2026-09-22：拿掉「休 N」數字（格子裡已列出是誰，手機上還會擠掉名字），只在正職名額已滿時標「額滿」
    let _heat = '';
    if(!isPast && _limitFull>0 && _offFull>=_limitFull){
      _heat = `<span class="cal-heat heat-red" title="正職劃休名額已滿，再送出會是候補">額滿</span>`;
    }
    html += `<div class="${cls}" ${onclick}>
      <div class="cal-top"><div class="cal-date">${d}</div>${_heat}${typeof lshBadge==='function' && !isPast ? lshBadge(dateStr) : ''}</div>${holidayHtml}
      <div class="cal-tags">${tags}</div>
    </div>`;
  }

  const totalCells = startDow + lastDay.getDate();
  const rem = totalCells % 7;
  if(rem > 0) for(let i=0;i<7-rem;i++) html += `<div class="cal-cell empty"></div>`;

  body.innerHTML = html;
  if(typeof lshEnsure === 'function') lshEnsure(viewYear, viewMonth); // ⚠️缺人：背景試排（美德試用），算完會再重畫
}

function isFullTimeReq(r){
  // 用 empType 欄位判斷
  return r.empType !== 'part';
}

function changeMonth(dir){
  viewMonth += dir;
  if(viewMonth > 11){ viewMonth = 0; viewYear++; }
  if(viewMonth < 0){ viewMonth = 11; viewYear--; }
  renderCalendar();
}

// ===== 開啟申請 Modal =====
function openApplyModal(dateStr){
  const isPast = dateStr < today();
  // 不能申請的日子 → 唯讀：只看當天劃休名單
  const roReason = isPast ? '這天已經過了'
    : (blockedDates.includes(dateStr) && !canSchedule()) ? '🚫 這天設為全店禁休'
    : isBeforeStart(dateStr) ? `到職日 ${fmtDate(lrStartDate)} 以前不能劃休`
    : isNotYetOpen(dateStr) ? `還沒開放（每週一 16:00 開放新的一週，目前開放到 ${fmtDate(lrNewestOpenSunday())}）`
    : isDateLocked(dateStr) ? '這週的劃休已截止'
    : '';
  const modal = document.getElementById('applyModal');
  modal.classList.toggle('readonly', !!roReason);
  if(roReason){
    applyDate = '';
    const dObj0 = new Date(dateStr + 'T00:00:00');
    document.getElementById('applyModalTitle').textContent = '劃休名單';
    document.getElementById('applyModalSub').textContent = `${fmtDateFull(dateStr)}（週${['日','一','二','三','四','五','六'][dObj0.getDay()]}）・僅供查看`;
    renderOthersBox(dateStr, true);
    document.getElementById('limitBox').innerHTML = `<div class="info-box">🔒 ${roReason}，無法在這裡申請或修改。</div>`
      + (!isPast && typeof lshModalBox === 'function' ? lshModalBox(dateStr, true) : ''); // 灰色但確定缺人的日子也說明缺哪段
    openModal('applyModal');
    return;
  }

  applyDate = dateStr;
  applyType = 'off';
  applyShift = 'full';
  // 店長代劃休：選單預設自己
  const forGroup = document.getElementById('applyForGroup');
  if(forGroup){
    forGroup.style.display = canSchedule() && lrProxyEmps.length ? '' : 'none';
    document.getElementById('applyFor').innerHTML = `<option value="${currentUser.empName}">自己（${getDN(currentUser.empName)}）</option>` +
      lrProxyEmps.filter(e=>e.name!==currentUser.empName).map(e=>`<option value="${e.name}">${getDN(e.name)}${e.part?'（工讀）':''}</option>`).join('');
  }

  const dObj = new Date(dateStr + 'T00:00:00');
  const dowLabel = ['日','一','二','三','四','五','六'][dObj.getDay()];
  document.getElementById('applyModalTitle').textContent = `申請劃休`;
  document.getElementById('applyModalSub').textContent = `${fmtDateFull(dateStr)}（週${dowLabel}）`;
  document.getElementById('applyNote').value = '';

  // 更新假別按鈕餘額提示
  document.getElementById('annual-remain-hint').textContent = `剩 ${annualBalance} 天`;
  document.getElementById('comp-remain-hint').textContent = `剩 ${compBalance} 天`;

  selectType('off');
  selectShift('full');
  renderOthersBox(dateStr);
  renderLimitBox(dateStr);

  openModal('applyModal');
}

function fmtReqTime(iso){
  if(!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
}
function renderOthersBox(dateStr, showEmpty){
  const alive = r => !['cancelled','unfulfilled'].includes(r.status);
  // 整日劃休依送出時間排序＝優先序（先送先贏）；含本人
  const all = storeRequests.filter(r=>r.date===dateStr && alive(r))
    .sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));
  const box = document.getElementById('othersBox');
  if(!all.length){
    if(showEmpty){ box.style.display='block'; box.innerHTML = '<div class="others-list"><div class="others-title">這天沒有人劃休</div></div>'; }
    else box.style.display='none';
    return;
  }
  box.style.display = 'block';
  const items = all.map((r,i)=>{
    const color = r.type==='annual'?'var(--purple)':r.type==='comp'?'var(--comp-blue)':'var(--primary)';
    const typeLabel = r.type==='annual'?'特休':r.type==='comp'?'補休':'排休';
    const isMe = r.empName===currentUser.empName;
    const t = fmtReqTime(r.createdAt);
    const half = leavePartsText(r.shift, true) ? `（${leavePartsText(r.shift, true)}）` : '';
    const proxy = r.proxyBy ? ` <span style="color:var(--text-muted);font-size:11px;">店長代登</span>` : '';
    const canProxyCancel = canSchedule() && !isMe && r.date >= today(); // 店長以上可代員工取消（過去的不行）
    const cancelBtn = canProxyCancel ? `<button class="proxy-cancel" onclick="event.stopPropagation();openCancelModal('${r.id}')">取消</button>` : '';
    return `<div class="other-item" style="${isMe?'font-weight:800;background:#eef4ff;border-radius:6px;':''}">
      <span style="color:var(--text-muted);font-size:12px;min-width:16px;">${i+1}.</span>
      <div class="other-dot" style="background:${color};"></div><span style="flex:1;">${isMe?'你':getDN(r.empName)} — ${typeLabel}${half}${proxy}${t?` <span style="color:var(--text-muted);font-size:11px;">${t}</span>`:''}</span>${cancelBtn}</div>`;
  }).join('');
  box.innerHTML = `<div class="others-list"><div class="others-title">同日劃休（依送出時間順位）</div>${items}</div>`;
}

function renderLimitBox(dateStr){
  const isLocked = isDateLocked(dateStr);
  const box = document.getElementById('limitBox');
  if(isLocked){
    box.innerHTML = `<div class="info-box warn">🔒 此日申請截止日已過，僅可查看，無法新申請。</div>`;
    document.getElementById('applyConfirmBtn').disabled = true;
    document.getElementById('applyConfirmBtn').style.opacity = '0.5';
  } else {
    box.innerHTML = typeof lshModalBox === 'function' ? lshModalBox(dateStr) : ''; // ⚠️這天預估人力不夠（只提醒不擋）
    document.getElementById('applyConfirmBtn').disabled = false;
    document.getElementById('applyConfirmBtn').style.opacity = '1';
  }
}

function selectType(type){
  applyType = type;
  ['off','annual','comp'].forEach(t=>{
    const btn = document.getElementById('btn-type-'+t);
    btn.className = 'type-btn';
    if(t===type) btn.classList.add('active-'+t==='off'?'active-off':t==='annual'?'active-annual':'active-comp');
  });
  // 修正：單獨處理 active class
  document.getElementById('btn-type-off').classList.toggle('active-off', type==='off');
  document.getElementById('btn-type-annual').classList.toggle('active-annual', type==='annual');
  document.getElementById('btn-type-comp').classList.toggle('active-comp', type==='comp');

  // 排休不顯示時段（全日為主，但可選早/晚班）
  updateShiftWarn();
  updateQuotaWarn();
  updateWeekQuotaWarn();
}

function selectShift(shift){
  // 整天＝單選；早／晚／夜可以複選（再按一次取消），全部取消或三個都選＝整天
  if(shift === 'full') applyShift = 'full';
  else {
    const p = leavePartsOf(applyShift);
    const i = p.indexOf(shift);
    if(i >= 0) p.splice(i, 1); else p.push(shift);
    applyShift = leavePartsKey(p);
  }
  const cur = leavePartsOf(applyShift);
  document.getElementById('btn-shift-full').classList.toggle('active', !cur.length);
  LEAVE_PARTS.forEach(s => document.getElementById('btn-shift-'+s).classList.toggle('active', cur.indexOf(s) >= 0));

  updateQuotaWarn();
  updateWeekQuotaWarn();
}

function updateShiftWarn(){
  // 排休：說明僅供許願
  const qWarn = document.getElementById('quotaWarn');
  if(applyType==='off'){
    qWarn.style.display='none';
  }
}

function updateQuotaWarn(){
  const qWarn = document.getElementById('quotaWarn');
  if(!applyDate){ qWarn.style.display='none'; return; }
  const alive = r => !['cancelled','unfulfilled'].includes(r.status);
  const full = isFullTime();
  // 每日名額計入「所有假別」(特/補/排都佔一個人力名額)
  const usedDaily = storeRequests.filter(r=>r.date===applyDate && alive(r) && isFullTimeReq(r)===full).length;
  const totalDay = storeRequests.filter(r=>r.date===applyDate && alive(r)).length;
  qWarn.style.display='block';
  // 工讀不受每日上限
  if(!full && partTimeUnlimited){
    qWarn.innerHTML = `<div class="info-box">工讀不受每日名額上限。當天已有 ${totalDay} 人劃休。</div>`;
    syncSubmitBtn(); return;
  }
  const myLimit = dailyLimits[full ? 'fullTime' : 'partTime'];
  const myPos = usedDaily + 1; // 送出後順位（先送先優先）
  const tLbl = applyType==='annual'?'特休':applyType==='comp'?'補休':'排休';
  if(usedDaily >= myLimit){
    if(applyType==='annual'){
      // 特休法定權利：永遠可送(候補)，送出後可請店長協商
      qWarn.innerHTML = `<div class="info-box warn">⚠️ 此日${full?'正職':'工讀'}名額已滿（${usedDaily}/${myLimit}）。特休為法定權利仍可送出＝第 <b>${myPos}</b> 位（候補）。<br>送出後可選擇「請店長協助協商」，通知夥伴看看能否換假。</div>`;
    } else if(quotaHardBlock){
      qWarn.innerHTML = `<div class="info-box danger">🚫 此日${full?'正職':'工讀'}名額已滿（${usedDaily}/${myLimit}），已<b>強制擋</b>，無法送出${tLbl}。</div>`;
    } else {
      qWarn.innerHTML = `<div class="info-box warn">⚠️ 此日${full?'正職':'工讀'}名額已滿（${usedDaily}/${myLimit}）。你送出後為第 <b>${myPos}</b> 位＝<b>候補</b>，仍可送出（先送先優先）。</div>`;
    }
  } else {
    qWarn.innerHTML = `<div class="info-box">此日${full?'正職':'工讀'}名額 ${usedDaily}/${myLimit}（含特/補/排）。你送出後為第 <b>${myPos}</b> 位（在名額內）。</div>`;
  }
  syncSubmitBtn();
}

function updateWeekQuotaWarn(){
  const box = document.getElementById('weekQuotaWarn');
  if(!isFullTime() || applyType!=='off' || !applyDate){ box.style.display='none'; return; }
  const wk = dateToWeekStr(applyDate);
  const used = weekReqCount[wk] || 0;
  const left = WEEKLY_OFF_LIMIT_FULL - used;
  if(left <= 0){
    box.style.display='block';
    box.innerHTML = `<div class="info-box danger">🚫 本週排休許願已達上限（每週最多 ${WEEKLY_OFF_LIMIT_FULL} 天），無法再送出排休申請。</div>`;
  } else {
    box.style.display = left===1 ? 'block' : 'none';
    if(left===1) box.innerHTML = `<div class="info-box warn">⚠️ 本週排休許願剩餘 1 天配額。</div>`;
  }
  syncSubmitBtn(); // 按鈕狀態統一由 isApplyBlocked 決定（含每日強制擋＋每週上限）
}

// ===== 送出申請 =====
async function submitApply(){
  if(!applyDate) return;
  if(isDateLocked(applyDate)){
    showToast('⚠️ 此日申請截止日已過');
    closeModal('applyModal');
    return;
  }

  const target = lrApplyTarget();
  const isProxy = target !== currentUser.empName;
  if(!isProxy && lrMissBlocked()){ showToast(`⚠️ 本月有 ${lrMissDays} 天缺卡未補登，補登後才能劃休`); return; }
  // 每日強制擋(排休/補休) + 每週上限(排休)— 統一由 isApplyBlocked 判定（特休永不擋）
  // 店長代劃休：店長自己就是做決定的人，不受名額／每週上限／餘額檢查擋
  if(!isProxy && isApplyBlocked()){
    const full = isFullTime();
    const myLimit = dailyLimits[full ? 'fullTime' : 'partTime'];
    const usedDaily = storeRequests.filter(r=>r.date===applyDate && !['cancelled','unfulfilled'].includes(r.status) && isFullTimeReq(r)===full).length;
    showToast(quotaHardBlock && usedDaily>=myLimit ? '🚫 此日名額已滿（強制擋），無法送出' : '🚫 本週排休許願已達上限');
    return;
  }
  // 記錄「特休是否為候補(當日名額已滿)」→ 送出後詢問是否請店長協商
  const _negoFull = isFullTime();
  const _negoUsed = storeRequests.filter(r=>r.date===applyDate && !['cancelled','unfulfilled'].includes(r.status) && isFullTimeReq(r)===_negoFull).length;
  const _negoCandidate = applyType==='annual' && !( !_negoFull && partTimeUnlimited ) && _negoUsed >= dailyLimits[_negoFull?'fullTime':'partTime'];
  const _negoDate = applyDate;

  // 餘額檢查（特補休）全日/早班/晚班皆扣 1 天
  const cost = 1;
  if(!isProxy && applyType==='annual' && annualBalance < cost){
    showToast('⚠️ 特休餘額不足');
    return;
  }
  if(!isProxy && applyType==='comp' && compBalance < cost){
    showToast(compPending.length ? `⚠️ 補休還沒生效：國定假日補休要過了那天才能用（${caPendingText(compPending)}）` : '⚠️ 補休餘額不足');
    return;
  }

  // 重複申請檢查
  const dup = storeRequests.find(r=>r.empName===target && r.date===applyDate && !['cancelled','unfulfilled'].includes(r.status));
  if(dup){
    showToast(isProxy ? `⚠️ ${getDN(target)}這天已有申請記錄` : '⚠️ 此日已有申請記錄');
    return;
  }

  // 人力試算：這筆劃休會讓某時段不夠人 → 再確認一次（美德試用，只提醒不擋；leave-shortage.js）
  if(typeof lshConfirmMessage === 'function'){
    const _m = lshConfirmMessage(applyDate, applyShift, target);
    if(_m && !(await uiConfirm(_m))) return;
  }

  const note = document.getElementById('applyNote').value.trim();
  showLoading('送出申請中...');
  try{
    const now = new Date();
    const tEmp = lrProxyEmps.find(e=>e.name===target);
    const data = {
      empName: target,
      empType: isProxy ? (tEmp && tEmp.part ? 'part' : 'full') : (isFullTime() ? 'full' : 'part'),
      ...(isProxy ? { proxyBy: currentUser.displayName || currentUser.empName } : {}),
      type: applyType,
      date: applyDate,
      shift: applyShift,
      status: applyType==='off' ? 'noted' : 'pending',
      note,
      managerNote: '',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      week: dateToWeekStr(applyDate),
      store: currentStore
    };
    await window.db.collection('stores').doc(currentStore).collection('leaveRequests').add(data);
    showToast('✅ 申請已送出');
    closeModal('applyModal');
    await loadRequests();
    renderTab();
  }catch(e){ showToast('❌ 失敗：'+e.message); hideLoading(); return; }
  hideLoading();
  // 特休候補 → 詢問是否請店長協助協商（通知全體看能否換假）
  if(_negoCandidate){
    if(await uiConfirm('此特休為候補（當日名額已滿）。\n要請店長協助協商、通知夥伴看看能否調整休假嗎？', { ok: '請店長協助', cancel: '不用' })){
      await requestNego(_negoDate);
    }
  }
}
async function requestNego(date){
  showLoading('送出協商請求...');
  try{
    // 寫協商請求文件 → Cloud Function onLeaveNego 觸發，通知當天有劃休的夥伴（有開推播發推播，否則 LINE）
    await window.db.collection('stores').doc(currentStore).collection('leaveNego').add({
      date, candidateName:(currentUser.displayName||currentUser.empName), candidateEmp:currentUser.empName,
      createdAt:new Date().toISOString(), notified:false
    });
    hideLoading();
    showToast('✅ 已送出協商請求，將通知當天有劃休的夥伴協助換假');
  }catch(e){ hideLoading(); showToast('通知失敗：'+(e.message||e)); }
}

// ===== 我的申請清單 =====
function renderMyList(){
  const el = document.getElementById('mainContent');

  if(!myRequests.length){
    el.innerHTML = `<div class="empty-state"><div class="empty-icon">📋</div><div>尚無申請記錄</div><div style="font-size:12px;margin-top:6px;">點選月曆上的日期來申請劃休</div></div>`;
    return;
  }

  const pending = myRequests.filter(r=>['noted','pending'].includes(r.status));
  const done = myRequests.filter(r=>['fulfilled','unfulfilled','cancelled'].includes(r.status));

  let html = '';
  if(pending.length){
    html += `<div class="req-section-title">進行中的申請</div>`;
    html += pending.map(r=>renderReqCard(r)).join('');
  }
  if(done.length){
    html += `<div class="req-section-title" style="margin-top:16px;">已結案</div>`;
    html += done.slice(0,20).map(r=>renderReqCard(r)).join('');
  }
  el.innerHTML = html;
}

// 排休即時順位/候補狀態（依 createdAt live 推導 → 有人取消自動遞補）
function offSlotStatus(r){
  if(!['noted','pending'].includes(r.status)) return null;
  const alive = x => !['cancelled','unfulfilled'].includes(x.status);
  const full = isFullTimeReq(r);
  if(!full && partTimeUnlimited) return { unlimited:true };
  // 每日名額計入所有假別(特/補/排)，依 createdAt 先送先贏
  const sameDay = storeRequests.filter(x=>x.date===r.date && alive(x) && isFullTimeReq(x)===full)
    .sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||''));
  const pos = sameDay.findIndex(x=>x.id===r.id) + 1;
  const limit = dailyLimits[full?'fullTime':'partTime'];
  return { pos, limit, within: pos>0 && pos<=limit };
}
function renderReqCard(r){
  const typeLabel = r.type==='annual'?'🏖️ 特休':r.type==='comp'?'🗓️ 補休':'📝 排休';
  const typeColor = r.type==='annual'?'var(--purple)':r.type==='comp'?'var(--comp-blue)':'var(--primary)';
  const shiftLabel = `（${leavePartsText(r.shift)}不能上）`;
  const statusMap = { noted:'排休許願', pending:'待確認', fulfilled:'已安排', unfulfilled:'未安排', cancelled:'已取消' };
  const statusCls = { noted:'noted', pending:'pending', fulfilled:'fulfilled', unfulfilled:'unfulfilled', cancelled:'noted' };
  const dObj = new Date(r.date+'T00:00:00');
  const dowLabel = ['日','一','二','三','四','五','六'][dObj.getDay()];
  const canCancel = ['noted','pending'].includes(r.status) && !isDateLocked(r.date);

  return `<div class="req-card">
    <div class="req-card-body">
      <div class="req-type-dot" style="background:${typeColor};"></div>
      <div class="req-info">
        <div class="req-date">${fmtDateFull(r.date)}（週${dowLabel}）</div>
        <div class="req-meta">${typeLabel} ${shiftLabel}${r.note?` · ${r.note}`:''}</div>
        ${(()=>{ const s=offSlotStatus(r); if(!s) return '';
          if(s.unlimited) return `<div class="req-meta" style="color:var(--primary);">工讀不受名額限制</div>`;
          return `<div class="req-meta" style="color:${s.within?'var(--accent)':'#e65100'};font-weight:700;">名額順位 ${s.pos}/${s.limit}｜${s.within?'✅ 在名額內':'🕓 候補中'}</div>`;
        })()}
        ${r.managerNote?`<div class="req-meta" style="color:var(--danger);">店長備註：${r.managerNote}</div>`:''}
      </div>
      <div class="req-status ${statusCls[r.status]||'noted'}">${statusMap[r.status]||r.status}</div>
      ${canCancel?`<button class="req-delete" onclick="openCancelModal('${r.id}')" title="取消申請">✕</button>`:''}
    </div>
  </div>`;
}

// ===== 取消申請 =====
function openCancelModal(reqId){
  cancelTargetId = reqId;
  // 店長以上可代員工取消（2026-09-22）：從本店全部申請找
  const r = myRequests.find(x=>x.id===reqId) || (canSchedule() ? storeRequests.find(x=>x.id===reqId) : null);
  if(!r) return;
  const typeLabel = r.type==='annual'?'特休':r.type==='comp'?'補休':'排休';
  const isProxy = r.empName !== currentUser.empName;
  document.getElementById('cancelDesc').textContent = isProxy
    ? `確定代 ${getDN(r.empName)} 取消 ${fmtDateFull(r.date)} 的${typeLabel}申請嗎？（會記錄由你代取消）`
    : `確定取消 ${fmtDateFull(r.date)} 的${typeLabel}申請嗎？`;
  openModal('cancelModal');
}

async function confirmCancel(){
  if(!cancelTargetId) return;
  showLoading('取消中...');
  try{
    const _r = storeRequests.find(x=>x.id===cancelTargetId) || {};
    const _proxy = _r.empName && _r.empName !== currentUser.empName;
    const _now = new Date().toISOString();
    await window.db.collection('stores').doc(currentStore).collection('leaveRequests').doc(cancelTargetId).update({
      status: 'cancelled',
      updatedAt: _now,
      cancelledAt: _now,
      ...(_proxy ? { cancelledBy: currentUser.displayName || currentUser.empName } : {})
    });
    showToast(_proxy ? `✅ 已代 ${getDN(_r.empName)} 取消申請` : '✅ 已取消申請');
    closeModal('cancelModal');
    cancelTargetId = '';
    await loadRequests();
    renderTab();
    // 從當天名單代取消 → 名單也要更新
    if(_r.date && document.getElementById('applyModal').classList.contains('active')) renderOthersBox(_r.date, true);
  }catch(e){ showToast('❌ 失敗：'+e.message); }
  hideLoading();
}
