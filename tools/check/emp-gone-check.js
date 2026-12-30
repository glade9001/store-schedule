// 預先登記離職（2026-12-30）：status 已是「離職」但離職日還沒到 → 仍算在職；離職日當天起才算離開
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '../..'), read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
let bad = 0; const ok = (n, c) => { console.log(`  ${c ? '✅' : '❌'} ${n}`); if (!c) bad++; };
const pick = (src, name) => { const i = src.indexOf('function ' + name + '('); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
const c = vm.createContext({ console });
vm.runInContext(read('shift-utils.js') + pick(read('auto-schedule-draft.js'), 'asdLastDay') + pick(read('employee-mgmt-page.js') + '\n', 'empListed').split('\n')[0], c);
const back = require(path.join(ROOT, 'functions/common.js')).empGone, front = c.empGone;
const L = { status: '離職', retireDate: '2027-01-01' }, T = { status: '調走', transferDate: '2027-01-01' };
const CASES = [
  ['離職日前一天仍在職', L, '2026-12-31', false], ['離職日當天算離開', L, '2027-01-01', true], ['沒填離職日＝已離開', { status: '離職' }, '2026-12-31', true],
  ['調走生效前仍在本店', T, '2026-12-31', false], ['調走當天算離開', T, '2027-01-01', true],
  ['在職（調入者有 transferDate）不算離開', { status: '在職', transferDate: '2026-06-01' }, '2026-12-31', false], ['舊資料沒有狀態＝在職', {}, '2026-12-31', false],
  ['調來後才離職：看離職日不看調店日', { status: '離職', transferDate: '2026-05-01', retireDate: '2027-01-01' }, '2026-12-31', false],
];
CASES.forEach(([n, e, d, want]) => ok(n + '（前後端一致）', front(e, d) === want && back(e, d) === want));
ok('自動排班：最後上班日＝離職日前一天', c.asdLastDay(L) === '2026-12-31' && c.asdLastDay({ status: '在職' }) === '');
ok('員工資料：待離職列出、待調走與已離職不列', c.empListed({ status: '離職', retireDate: '2999-01-01' }) && !c.empListed({ status: '調走', transferDate: '2999-01-01' }) && !c.empListed({ status: '離職', retireDate: '2020-01-01' }) && c.empListed({}));
console.log(bad ? `\n❌ ${bad} 項不符` : '\n全部通過'); process.exit(bad ? 1 : 0);
