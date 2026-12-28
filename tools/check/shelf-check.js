// 即期品檢查表（shelf-check-core.js／shelf-check-page.js）：假資料，不連線
const { loadFront, ok, bad, done } = require('./lib'), vm = require('vm');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const D = {}; let fail = false, auto = 0;   // 假資料庫：path → data
const ref = p => ({ path: p, id: p.split('/').pop(), collection: c => col(p + '/' + c), get: async () => ({ exists: !!D[p], data: () => JSON.parse(JSON.stringify(D[p])) }), set: async (x, o) => { D[p] = o && o.merge ? { ...D[p], ...x } : x; } });
const col = p => ({ doc: id => ref(p + '/' + (id || 'ev' + (++auto))) });
const db = { collection: col, runTransaction: async f => { if (fail) throw new Error('offline'); const w = []; await f({ get: r => r.get(), set: (r, x) => w.push(() => { D[r.path] = x; }), update: (r, x) => w.push(() => Object.assign(D[r.path], x)), delete: r => w.push(() => delete D[r.path]) }); w.forEach(x => x()); } };
const c = loadFront(['shelf-check-core.js', 'shelf-check-page.js'], { confirm: () => true });
c.db = c.window.db = db;
const run = s => vm.runInContext(s, c), P = 'stores/美德/config/shelfCheck';
const st = (thru, d) => { const x = c.shState(thru ? { thru } : null, d); return x.st + ' ' + c.shMonths(x.from, x.to); };
t('第一次：1 月連當月一起挑 1、2、3 月', st('', '2027-01-05') === 'late 1、2、3 月', st('', '2027-01-05'));
t('1 月挑到 3 月底 → 2 月不用看、3 月挑 4、5 月', st('2027-03', '2027-02-28').startsWith('ok') && st('2027-03', '2027-03-01') === 'due 4、5 月');
t('拖到 4 月 → 挑 4、5、6 月，不漏', st('2027-03', '2027-04-02') === 'late 4、5、6 月');
t('跨年：12 月挑 1、2 月', st('2026-12', '2026-12-28') === 'due 1、2 月', st('2026-12', '2026-12-28'));
const L = c.shDefault();
t('預設 45 架，沒有鮮食、乳品、3C、襪子，有文具；名稱代號不重複', L.length === 45 && !L.some(s => /鮮食|乳品|3C|襪子/.test(s.name)) && L.some(s => s.name === '文具') && new Set(L.map(s => s.name)).size === 45 && new Set(L.map(s => s.id)).size === 45, L.length);
const R = c.shRows({ shelves: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }, { id: 'c', name: 'c' }, { id: 'd', name: 'd', off: true }, { id: 'e', name: 'e' }], last: { a: { date: '2027-01-20', thru: '2027-03' }, b: { date: '2027-01-02', thru: '2027-03' }, e: { date: '2027-02-10', thru: '2027-04' } } }, '2027-03-05');
t('排序：從沒看過 → 最久沒看 → 其他；停用的不列', R.todo.map(r => r.id).join() === 'c,b,a' && R.done.map(r => r.id).join() === 'e');
(async () => {
  c.shToday = () => '2027-01-05';
  run("shUser = { permission: 'employee', store: '美德', empName: '甲', displayName: '甲' }; shStore = '美德'");
  await c.shLoad(); await c.shTick('s20');
  const l = () => D[P].last.s20, evs = () => Object.keys(D).filter(k => k.includes('/shelfChecks/')).length;
  t('打勾：記下誰、哪天、挑到 3 月，並留一筆紀錄', l().by === '甲' && l().thru === '2027-03' && l().date === '2027-01-05' && D[P].shelves.length === 45 && evs() === 1);
  run("shUser.displayName = '乙'"); await c.shTick('s20');
  t('另一人再勾同一架 → 不重複記，還是甲', l().by === '甲' && evs() === 1);
  t('首頁剩 44 架；別家店不讀不顯示', (await c.shHome('美德')).n === 44 && (await c.shHome('聯鑫')) === null);
  c.shToday = () => '2027-03-02'; await c.shLoad(); await c.shTick('s20');
  t('3 月再勾 → 挑到 5 月；取消回到甲那筆', l().thru === '2027-05' && (await c.shUndo('s20'), l().by === '甲' && l().thru === '2027-03' && evs() === 1));
  await c.shUndo('s20'); t('取消第一次 → 變回還沒看過', !l() && evs() === 0);
  fail = true; await c.shTick('s01'); fail = false; t('沒網路 → 沒存也不顯示打勾', !D[P].last.s01 && c.shRows(run('shCfg'), '2027-03-02').todo.length === 45);
  await c.shTick('s02'); run("shUser.permission = 'manager'"); c.shEdit(); c.shDraft = run('shDraft');
  c.shOff(0); c.shAddShelf(); run("shDraft[shDraft.length - 1].name = '泡麵4'; shDraft[1].name = '瓶裝水'"); D[P].last.s03 = { date: '2027-03-02', thru: '2027-05', by: '丙', ev: 'x' };
  await c.shSaveShelves(); const S = D[P].shelves;
  t('增減貨架：新架給新代號、改名保留紀錄、別人同時打的勾不會被洗掉', S.length === 46 && S[45].id === 's46' && S[0].off === true && S[1].name === '瓶裝水' && D[P].last.s02 && D[P].last.s03.by === '丙', JSON.stringify(S.slice(-1)));
  done();
})();
