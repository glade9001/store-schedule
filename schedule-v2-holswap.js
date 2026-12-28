// 排班頁：國調（國定假日調移，使用者 2026-12-28）
// 存法：格子仍是「排休」，另外記 holSwap＝原本的國定假日（YYYY-MM-DD）。
//   → 員工端、產圖、打卡等所有認得「排休」的地方都照常顯示「休」；只有店長端（排班頁、薪資頁月曆）標出國調。
// 規則：限當月調當月、一個國定假日只能調一次、只給正職與店長、國定假日當天不能選。
//   調走後：原本那天沒上班＝一般的休、有上班＝一般上班（不發補休，後端 functions/schedule.js 自動收回）；調過去那天＝國。
// 計算端：salary-calc.js empHolidays、functions/schedule.js holSwapsOf（三處規則要一致）。
const HS_FROM = '2027-01';   // 從這個月開始（使用者 2026-12-28：1 月再上線）；三處要一致
let hsPick = '';             // 目前視窗選的國定假日

const hsMd = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const hsIsSwap = r => !!(r && r.holSwap && (r.shift === '排休' || r.shift === '指休'));
function hsCellDate(btn) { return weekDatesYmd(btn.dataset.week || document.getElementById('weekSelector').value)[dayNames.indexOf(btn.dataset.day)] || ''; }

/** 這個人這個月已經調走的國定假日 → { 國定假日: 調到哪天 }；except＝正在編輯的那天（不算） */
function hsTaken(recs, name, ym, except) {
  const out = {};
  recs.forEach(r => {
    if(r.name !== name || !hsIsSwap(r) || !r.week) return;
    const d = weekDatesYmd(r.week)[dayNames.indexOf(r.day)];
    if(d && d !== except && d.startsWith(ym) && r.holSwap.startsWith(ym)) out[r.holSwap] = d;
  });
  return out;
}
/** 這格可以選哪些國定假日（空陣列＝不顯示國調） */
function hsOptions(btn) {
  if(!btn || btn.dataset.emp.startsWith('🆘')) return [];
  const d = hsCellDate(btn), ym = d.slice(0, 7), emp = (appData.employees || []).find(e => e.name === btn.dataset.emp);
  if(!d || ym < HS_FROM || TW_HOLIDAYS_SCHED[d] || !emp || isPartTimeEmp(emp)) return [];
  const wk = document.getElementById('weekSelector').value, store = document.getElementById('storeSelector').value;
  const recs = (appData.allStoresRecords || []).filter(r => r._store === store && r.week !== wk).concat((appData.records || []).filter(r => r.week === wk));
  const taken = hsTaken(recs, emp.name, ym, d);
  return Object.keys(TW_HOLIDAYS_SCHED).filter(h => h.startsWith(ym) && !taken[h] && !(emp.startDate && h < emp.startDate)).sort();
}
function hsRender(open) {
  const el = document.getElementById('hsPicker'); if(!el) return;
  const opts = hsOptions(currentCell);
  if(!opts.length || (!open && !hsPick)) { el.style.display = 'none'; el.innerHTML = ''; return; }
  el.style.display = 'block';
  el.innerHTML = `<div style="font-size:12px;font-weight:800;margin-bottom:6px;">把哪個國定假日調到這天？</div>` + opts.map(h =>
    `<button type="button" class="quick-shift-btn${h === hsPick ? ' hs-on' : ''}" style="margin:0 6px 6px 0;padding:10px 12px;" onclick="hsChoose('${h}')">${hsMd(h)} ${TW_HOLIDAYS_SCHED[h]}</button>`).join('')
    + (hsPick ? `<div style="font-size:12px;color:var(--text-muted);line-height:1.6;">${hsMd(hsPick)} 改成一般日子，有上班也不發補休。要員工同意才能調。</div>` : '');
}
function hsOpen() { hsRender(true); }
function hsChoose(h) {
  hsPick = h;
  document.getElementById('modalShift').value = '排休';
  autoFillHours();
  ['modalOT', 'modalHourly'].forEach(id => { const x = document.getElementById(id); if(x) x.checked = false; });
  hsRender(true);
}
function hsReset(v) { hsPick = v || ''; hsRender(false); }
/** 存檔前檢查；回傳要擋下的原因，可以調就回空字串。讀不到資料一律擋（不可當成沒問題） */
async function hsBlockReason(store, name, date, h) {
  const ym = date.slice(0, 7), sref = window.db.collection('stores').doc(store);
  if(h.slice(0, 7) !== ym) return '國定假日只能在同一個月內調';
  if(!TW_HOLIDAYS_SCHED[h] || TW_HOLIDAYS_SCHED[date]) return '這天不能設國調';
  const weeks = [], last = new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
  for(let d = 1; d <= last; d++) { const w = shiftWeekStr(`${ym}-${String(d).padStart(2, '0')}`); if(!weeks.includes(w)) weeks.push(w); }
  const wkNow = document.getElementById('weekSelector').value;
  const [sal, log, ca, ...ws] = await Promise.all([
    sref.collection('salary').doc(ym).get(),
    window.db.collection('employees').doc(name).collection('leaveLog').doc(ym).get(),
    caCompAvailability(name, h.slice(0, 4)),
    ...weeks.map(w => sref.collection('weeks').doc(w).get())]);
  if(sal.exists && sal.data().status === 'published') return `${+ym.slice(5, 7)} 月薪資已發布，不能再調國定假日`;
  const recs = ws.flatMap((s, i) => weeks[i] === wkNow ? [] : ((s.exists && s.data().records) || []).map(r => ({ ...r, week: weeks[i] })))
    .concat((appData.records || []).filter(r => r.week === wkNow));
  const taken = hsTaken(recs, name, ym, date)[h];
  if(taken) return `${hsMd(h)} 已經調到 ${hsMd(taken)}`;
  if(holidayCompNet(log.exists ? log.data().records || [] : [], h) > 0 && ca.balance < 1) return `${hsMd(h)} 的補休已經用掉，不能再調`;
  return '';
}
