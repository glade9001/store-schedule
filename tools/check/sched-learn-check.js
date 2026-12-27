// 自動排班「學店長的修改」（auto-schedule-core.js asLearnFromEdits／asApplyLearn、auto-schedule-draft.js asdLearnPick）：假資料，不連線
const { loadFront, ok, bad, done } = require('./lib'), vm = require('vm');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'auto-schedule-core.js', 'auto-schedule-draft.js']);
const W = [40, 41, 42, 43, 44, 45, 46, 47, 48, 49].map(n => '2026-W' + n), emps = [{ name: '甲', role: '工讀' }, { name: '乙', role: '正職', base: 30000 }];
const cfg = { staff: { 甲: { auto: true, term: ['15-23', '7-15'], termDays: {} }, 乙: { auto: true, term: ['7-15'] } } };
// rows: [週, 名|日, 草稿, 最後]
const run = (rows, g = cfg, before = '2026-W50', lv = []) => { const L = {}, R = {}; rows.forEach(([w, k, a, b]) => { (L[W[w]] = L[W[w]] || { week: W[w], cells: {} }).cells[k] = a; (R[W[w]] = R[W[w]] || []).push({ name: k.split('|')[0], day: k.split('|')[1], shift: b }); }); return c.asLearnFromEdits(Object.values(L), R, g, emps, before, lv); };
const rep = (n, k, a, b, from = 9) => Array.from({ length: n }, (_, i) => [from - i, k, a, b]);
const s = run([...rep(3, '甲|週一', '15-23', '16-23'), [9, '甲|週二', '15-23', '15-23']]);
t('同一種改法 3 次、佔 6 成以上 → 會問', s.length === 1 && s[0].to === '16-23' && s[0].n === 3 && s[0].total === 4, JSON.stringify(s));
t('改 2 次不問', !run(rep(2, '甲|週一', '15-23', '16-23')).length);
t('改 5 次但原樣保留很多次 → 不問', !run([...rep(5, '甲|週一', '15-23', '16-23'), ...rep(5, '甲|週二', '15-23', '15-23')]).length);
t('23-7 改成 23-07 不算改', !run(rep(5, '甲|週一', '23-7', '23-07')).length);
t('特休、補休、空白不算改', !run([...rep(4, '甲|週一', '15-23', '特休'), ...rep(4, '甲|週二', '15-23', '補休'), ...rep(4, '甲|週三', '15-23', '')]).length);
const off = run(rep(4, '甲|週三', '15-23', '排休'));
t('固定某天改成休 → 問那天不排班', off.length === 1 && off[0].to === 'off' && off[0].day === '週三', JSON.stringify(off));
const lvs = st => [9, 8, 7].map(i => ({ empName: '甲', date: c.asRecordDate(W[i], '週一'), shift: 'morning', status: st }));
t('當天有劃休（只休早上也算）→ 是個案，不學；劃休取消的照算', !run(rep(3, '甲|週一', '15-23', '16-23'), cfg, '2026-W50', lvs('approved')).length && run(rep(3, '甲|週一', '15-23', '16-23'), cfg, '2026-W50', lvs('cancelled')).length === 1);
t('還沒過去的週不看', !run(rep(3, '甲|週一', '15-23', '16-23'), cfg, '2026-W47').length);
t('只看最近 8 次，太舊的不算', !run([...rep(3, '甲|週一', '15-23', '16-23', 2), ...rep(7, '甲|週二', '15-23', '15-23')]).length);
t('正職改成 9 小時 → 會問並算加班；10 小時以上不問', (x => x.length === 1 && x[0].extraH === 1)(run(rep(3, '乙|週一', '7-15', '7-16'))) && !run(rep(3, '乙|週一', '7-15', '7-17')).length);
const st2 = c.asApplyLearn(cfg.staff.甲, s[0]);
t('套用：換掉原班、位置不變、不動原設定；之後不再問', st2.term.join() === '16-23,7-15' && cfg.staff.甲.term.join() === '15-23,7-15' && !run(rep(3, '甲|週一', '15-23', '16-23'), { staff: { ...cfg.staff, 甲: st2 } }).length);
(async () => {
  // 按鈕：只改這個人、別人的設定不動；「不用」記起來
  const db = { autoSchedule: { staff: clone(cfg.staff), demand: { 週一: [1] } } }, sets = []; function clone(x) { return JSON.parse(JSON.stringify(x)); }
  const ref = id => ({ id, set: async (d, o) => { sets.push([id, d, o]); } });
  Object.assign(c, { db: { collection: () => ({ doc: () => ({ collection: () => ({ doc: ref }) }) }), runTransaction: f => f({ get: async r => ({ exists: true, data: () => db[r.id] }), update: (r, fp, v) => { db[r.id].staff[fp.p[1]] = v; } }) },
    firebase: { firestore: { FieldPath: function (...p) { this.p = p; } } }, currentUser: { empName: '店長' }, showToast() {}, getDisplayName: x => x });
  c.document.getElementById = () => ({ value: '測試店' }); c.window.db = c.db;
  vm.runInContext(`var _again=0; asdGenerate=function(){_again++}; asdShowPreview=function(){_again+=10};`, c);
  c.asdLast = { store: '測試店', mode: 'new', emps, learn: [s[0]] }; await c.asdLearnPick(0, true);
  t('按「以後這樣排」：只改這個人並重排', db.autoSchedule.staff.甲.term[0] === '16-23' && db.autoSchedule.staff.乙.term.join() === '7-15' && db.autoSchedule.demand.週一.length === 1 && c._again === 1);
  c.asdLast = { store: '測試店', mode: 'new', emps, learn: [s[0]] }; await c.asdLearnPick(0, false);
  t('按「不用」：記住不再問，設定不動', sets.length === 1 && sets[0][0] === 'autoScheduleLearn' && !!sets[0][1].skip[s[0].key] && c.asdLast.learn.length === 0);
  done();
})();
