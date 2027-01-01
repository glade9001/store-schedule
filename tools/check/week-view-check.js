// 排班「整週」檢視與 NEW 小標（2027-01-01）：格子精簡內容、切換不動格子資料、NEW 滿 10 天自動消失。假資料，不連線
const vm = require('vm'), fs = require('fs'), path = require('path'), { ok, bad, done } = require('./lib');
const t = (n, c, d) => c ? ok(n) : bad(n, d), read = f => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const store = {}, el = () => ({ addEventListener() {}, querySelectorAll: () => [], style: {} });
const c = { console, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }, mq: { matches: true, addEventListener() {} }, scheduleViewMode: 'classic',
  document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [] }, getDisplayName: n => n, hsMd: d => d, Date };
c.window = { matchMedia: () => c.mq }; vm.createContext(c);
vm.runInContext(read('schedule-v2-week.js') + '\n' + read('new-tag.js'), c);
const run = s => vm.runInContext(s, c);
t('預設是放大', run('wkOn()') === false);
run('wkSet(true)'); t('選整週會記住', run('wkOn()') === true && store.scheduleWeekFit === '1');
c.mq.matches = false; t('電腦寬度不套用', run('wkOn()') === false); c.mq.matches = true;
run('wkSet(false)'); t('切回放大也記住', run('wkOn()') === false && store.scheduleWeekFit === '0');
t('半點班分兩行', run(`wkShiftHtml('23.5-07.5',false)`) === '23.5-<br>07.5'); t('一般班一行', run(`wkShiftHtml('15-23',false)`) === '15-23');
const tags = (d, cls, x) => run(`wkTags(${JSON.stringify({ emp: 'A', shift: '7-15', hours: '8', loc: '本店', ...d })},{contains:k=>${JSON.stringify(cls || [])}.includes(k)},${JSON.stringify(x || {})})`).map(a => a.t).join();
t('普通班沒有小字', tags({}) === ''); t('自訂時數看得到', tags({ hours: '6' }) === '6h'); t('大夜跨日不誤判時數', tags({ shift: '23.5-07.5' }) === '');
t('支援申請排第一（要能點去審核）', tags({ lawoverrides: '[1]' }, ['wish-worked'], { pending: 'x()' }) === '🔔申請,想休,放行');
t('支援別店', tags({ loc: '支援乙店' }) === '支乙店'); t('班別字會轉義', !run(`wkShiftHtml('<img>',false)`).includes('<img'));
const at = s => Date.parse(s + '+08:00');
t('NEW：上線日起 10 天', run(`newTagOn('2027-01-01',${at('2027-01-01T00:00:00')})`) && run(`newTagOn('2027-01-01',${at('2027-01-10T23:59:59')})`));
t('NEW：第 11 天消失、上線前不顯示', !run(`newTagOn('2027-01-01',${at('2027-01-11T00:00:00')})`) && !run(`newTagOn('2027-01-01',${at('2026-12-31T23:59:59')})`));
done();
