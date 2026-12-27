// 例／休／國標示、應休天數（2026-12 起國定假日另計、支援日不算休）、跨週連續上班：假資料，不連線
const { loadFront, ok, bad, done } = require('./lib'), fs = require('fs'), path = require('path'), vm = require('vm');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'salary-calc.js', 'rest-days.js', 'leave-settle.js', 'ins-grades.js', 'min-wage.js', 'salary-page.js']);
const D = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
const week = (ws, name, arr, extra) => ({ [ws]: arr.map((s, i) => s ? { name, day: D[i], shift: s, ...(extra || {}) } : null).filter(Boolean) });
const merge = (...a) => a.reduce((o, x) => { for (const k in x) o[k] = (o[k] || []).concat(x[k]); return o; }, {});
const H = vm.runInContext('TW_HOLIDAYS', c);
const setH = (ym, sched, emp) => { Object.keys(H).forEach(k => delete H[k]); Object.assign(H, { '2026-10-10': '國慶日', '2026-12-25': '行憲紀念日', '2027-01-01': '元旦' }); c.__s = sched; c.__e = Object.assign({ name: '甲', role: '正職' }, emp); vm.runInContext(`currentMonth='${ym}';scheduleData=__s;empList=[__e];`, c); };
const w = '7-15';
setH('2026-12', week('2026-W52', '甲', ['指休', w, w, w, '指休', w, w]));
let m = c.restMarks('甲');
t('那週只休一、五（五是國定假日）→ 一＝例、五＝國、寫少 1 天休息日與要做什麼', m.mark['2026-12-21'] === '例' && m.mark['2026-12-25'] === '國' && m.week['2026-12-27'] === '少 1 天休息日，要員工同意並給加班費或補休', JSON.stringify(m));
t('國定假日放假不佔六日應休', c.calcMonthOffDays('甲', '2026-12') === 1);
setH('2026-12', week('2026-W50', '甲', ['排休', w, '指休', w, w, '排休', w]));
m = c.restMarks('甲');
t('同週休三天 → 最後一天例、其他都是休、不提醒', m.mark['2026-12-12'] === '例' && m.mark['2026-12-07'] === '休' && m.mark['2026-12-09'] === '休' && !m.week['2026-12-13'], JSON.stringify(m));
setH('2026-12', week('2026-W50', '甲', [w, w, w, w, w, w, w]));
t('整週沒休 → 沒有例假', c.restMarks('甲').week['2026-12-13'] === '沒有例假，員工同意也不行，要調班');
setH('2026-12', week('2026-W50', '甲', [w, w, w, '', '', '', '']));
t('還沒排完的週不提醒', !Object.keys(c.restMarks('甲').week).length);
setH('2026-12', week('2026-W50', '甲', [w, w, '特休', '補休', w, '指休', '排休']));
m = c.restMarks('甲'); t('特休、補休不標例休', !m.mark['2026-12-09'] && !m.mark['2026-12-10'] && m.mark['2026-12-13'] === '例' && m.mark['2026-12-12'] === '休');
const sup = (st) => merge(week('2026-W50', '甲', ['排休', w, w, w, w, '排休', '排休']), { '2026-W50': [{ name: '🆘待補1', day: '週一', shift: '23-7', supportEmp: '聯鑫-甲', approvalStatus: st }] });
setH('2026-12', sup('approved')); t('支援別店那天（本店記排休）不算休', c.calcMonthOffDays('甲', '2026-12') === 2 && !c.restMarks('甲').mark['2026-12-07']);
setH('2026-12', sup('pending')); t('支援還沒核准 → 照本店算休', c.calcMonthOffDays('甲', '2026-12') === 3);
const oct = merge(week('2026-W41', '甲', ['排休', w, w, w, w, '排休', w]), { '2026-W41': [{ name: '🆘待補1', day: '週一', shift: '23-7', supportEmp: '聯鑫-甲', approvalStatus: 'approved' }] });
setH('2026-10', oct); t('11 月以前照舊算法（已發布的月份不變）', c.calcMonthOffDays('甲', '2026-10') === 2 && !/國定假日 1/.test(c.restDetailRows('甲', 2)) && /應休天數（六日）/.test(c.restDetailRows('甲', 2)));
setH('2026-12', week('2026-W52', '甲', ['指休', w, w, w, w, '排休', w]));
t('明細：六日 8＋國定假日 1，上班的國定假日另給補休', /應休<\/span><span class="salary-row-val">9 天/.test(c.restDetailRows('甲', 2)) && /國定假日上班（另給補休）/.test(c.restDetailRows('甲', 2)));
setH('2027-01', merge(week('2026-W53', '甲', [w, w, w, w, '排休', w, '排休'])));
m = c.restMarks('甲'); t('跨年週：1/1＝國、1/3＝例', m.mark['2027-01-01'] === '國' && m.mark['2027-01-03'] === '例', JSON.stringify(m));
setH('2026-12', week('2026-W50', '甲', [w, w, w, w, w, w, w]), { startDate: '2026-12-10' }); t('週中到職 → 那週不提醒', !Object.keys(c.restMarks('甲').week).length);

// 排班：連續上班（跨週、跨店）
const src = fs.readFileSync(path.join(__dirname, '../../schedule-v2-table.js'), 'utf8'), pg = fs.readFileSync(path.join(__dirname, '../../schedule-v2-page.js'), 'utf8');
const g = loadFront(['leave-rules.js', 'shift-utils.js'], { }); g.document.getElementById = () => ({ value: '美德' });
for (const [s, n] of [[pg, 'week1MondayOf'], [pg, 'weekStringToDate'], [src, 'detectScheduleConflicts']]) vm.runInContext(s.match(new RegExp('\\nfunction ' + n + '\\([\\s\\S]*?\\n}\\n'))[0], g);
vm.runInContext(`var dayNames=${JSON.stringify(D)};var appData={records:[],allStoresRecords:[]};`, g);
const run = (recs, all, ws, day, sh) => { g.appData.records = recs; g.appData.allStoresRecords = all || []; return g.detectScheduleConflicts('甲', day, ws, sh); };
const R = (ws, a) => a.map((s, i) => s && { week: ws, day: D[i], name: '甲', shift: s }).filter(Boolean);
const has = r => r.softBlocks.find(x => x.rule === 'weekly1off');
t('跨週連上第 7 天 → 擋（要選理由）', (x => x && x.measured === 7)(has(run([...R('2026-W50', ['', '', '', w, w, w, w]), ...R('2026-W51', [w, w])], [], '2026-W51', '週三', w))));
t('連上第 6 天 → 提醒隔天要休', (r => !has(r) && /隔天要排休/.test(r.warnings[0] || ''))(run([...R('2026-W50', ['', '', '', w, w, w, w]), ...R('2026-W51', [w])], [], '2026-W51', '週二', w)));
t('補中間空格讓前後接起來 → 也抓得到', (x => x && x.measured === 7)(has(run(R('2026-W51', [w, w, w, '', w, w, w]), [], '2026-W51', '週四', w))));
t('去別店支援也算上班', !!has(run(R('2026-W51', [w, w, w, w, w]), [{ _store: '聯鑫', week: '2026-W51', day: '週六', name: '🆘待補1', shift: w, supportEmp: '美德-甲', approvalStatus: 'approved' }], '2026-W51', '週日', w)));
t('中間有休 → 不擋', !has(run(R('2026-W51', [w, w, w, '排休', w, w]), [], '2026-W51', '週日', w)));
// 跨月補滿整週；支援日不當成休
setH('2026-12', merge(week('2026-W49', '甲', ['排休', w, w, w, w, w, '排休']), week('2026-W53', '甲', [w, w, '排休', w, '排休', w, '排休'])));
{ const h = c.renderCalendar('甲', '正職'), outs = [...h.matchAll(/cal-out"><div class="cal-cell-date">([^<]+)<\/div><div[^>]*>([^<]*)</g)].map(x => x[1] + x[2]).join(' ');
  t('跨月那幾天補滿整週', outs === '11/30休 1/1國 1/2✓ 1/3例', outs); t('跨月的休不計入統計', /例 1・休 1 天/.test(h), (h.match(/😴[^<]*/) || [''])[0]); }
{ const a = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'auto-schedule-core.js']), wk = ws => D.map(day => ({ week: ws, name: '甲', day, shift: '排休', actualHours: 0 }));
  const inp = p => ({ weekStr: '2026-W51', cfg: { staff: { 甲: { auto: true, term: ['7-15'], termDays: {} } }, demand: Object.fromEntries(D.map(d => [d, [{ from: 7, to: 15, need: 1, min: 1 }]])) }, emps: [{ name: '甲', role: '正職', base: 30000 }], weeks: { '2026-W50': wk('2026-W50') }, leaves: [], away: [], pastAway: p, catalog: ['7-15'], holidays: {}, opt: {} });
  const off = p => { const e = a.asGenerateDraft(inp(p)).perEmp.甲; return e.offTargetRaw != null ? e.offTargetRaw : e.offTarget; };
  const n0 = off([]), n1 = off(D.slice(0, 5).map(day => ({ week: '2026-W50', name: '甲', day, shift: '23-07', actualHours: 8 })));
  t('自動排班：上週去別店支援 5 天 → 本週應休變多', n1 > n0, n0 + '→' + n1); }
{ const a = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'rest-days.js', 'labor-record-core.js']);
  const row = (o) => Object.assign({ date: '2026-12-06', wd: '日', holName: '', schedTxt: w, off: false, cells: [], hours: null, notes: [], restLabel: '' }, o);
  const x = { name: '甲', emp: { name: '甲', role: '正職' }, law: [], sum: { days: 0, hours: 0, late: 0, lateMin: 0, miss: 0, holDays: 0, rest: 0, satSun: 8, noRest: 1, star: 1 }, rows: [row({ noRest: true, notes: ['⚠️ 本週無休（例假出勤）', '遲到 5 分'] }), row({ date: '2026-12-13', restLabel: '例假', star: true })] };
  const sd = { ym: '2026-12', store: '測試店', last: '2026-12-31' }, mgr = a.lrSheetHtml(sd, x, null), emp = a.lrSheetHtml(sd, x, null, true);
  t('員工端出勤表：沒有＊與無休提示，例假與其他備註照留', !/＊|無休|norest/.test(emp) && /<b>例假<\/b>/.test(emp) && /遲到 5 分/.test(emp));
  t('店長端出勤表照舊', /例假＊/.test(mgr) && /本週無休/.test(mgr) && /sh-norest/.test(mgr)); }
// 國調：1/1 → 1/6（2027-01 起）
{ const swap = (d, extra) => merge(week('2026-W53', '甲', ['指休', w, w, w, d, w, w]), { '2027-W01': D.map((day, i) => ({ name: '甲', day, shift: [w, w, '排休', w, w, '排休', '排休'][i], ...(i === 2 ? { holSwap: '2027-01-01' } : {}) })).concat(extra || []) });
  setH('2027-01', swap('排休')); let m = c.restMarks('甲');
  t('國調：1/1 變休、1/6 變國，那週不再少休', m.mark['2027-01-01'] === '例' && m.mark['2026-12-28'] === '休' && m.mark['2027-01-06'] === '國' && !m.week['2027-01-03'] && !m.week['2027-01-10'], JSON.stringify(m.mark) + JSON.stringify(m.week));
  t('國調：例休天數與國定假日天數', c.calcMonthOffDays('甲', '2027-01') === 3 && /國定假日放假<\/span><span class="salary-row-val">1 天/.test(c.restDetailRows('甲', 3)));
  const h = c.renderCalendar('甲', '正職'); t('月曆標出國調', /國調/.test(h) && /（已調）/.test(h));
  setH('2027-01', swap(w)); t('國調：1/1 上班不算國定假日上班', c.detectHolidayWork('甲', '2027-01').length === 0);
  setH('2027-01', swap(w, [{ name: '🆘待補1', day: '週三', shift: '15-23', supportEmp: '美德-甲', approvalStatus: 'approved' }]));
  t('調過去那天去支援 → 國調不算數', c.detectHolidayWork('甲', '2027-01').length === 1);
  setH('2027-01', { '2026-W53': [{ name: '甲', day: '週五', shift: w }, { name: '甲', day: '週三', shift: '排休', holSwap: '2027-01-01' }] });
  t('不可跨月調', c.detectHolidayWork('甲', '2027-01').length === 1);
  setH('2026-12', { '2026-W52': [{ name: '甲', day: '週五', shift: w }], '2026-W53': [{ name: '甲', day: '週三', shift: '排休', holSwap: '2026-12-25' }] });
  t('2026-12 不適用國調', c.detectHolidayWork('甲', '2026-12').length === 1); }
{ // 排班頁選單
  const a = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'schedule-v2-holswap.js']);
  const T = { '2026-09-25': '中秋節', '2026-12-25': '行憲紀念日', '2027-02-05': '甲節', '2027-02-08': '乙節' }, cell = (wk, day, emp = '甲') => ({ dataset: { emp, day, week: wk, holswap: '' } });
  Object.assign(a, { TW_HOLIDAYS_SCHED: T, dayNames: D, isPartTimeEmp: e => e.role === '工讀', weekDatesYmd: ws => { const [y, n] = ws.split('-W').map(Number), m0 = a.shiftDateAdd; let d = y + '-01-04'; while (a.shiftDayName(d) !== '週一') d = m0(d, -1); d = m0(d, (n - 1) * 7); return D.map((_, i) => m0(d, i)); } });
  a.document.getElementById = id => ({ value: id === 'weekSelector' ? '2027-W06' : '測試店', style: {} });
  a.appData = { employees: [{ name: '甲', role: '正職' }, { name: '乙', role: '工讀' }], records: [], allStoresRecords: [] };
  const o = (...x) => a.hsOptions(cell(...x)).join();
  t('選單：列當月國定假日', o('2027-W06', '週三') === '2027-02-05,2027-02-08', o('2027-W06', '週三'));
  t('選單：國定假日當天、當月沒有、工讀、待補列、2027 年以前都不顯示', !o('2027-W06', '週一') && !o('2027-W10', '週三') && !o('2027-W06', '週三', '乙') && !o('2027-W06', '週三', '🆘待補1') && !o('2026-W52', '週三'));
  a.appData.records = [{ name: '甲', week: '2027-W06', day: '週二', shift: '排休', holSwap: '2027-02-08' }];
  t('選單：已調走的不再列', o('2027-W06', '週三') === '2027-02-05' && o('2027-W06', '週二') === '2027-02-05,2027-02-08'); }
{ // 自動排班：有國定假日的那週，正職例休至少 2 天、不靠國定假日湊；平常的週不變
  const a = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'auto-schedule-core.js']), H2 = { '2027-01-22': '測試節' }, one = [{ from: 7, to: 15, need: 1, min: 1 }];
  const past = off => Object.fromEntries(['2027-W01', '2027-W02'].map(k => [k, D.map((day, i) => ({ week: k, name: '甲', day, shift: i < off ? '排休' : '7-15', actualHours: i < off ? 0 : 8 }))]));
  const go = (hol, weeks) => { const x = a.asGenerateDraft({ weekStr: '2027-W03', cfg: { staff: { 甲: { auto: true, term: ['7-15'], termDays: {} } }, demand: Object.fromEntries(D.map(d => [d, one])) }, emps: [{ name: '甲', role: '正職', base: 30000 }], weeks, leaves: [], away: [], catalog: ['7-15'], holidays: hol, opt: {} }); return { t: x.perEmp.甲.offTarget, row: x.state[0], offs: x.perEmp.甲.offs }; };
  const h = go(H2, past(5)), n = go({}, past(5)), rest = h.row.filter((s, i) => s === '排休' && i !== 4).length;
  t('自動排班：國定假日那週例休排滿 2 天（不含國定假日）', h.t === 2 && rest === 2 && h.offs === 2, JSON.stringify(h));
  t('自動排班：平常的週照原本攤法', n.t === 1, JSON.stringify(n));
  const sw = past(2); sw['2027-W04'] = [{ week: '2027-W04', name: '甲', day: '週三', shift: '排休', holSwap: '2027-01-22' }]; sw['2027-W03'] = [{ week: '2027-W03', name: '甲', day: '週五', shift: '排休' }];
  t('自動排班：國調走的國定假日放假算例休', go(H2, sw).offs >= 1 && go(H2, sw).offs === go(H2, sw).row.filter(s => s === '排休').length); }
{ // 自動排班：正職的休假要分散，不擠在同一天；每人例休天數不變
  const a = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'auto-schedule-core.js']), N = ['甲', '乙', '丙', '丁'];
  const go = k => { const x = a.asGenerateDraft({ weekStr: '2027-W11', cfg: { staff: Object.fromEntries(N.map(n => [n, { auto: true, term: ['7-15'], termDays: {} }])), demand: Object.fromEntries(D.map(d => [d, [{ s: 7, e: 15, n: 1 }]])) }, emps: N.map(name => ({ name, role: '正職', base: 30000 })), weeks: {}, leaves: [{ empName: '甲', date: '2027-03-15', type: 'off', shift: 'full' }, { empName: '乙', date: '2027-03-15', type: 'off', shift: 'full' }], away: [], catalog: ['7-15'], holidays: {}, opt: { weights: k == null ? undefined : { crowd: k } } }); return { day: D.map((_, i) => x.state.filter(r => /休/.test(r[i])).length), off: N.map(n => x.perEmp[n].offs), row: x.state }; };
  const on = go(), off = go(0);
  t('自動排班：正職休假分散，每人例休不變、劃休照給', Math.max(...on.day) <= 2 && on.day[0] === 2 && on.off.join() === off.off.join() && on.row[0][0] === '指休' && on.row[1][0] === '指休', JSON.stringify([on.day, off.day, on.off])); }
(async () => { // 結算前先對齊國定假日補休；失敗不可打開結算
  let calls = 0, fail = false, opened = 0;
  Object.assign(c, { alert() {}, showLoading() {}, hideLoading() {}, openModal() { opened++; }, showToast() {} });
  c.firebase.app = () => ({ functions: () => ({ httpsCallable: n => async d => { calls++; if (n !== 'alignHolidayComp' || d.ym !== c.__ym) throw new Error('參數錯'); if (fail) throw new Error('x'); return { data: { ok: true } }; } }) });
  const go = async (ym, st) => { c.__ym = ym; vm.runInContext(`currentMonth='${ym}';salaryData={status:'${st}',records:[]};`, c); return c.alignBeforeSettle(); };
  const r1 = await go('2027-01', 'draft'), r2 = await go('2027-01', 'submitted'), n = calls; fail = true;
  const r3 = await go('2027-01', 'draft'), n3 = calls, r4 = await go('2026-12', 'draft'), r5 = await go('2027-01', 'published');
  c.currentUser = {}; vm.runInContext("currentMonth='2027-01';salaryData={status:'draft',records:[]};", c); await c.openLeaveSettleModal('甲').catch(() => {}); await c.openExpirySettleModal('甲').catch(() => {});
  t('結算前先算進國定假日補休；失敗不開結算；12 月與已發布不呼叫', r1 && r2 && n === 2 && !r3 && r4 && r5 && n3 === 3 && opened === 0, [r1, r2, n, r3, n3, r4, r5, opened].join());
  done();
})();
