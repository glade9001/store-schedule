// 國調：12 月調隔年元旦，補休餘額要看 2027 年，不能看 2026 年（2026-12-28 誤說「補休已經用掉」）。假資料，不連線
const { loadFront, ok, bad, done } = require('./lib'), fs = require('fs'), path = require('path');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const c = loadFront(['leave-rules.js', 'shift-utils.js', 'comp-avail.js']);
const mk = D => ({ collection: () => ({ doc: () => ({ collection: k => { const f = []; const q = { where: (a, o, v) => { f.push([o, v]); return q; }, doc: () => ({ get: async () => ({ exists: false }) }),
  get: async () => { const a = Object.entries(D[k] || {}).filter(([id]) => f.every(([o, v]) => o === '>=' ? id >= v : id <= v)).map(([id, x]) => ({ id, data: () => x })); return { size: a.length, forEach: g => a.forEach(g) }; } }; return q; } }) }) });
const earn = (date, type = 'comp_earn') => ({ type, date, days: 1, source: 'holiday' });
(async () => {
  c.caToday = () => '2026-12-28';
  c.window.db = c.db = mk({ leaveLog: { '2026-12': { records: [earn('2026-10-10'), earn('2026-12-18', 'comp_cancel')] }, '2027-01': { records: [earn('2027-01-01')] } }, compUsage: {} });
  t('今年已結算成 0，明年元旦那天還在', (await c.caCompAvailability('甲')).balance === 0 && (await c.caCompAvailability('甲', '2027')).balance === 1);
  c.window.db = c.db = mk({ leaveLog: { '2027-01': { records: [earn('2027-01-01')] } }, compUsage: { '2027-01-10': {} } });
  t('元旦補休真的用掉了 → 餘額 0，照樣擋', (await c.caCompAvailability('甲', '2027')).balance === 0);
  t('國調檢查有帶國定假日的年度', /caCompAvailability\(name, h\.slice\(0, 4\)\)/.test(fs.readFileSync(path.join(__dirname, '../../schedule-v2-holswap.js'), 'utf8')));
  done();
})();
