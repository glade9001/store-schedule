// 補休年底遞延／結算流程（2026-12-30）：全用假資料、記憶體資料庫，不碰正式資料
const fs = require('fs'), vm = require('vm'), L = require('./lib.js');
const { ok, bad, done } = L;
const store = {};   // path → data
const clone = x => JSON.parse(JSON.stringify(x));
const merge = (p, d) => { const o = store[p] = store[p] || {}; for (const [k, v] of Object.entries(d)) o[k] = v && v.__union ? [...(o[k] || []), ...clone(v.__union)] : clone(v); };
const snap = p => ({ id: p.split('/').pop(), exists: !!store[p], data: () => store[p] && clone(store[p]) });
const doc = p => ({ get: async () => snap(p), set: async (d, o) => { if (!(o && o.merge)) store[p] = {}; merge(p, d); }, update: async d => merge(p, d), collection: c => coll(p + '/' + c) });
const coll = p => ({ doc: id => doc(p + '/' + id), get: async () => { const ds = Object.keys(store).filter(k => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/')).map(snap); return { docs: ds, size: ds.length, empty: !ds.length, forEach: f => ds.forEach(f) }; } });
const alerts = [];
const extra = { addEventListener() {}, alert: m => alerts.push(m), confirm: () => true, prompt: () => '測試' };
const run = (c, s) => vm.runInContext(s, c);
const E = 'employees/甲';
const earn = (date, days) => merge(`${E}/leaveLog/${date.slice(0, 7)}`, { records: { __union: [{ type: 'comp_earn', date, days, source: 'holiday' }] } });

(async () => {
  const files = fs.readFileSync(L.ROOT + '/salary.html', 'utf8').match(/<script src="([^":]+\.js)[^"]*"/g).map(x => x.match(/src="([^"?]+)/)[1]).filter(f => !/firebase-init|^auth/.test(f));
  const front = (fl) => { const c = L.loadFront(fl, { ...extra }); c.db = { collection: coll }; c.firebase = { firestore: { FieldValue: { arrayUnion: (...a) => ({ __union: a }) } } }; return c; };
  const openSalary = async () => {
    const s = front(files);
    s.__e = [{ name: '甲', role: '正職', status: '在職' }];
    s.__s = clone(store['sal'] || { status: 'draft', records: [{ empName: '甲', role: '正職', baseSalary: 30000, fullAttendBonus: 0 }] });
    run(s, `currentUser={permission:'manager',empName:'店長',store:'測'};currentStore='測';currentMonth='2026-12';empList=__e;salaryData=__s;autoSaveDraft=async()=>{};loadSalaryData=async()=>{};renderExpirySettleBanner=()=>{};`);
    await run(s, 'loadLeaveData()');
    return s;
  };
  const items = s => JSON.parse(run(s, `JSON.stringify(expiryItemsOf('甲'))`));
  const settle = async (s, amt) => {
    run(s, `_exEmp='甲';_exItems=expiryItemsOf('甲')`);
    const el = s.document.getElementById('exAmount'); el.value = String(amt); el.dataset = { calc: String(amt) };
    await run(s, 'confirmExpirySettle()'); store['sal'] = clone(run(s, 'salaryData'));
  };
  const eq = (n, a, b) => JSON.stringify(a) === JSON.stringify(b) ? ok(n) : bad(n, `得到 ${JSON.stringify(a)}，應為 ${JSON.stringify(b)}`);
  const paid = () => store['sal'].records[0].compLeaveEncash;

  console.log('補休年底遞延／結算');
  earn('2026-10-10', 1); earn('2026-10-25', 2); store[`${E}/comp/2026`] = { earned: 3, used: 0 };
  let s = await openSalary();
  eq('第一次列出 3 天', items(s).map(i => [i.key, i.days]), [['comp:2026', 3]]);
  const stale = await openSalary();                       // 另一個視窗，結算前就開著
  await settle(s, 3000);
  eq('第一次結算計入 3000', paid(), 3000);
  s = await openSalary(); eq('結算後不再列出', items(s), []);
  const before = store['sal']; alerts.length = 0; await settle(stale, 3000); store['sal'] = before;
  eq('舊視窗重複結算被擋、帳本不多扣', [alerts.length, store[`${E}/comp/2026`].earned], [1, 0]);

  earn('2026-12-25', 1); store[`${E}/comp/2026`].earned = 1;
  s = await openSalary(); eq('結算後又發的 1 天列得出來', items(s).map(i => [i.key, i.days]), [['comp:2026#2', 1]]);
  const s2 = await openSalary(); await settle(s, 1000); eq('第二次只加新增的 1 天', paid(), 4000);
  const b2 = store['sal']; alerts.length = 0; await settle(s2, 1000); store['sal'] = b2;
  eq('第二次也擋得住重複', [alerts.length, store[`${E}/comp/2026`].earned], [1, 0]);

  earn('2026-12-26', 1); store[`${E}/comp/2026`].earned = 1;
  const s3 = await openSalary();                          // 開著薪資頁時，別人按了遞延
  const lv = front(['leave-rules.js', 'leave-passbook.js', 'leave-page.js']);
  run(lv, `currentUser={permission:'manager',empName:'店長',store:'測'};currentTab='detail';today=()=>'2026-12-30';empList=[{name:'甲',role:'正職'}]`);
  const load = async () => { await run(lv, `loadEmpBatches('甲')`); await run(lv, `loadEmpComp('甲')`); };
  // 特補休頁用「現在的年份」讀資料；測試日期固定在 2026，跨年後仍要能跑
  const RealDate = Date; lv.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : ['2026-12-30T10:00:00+08:00'])); } };
  await load();
  eq('遞延前有提醒', run(lv, `getExpiringComp('甲').length`), 1);
  lv.document.getElementById('csEmpName').value = '甲'; lv.document.getElementById('csCompYear').value = '2026'; lv.document.getElementById('csCanCarry').value = '1';
  await run(lv, 'doCompCarry()');
  eq('遞延後提醒消失、天數不變', [run(lv, `getExpiringComp('甲').length`), store[`${E}/comp/2026`].carried, store[`${E}/comp/2026`].earned], [0, true, 1]);
  run(lv, `pbTab='comp'`); eq('存摺寫出已遞延', /已遞延，2027\/12\/31/.test(run(lv, `renderPassbook('甲',true)`)), true);
  eq('薪資頁不再列出已遞延的', items(await openSalary()), []);
  const b3 = store['sal']; alerts.length = 0; await settle(s3, 1000); store['sal'] = b3;
  eq('舊視窗不能把已遞延的折現', [alerts.length, store[`${E}/comp/2026`].earned], [1, 1]);
  await run(lv, `undoCompCarry('甲',2026)`);
  eq('取消遞延後兩邊都回來', [run(lv, `getExpiringComp('甲').length`), items(await openSalary()).map(i => i.key)], [1, ['comp:2026#3']]);

  // ── 跨年：去年沒處理的補休（2027 年 1 月）──
  const at = (c, iso) => { c.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } }; };
  at(lv, '2027-01-05T10:00:00+08:00'); run(lv, `today=()=>'2027-01-05'`);
  merge(`${E}/leaveLog/2027-01`, { records: { __union: [{ type: 'comp_earn', date: '2027-01-01', days: 1, source: 'holiday' }] } }); store[`${E}/comp/2027`] = { earned: 1, used: 0 };
  await load();
  eq('跨年後特補休頁列逾期', JSON.parse(run(lv, `JSON.stringify(getExpiringComp('甲').map(x=>[x.type,x.year,x.remaining,x.canCarry]))`)), [['overdue', 2026, 1, true]]);
  store['sal'] = null; delete store['sal'];
  const jan = async () => { const x = await openSalary(); run(x, `currentMonth='2027-01'`); await run(x, 'loadLeaveData()'); return x; };
  let j = await jan();
  eq('1 月薪資頁列逾期', items(j).map(i => [i.key, i.days]), [['comp:2026#3', 1]]);
  const snap0 = clone(store);
  await settle(j, 1000);
  eq('逾期結算：錢進 1 月、只扣去年的', [paid(), store[`${E}/comp/2026`].earned, store[`${E}/comp/2027`].earned, run(j, `compDataMap['甲'].current.earned`)], [1000, 0, 1, 1]);
  eq('結算後不再列', items(await jan()), []);
  Object.keys(store).forEach(k => delete store[k]); Object.assign(store, snap0);
  store[`${E}/compUsage/2027-01-03`] = { date: '2027-01-03' };
  await load();
  lv.document.getElementById('csCompYear').value = '2026';
  await run(lv, 'doCompCarry()');
  eq('逾期補辦遞延：今年已休的先扣遞延', [run(lv, `getExpiringComp('甲').length`), store[`${E}/comp/2026`].carriedUsed, store[`${E}/comp/2027`].used, run(lv, `getBooks('甲').comp.balance`)], [0, 1, 0, 1]);

  // ── 修改到職日：已結算／遞延的批次不能刪 ──
  let nid = 0; const wbOps = [];
  lv.db.batch = () => { const q = []; return { delete: r => q.push(() => delete store[r.path]), set: (r, d, o) => q.push(() => { if (!(o && o.merge)) store[r.path] = {}; merge(r.path, d); }), commit: async () => { q.forEach(f => f()); wbOps.push(q.length); } }; };
  const path = (p) => { const d = doc(p); d.path = p; d.collection = c => pcoll(p + '/' + c); d.get = async () => { const x = snap(p); x.ref = d; return x; }; return d; };
  const pcoll = p => { const c = coll(p), q = { doc: id => path(p + '/' + (id || 'new' + (++nid))), where: () => ({ get: async () => ({ docs: [], forEach() {} }) }), get: async () => { const r = await c.get(); r.docs.forEach(x => { x.ref = path(p + '/' + x.id); }); return r; } }; return q; };
  lv.db.collection = pcoll;
  const batches = () => Object.keys(store).filter(k => k.startsWith(`${E}/leaveBatches/`)).sort();
  const setHire = async d => { lv.document.getElementById('hireDateEmpName').value = '甲'; lv.document.getElementById('hireDateInput').value = d; await run(lv, 'saveHireDate()'); };
  store[`${E}/leaveBatches/a`] = { label: '滿6個月', grantDate: '2026-01-01', expireDate: '2026-06-30', days: 3, used: 0, settled: true, settledDays: 3 };
  store[`${E}/leaveBatches/b`] = { label: '滿1年', grantDate: '2026-07-01', expireDate: '2027-06-30', days: 7, used: 0, settled: false, carried: false };
  await setHire('2025-06-01');
  eq('有結算過：只改到職日、批次不動', [batches().length, store[`${E}/leaveBatches/a`].settled, store[`${E}/leaves/2027`].hireDate], [2, true, '2025-06-01']);
  store[`${E}/leaveBatches/a`].settled = false;
  await setHire('2025-07-01');
  eq('沒結算過：照舊重建', [batches().length, store[`${E}/leaveBatches/a`] === undefined], [2, true]);

  // ── 讀取失敗不能顯示成 0 天 ──
  const good = lv.db.collection; lv.db.collection = () => { throw new Error('offline'); };
  const cw = console.warn; console.warn = () => {}; await load(); console.warn = cw;
  eq('讀取失敗有標記', run(lv, `isLoadFail('甲')`), true);
  lv.db.collection = good; await load();
  eq('重試成功就清掉', run(lv, `isLoadFail('甲')`), false);
  const f = await openSalary(); run(f, `leaveLoadFail.add('甲');alignBeforeSettle=async()=>true;loadLeaveData=async()=>{}`); alerts.length = 0;
  await run(f, `openExpirySettleModal('甲')`); eq('薪資頁沒讀齊不給結算', alerts.length, 1);
  done();
})().catch(e => { console.error(e); process.exit(1); });
