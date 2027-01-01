// ④ 資料健檢（正式資料、唯讀）：只抓「一定不該發生」的不一致；提醒類只列警告。也是「資料健檢員」每月跑的那支。
// 來源：2026-10-15 盤點實際抓到的問題（國定假日補休被吃掉、統計欄漂、特休批次沒建、團購份數）。
const fs = require('fs'), path = require('path'), vm = require('vm');
const { ROOT, list, group, getDoc, fakeDb, ok, bad, warn, tag } = require('./lib');
const STORES = ['美德', '聯鑫', '錦花'];
const SU = {}; vm.createContext(SU); vm.runInContext(fs.readFileSync(path.join(ROOT, 'shift-utils.js'), 'utf8'), SU);
const WD = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
const OFF = ['排休', '指休', '特休', '補休', '清空', ''];

async function groupbuy() {
  const camps = await list('gb_campaigns'), orders = await list('gb_orders');
  const sum = {}, byStore = {};
  orders.forEach(o => { const d = o.data; if (!['active', 'picked_up'].includes(d.status)) return;
    sum[d.campaign_id] = (sum[d.campaign_id] || 0) + (d.qty || 0);
    const b = byStore[d.campaign_id] = byStore[d.campaign_id] || {}; b[d.store] = (b[d.store] || 0) + (d.qty || 0); });
  const issues = [];
  camps.forEach(c => { const d = c.data; if (d.purged_at) return;
    const real = sum[c.id] || 0;
    if ((d.ordered_qty || 0) !== real) issues.push(`${d.title || c.id} 已訂 ${d.ordered_qty || 0}、訂單合計 ${real}`);
    if (d.stock != null && real > d.stock) issues.push(`${d.title || c.id} 超賣 ${real}>${d.stock}`);
    const obs = d.ordered_by_store || {}, rb = byStore[c.id] || {};
    for (const k of new Set([...Object.keys(obs), ...Object.keys(rb)])) if ((obs[k] || 0) !== (rb[k] || 0)) { issues.push(`${d.title || c.id} ${k} 份數 ${obs[k] || 0}≠${rb[k] || 0}`); break; } });
  issues.length ? bad('團購份數與訂單', issues.join('；')) : ok('團購份數與訂單', camps.length + ' 檔');
}

// 特休／補休統計欄：用後端 recomputeLeaveStats 同一份程式（從 functions/leave.js 抽出來）唯讀重算，看有沒有漂
async function leaveStats() {
  const src = fs.readFileSync(path.join(ROOT, 'functions/leave.js'), 'utf8');
  const code = src.slice(src.indexOf('async function recomputeLeaveStats'), src.indexOf('const leaveStatsTrigger'));
  const changes = [];
  const db = fakeDb();
  db.runTransaction = async fn => fn({
    get: async r => r.where ? r.get() : r.get(),   // 集合有 where（collRef），文件沒有
    set: (r, d) => changes.push(r.path + ' ' + JSON.stringify(d)),
  });
  // fakeDb 的 collRef.get 回傳 docs 帶 ref；文件 snapshot 也帶 ref
  const ctx = { console, Promise, Date, parseInt, parseFloat, String, Math }; vm.createContext(ctx); vm.runInContext(code, ctx);
  const emps = new Set();
  for (const c of ['leaveLog', 'compUsage', 'annualUsage', 'leaveBatches']) (await group(c)).forEach(d => { const p = d.path.split('/'); if (p[0] === 'employees') emps.add(p[1]); });
  const y = String(new Date().getFullYear()), drift = [];
  for (const e of emps) { const n = changes.length; await ctx.recomputeLeaveStats(db, e, y); if (changes.length > n) drift.push(tag(e)); }
  drift.length ? bad('特休／補休統計欄', `${drift.length} 人和帳本不一致（後端觸發器應該要自動校正）：${drift.join('、')}`) : ok('特休／補休統計欄', emps.size + ' 人一致');
}

// 國定假日補休：已同步過的週（holidayCompSync），用「目前的班表」重算每位正職該有幾天，跟帳本淨額比（2026-12-06 加強）。
// 規則同後端 syncHolidayCompForWeek：看三店班表（含 approved 的跨店支援）、工讀不發、有上班＝1／沒上班＝0。
// 原本只檢查「同步時發的後來有沒有被撤銷」，抓不到「發布後改班、補休沒跟著調」（美德國慶日就是這樣漏掉的）。
async function holidayComp() {
  const synced = await list('holidayCompSync');
  const paidC = {}, paid = async (st, ym) => { const k = st + ym; if (!(k in paidC)) paidC[k] = ['submitted', 'approved', 'published'].includes((((await getDoc(`stores/${st}/salary/${ym}`)) || {}).data || {}).status); return paidC[k]; }; // 2027-01 起送出薪資才發：已送出的月份才檢查
  if (!synced.length) { ok('國定假日補休', '還沒有同步過的週'); return; }
  const net = {}, late = {};
  (await group('leaveLog')).forEach(d => { const p = d.path.split('/'); if (p[0] !== 'employees') return;
    (d.data.records || []).forEach(r => { if (!(r.source === 'holiday' || String(r.note || '').includes('國定假日'))) return;
      const k = p[1] + '|' + r.date, n = parseFloat(r.days) || 1;
      if (r.type === 'comp_earn' && r.ts > Date.parse(r.date) + 90 * 864e5) late[k] = 1;   // 過了 90 天才發：多半是年份算錯（2026-12 有 9 筆 2027 元旦被發成 2026 元旦）
      net[k] = (net[k] || 0) + (r.type === 'comp_earn' ? n : r.type === 'comp_cancel' ? -n : 0); }); });
  const holCache = {}, holOf = async y => holCache[y] || (holCache[y] = (((await getDoc(`settings/holidays/years/${y}`)) || {}).data || {}).dates || {});
  const HOFF = ['排休', '指休', '特休', '補休', '清空', ''];
  // 跨店支援要看所有門市（同後端 getAllStores，讀系統設定；Codex 12/6）
  const allStores = ((((await getDoc('settings/globalConfig')) || {}).data || {}).stores || STORES).filter(x => x && x !== '人力支援');
  const miss = [];
  const salOf = {}; // 當月薪資身分（同後端 holIsPartTime ③）
  for (const s of synced) {
    const { store, weekStr } = s.data;
    const [y, w] = weekStr.split('-W').map(Number);
    const jan4 = new Date(Date.UTC(y, 0, 4)), mon = new Date(jan4); mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7);
    const dates = WD.map((_, i) => { const d = new Date(mon); d.setUTCDate(mon.getUTCDate() + i); return d.toISOString().slice(0, 10); });
    const hol = Object.assign({}, ...(await Promise.all([...new Set(dates.map(d => d.slice(0, 4)))].map(holOf))));
    const holDays = [];
    for (const x of dates.map((d, i) => ({ d, day: WD[i] }))) if (hol[x.d] && (x.d < '2027-01' || await paid(store, x.d.slice(0, 7)))) holDays.push(x);
    if (!holDays.length) continue;
    const working = new Set();
    for (const st of allStores) {
      const wk = await getDoc(`stores/${st}/weeks/${weekStr}`);
      ((wk && wk.data && wk.data.records) || []).forEach(r => {
        if (!r || HOFF.includes(String(r.shift || '').trim())) return;
        const di = WD.indexOf(r.day); if (di < 0) return;
        for (const h of holDays) {
          if (!SU.holShiftCounts(h.d, st, dates[di], r.shift)) continue;   // 平常＝同一天；含單次特例（shift-utils.js）
          if (r.name && !String(r.name).startsWith('🆘')) working.add(r.name + '|' + h.day);
          if (r.approvalStatus === 'approved' && typeof r.supportEmp === 'string' && r.supportEmp.includes('-')) working.add(r.supportEmp.slice(r.supportEmp.indexOf('-') + 1) + '|' + h.day);
        }
      });
    }
    for (const e of await list(`stores/${store}/employees`)) {
      const d = e.data, name = e.id;
      if (d.payAsPartTime || String(d.role || '').includes('工讀')) continue;
      for (const h of holDays) {
        const sk = store + '|' + h.d.slice(0, 7);
        if (!salOf[sk]) salOf[sk] = (((await getDoc(`stores/${store}/salary/${h.d.slice(0, 7)}`)) || {}).data || {}).records || [];
        const sr = salOf[sk].find(x => x.empName === name);
        if ((d.partTimeFrom && d.partTimeFrom <= h.d && d.partTimeFrom > new Date().toISOString().slice(0, 10)) || (sr && h.d >= '2026-12' && (sr.payAsPartTime || sr.role === '工讀'))) continue;
        const want = working.has(name + '|' + h.day) ? 1 : 0, have = net[name + '|' + h.d] || 0;
        if (have !== want && !(want === 1 && have > 1)) miss.push(`${store} ${h.d} ${tag(name)} 班表${want ? '有上班' : '沒上班'}、補休 ${have} 天`);
      }
    }
  }
  Object.keys(late).filter(k => net[k] > 0).forEach(k => miss.push(`${k.split('|')[1]} ${tag(k.split('|')[0])} 過了 90 天才發放`));
  // 領工讀薪水（有國定假日加給）又有補休＝給兩次。2026-12 起查（10 月那筆使用者決定不追回）
  for (const st of STORES) for (const m of await list(`stores/${st}/salary`)) {
    if (m.id < '2026-12') continue;
    const hol = Object.keys(await holOf(m.id.slice(0, 4))).filter(d => d.startsWith(m.id));
    (m.data.records || []).filter(r => (r.payAsPartTime || r.role === '工讀') && +r.holidayHours > 0).forEach(r => hol.forEach(d => { if (net[r.empName + '|' + d] > 0) miss.push(`${st} ${d} ${tag(r.empName)} 加給與補休重複`); }));
  }
  miss.length ? bad('國定假日補休', '班表和補休對不上：' + miss.join('、')) : ok('國定假日補休', synced.length + ' 週與班表一致');
}

// 提醒類：正職週年後還沒建特休批次（首頁會持續提醒店長）
async function annualBatches() {
  const batches = {}; (await group('leaveBatches')).forEach(d => { const p = d.path.split('/'); (batches[p[1]] = batches[p[1]] || []).push(d.data.grantDate); });
  // 到期日要是「隔年（滿6個月那批是半年後）同日的前一天」；剛好同日＝多寫 1 天，會晚一個月才結算（2026-12-30）
  const over = (await group('leaveBatches')).filter(d => { const g = d.data.grantDate, x = d.data.expireDate; if (!g || !x || d.data.settled) return false;
    return [6, 12].some(m => { const t = new Date(g); t.setMonth(t.getMonth() + m); return t.toISOString().slice(0, 10) === x; }); });
  over.length ? bad('特休批次到期日', `多寫 1 天：${over.map(d => tag(d.path.split('/')[1]) + ' ' + d.data.expireDate).join('、')}`) : ok('特休批次到期日');
  const hire = {}; (await group('leaves')).sort((a, b) => a.id.localeCompare(b.id)).forEach(d => { if (d.data.hireDate) hire[d.path.split('/')[1]] = d.data.regularDate && d.data.regularDate > d.data.hireDate && d.data.regularDate <= new Date().toISOString().slice(0, 10) ? d.data.regularDate : d.data.hireDate; });   // 最新年度的為準
  const add = (ds, m) => { const d = new Date(ds + 'T00:00:00'); d.setMonth(d.getMonth() + m); return d; };
  const today = new Date(), late = [];
  for (const s of STORES) for (const e of await list(`stores/${s}/employees`)) {
    const x = e.data; if (['離職', '調走'].includes(x.status) || x.retireDate || x.partTimeFrom || x.payAsPartTime || String(x.role || '').includes('工讀')) continue;
    const h = hire[e.id] || x.startDate; if (!h) continue;
    for (const m of [6, ...Array.from({ length: 30 }, (_, i) => 12 * (i + 1))]) {
      const a = add(h, m); if (a > today) break;
      if ((today - a) / 864e5 > 180) continue;
      if (!(batches[e.id] || []).some(g => g && Math.abs((new Date(g) - a) / 864e5) <= 31)) late.push(`${s} ${tag(e.id)} ${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, '0')}-${String(a.getDate()).padStart(2, '0')}`);
    }
  }
  late.length ? warn('正職特休批次', `${late.length} 筆週年到了還沒建：${late.join('、')}`) : ok('正職特休批次');
}

// 提醒類：近 30 天每日營業數字怪（客單 <20 或 >300、超過 100 萬）
async function dailySales() {
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), odd = [];
  for (const s of STORES) for (const d of await list(`stores/${s}/dailySales`)) {
    if (d.id < since) continue; const x = d.data;
    const t = x.customers ? x.sales / x.customers : null;
    if (x.sales > 1e6 || (t != null && (t < 20 || t > 300))) odd.push(`${s} ${d.id} 營業額 ${x.sales}、來客 ${x.customers}`);
  }
  odd.length ? warn('每日營業數字', odd.join('；')) : ok('每日營業數字（近 30 天）');
}

// 特補休頁「存摺」（leave-passbook.js）的餘額要跟權威算法一致：
//   補休＝comp-avail.js（劃休頁、首頁用的同一份，含「國定假日還沒到」天數）；
//   特休（沒結清過的人）＝未結清批次天數 − 特休逐日帳本天數。
// 存摺是畫面上唯一的數字，跟別頁對不上店長就不知道該信哪個（2026-10-26 改版前就是這樣）。
async function passbook() {
  const L = require('./lib');
  const ctx = L.loadFront(['leave-rules.js', 'comp-avail.js', 'leave-passbook.js']);
  const now = new Date(), today = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10), Y = today.slice(0, 4);
  const names = new Set();
  for (const c of ['leaveBatches', 'annualUsage', 'compUsage', 'leaveLog']) (await group(c)).forEach(d => { const p = d.path.split('/'); if (p[0] === 'employees') names.add(p[1]); });
  const issues = [];
  for (const n of names) {
    const [bs, au, cu, ld, prev] = await Promise.all([list(`employees/${n}/leaveBatches`), list(`employees/${n}/annualUsage`), list(`employees/${n}/compUsage`),
      list(`employees/${n}/leaveLog`), getDoc(`employees/${n}/comp/${+Y - 1}`)]);
    const logs = []; ld.forEach(d => (d.data.records || []).forEach(r => logs.push({ ym: d.id, ...r })));
    const B = bs.map(b => ({ id: b.id, ...b.data })), use = x => x.map(u => u.data.date ? u.data : { date: u.id });
    const A = ctx.pbAnnualBook({ batches: B, usage: use(au), logs, schedule: [], today });
    const C = ctx.pbCompBook({ logs, usage: use(cu), prev: prev ? prev.data : {}, year: Y, today });
    const av = await ctx.caCompAvailability(n);
    if (C.balance !== av.balance || C.pending !== av.balance - av.effective) issues.push(`${tag(n)} 補休 存摺 ${C.balance}≠${av.balance}`);
    if (!B.some(b => b.settled)) { const want = B.reduce((s, b) => s + (+b.days || 0), 0) - au.length; if (A.balance !== want) issues.push(`${tag(n)} 特休 存摺 ${A.balance}≠${want}`); }
  }
  issues.length ? bad('特補休存摺餘額', issues.join('；')) : ok('特補休存摺餘額', names.size + ' 人與劃休頁／帳本一致');
}

// 離職日（含）之後、今天以後還有班（離職時自動清班沒清完的殘留）。過去的班不算（歷史資料不動）。
async function retiredShifts() {
  const src = fs.readFileSync(path.join(ROOT, 'schedule-draw.js'), 'utf8');
  const c = { Date, String, Number }; vm.createContext(c); vm.runInContext(src.match(/function _drawCellDate[\s\S]*?\n}\n/)[0], c);
  const ret = {};
  for (const s of STORES) (await list(`stores/${s}/employees`)).forEach(e => { if (e.data.status === '離職' && e.data.retireDate) ret[`${s}-${e.id}`] = e.data.retireDate; });
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), hits = [];
  for (const s of STORES) for (const w of await list(`stores/${s}/weeks`)) (w.data.records || []).forEach(r => {
    const dt = c._drawCellDate(w.id, WD.indexOf(r.day)); if (!dt || dt < today) return;
    const rd = ret[`${s}-${r.name}`]; if (rd && dt >= rd) hits.push(`${s} ${tag(r.name)} ${dt} ${r.shift || ''}`);
    const sd = r.supportEmp && ret[r.supportEmp]; if (sd && dt >= sd) hits.push(`${s} 支援 ${tag(r.supportEmp.split('-')[1])} ${dt}`);
  });
  hits.length ? bad('離職後還有班', hits.slice(0, 10).join('；') + (hits.length > 10 ? ` …共 ${hits.length} 格` : '')) : ok('離職後還有班', '0 格');
}

module.exports = async function run() {
  console.log('④ 資料健檢（正式資料、唯讀）');
  await groupbuy(); await leaveStats(); await holidayComp(); await annualBatches(); await passbook(); await dailySales(); await retiredShifts();
};
if (require.main === module) module.exports().then(() => require('./lib').done(), e => { console.error(e); process.exit(1); });
