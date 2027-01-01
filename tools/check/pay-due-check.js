// 加盟主薪資發布提醒：每月 1～5 號、三店都送審、還沒全部發布、每天一次。假資料，不連線
const fs = require('fs'), path = require('path'), vm = require('vm'), { ROOT, ok, bad, done } = require('./lib');
const src = fs.readFileSync(path.join(ROOT, 'home-checks.js'), 'utf8'), code = src.slice(src.indexOf('const PAY_DUE_LAST_DAY'));
const t = (n, c, d) => c ? ok(n) : bad(n, d);
async function run(o) {   // 回傳每次打開首頁有沒有跳
  const el = {}, ls = o.ls || {}; let shown = 0;
  const c = { console, setTimeout: (f, ms) => { if (o.unbusy && ms === 2000) { o.busy = false; f(); } return 0; }, currentUser: { permission: o.perm || 'owner' }, appConfig: { stores: ['甲', '乙', '丙'] }, lvLocalYmd: () => o.day,
    hpBusy: () => !!o.busy, openModal: () => shown++, sessionStorage: { getItem: () => o.preview ? '1' : null }, localStorage: { getItem: k => ls[k] || null, setItem: (k, v) => { ls[k] = v; } },
    document: { querySelector: () => null, getElementById: i => el[i] = el[i] || { setAttribute(k, v) { this[k] = v; } } }, encodeURIComponent, Promise };
  c.window = { db: { collection: () => ({ doc: s => ({ collection: () => ({ doc: m => ({ get: async () => { o.month = m; if (o.fail) throw new Error('x'); const v = o.st[['甲', '乙', '丙'].indexOf(s)]; return { exists: !!v, data: () => ({ status: v }) }; } }) }) }) }) } };
  vm.createContext(c); vm.runInContext(code, c);
  for (let i = 0; i < (o.times || 1); i++) { await vm.runInContext('checkPayDue()', c); await new Promise(r => setTimeout(r, 5)); }
  return { shown, el, ls, month: o.month };
}
(async () => {
  const S = 'submitted', P = 'published'; let r;
  r = await run({ day: '2027-01-01', st: [S, S, S] }); t('1/1 三店都送審 → 跳，看的是去年 12 月', r.shown === 1 && r.month === '2026-12' && r.el.payDueTitle.textContent === '12 月薪資等你審核發布');
  r = await run({ day: '2027-03-05', st: [S, S, S] }); t('5 號還會跳（2 月薪資）', r.shown === 1 && r.month === '2027-02');
  t('6 號不跳', (await run({ day: '2027-03-06', st: [S, S, S] })).shown === 0);
  t('有一店還沒送審 → 不跳', (await run({ day: '2027-01-02', st: [S, 'draft', S] })).shown === 0 && (await run({ day: '2027-01-02', st: [S, undefined, S] })).shown === 0);
  r = await run({ day: '2027-01-02', st: [P, S, S] }); t('發布一部分 → 照跳，按鈕去還沒發布的店', r.shown === 1 && decodeURIComponent(r.el.payDueGo.onclick).includes('store=乙') && /甲<\/b><span>✅ 已發布/.test(r.el.payDueBody.innerHTML));
  t('全部發布 → 不跳', (await run({ day: '2027-01-02', st: [P, P, P] })).shown === 0);
  const ls = {}; t('同一天只跳一次、隔天再跳', (await run({ day: '2027-01-02', st: [S, S, S], times: 3, ls })).shown === 1 && (await run({ day: '2027-01-03', st: [S, S, S], ls })).shown === 1);
  t('店長、員工、管理員不跳', (await Promise.all(['manager', 'employee', 'admin'].map(perm => run({ day: '2027-01-02', st: [S, S, S], perm })))).every(x => x.shown === 0));
  t('其他視窗開著 → 等它關掉才跳', (await run({ day: '2027-01-02', st: [S, S, S], busy: true, unbusy: true })).shown === 1);
  r = await run({ day: '2027-01-02', st: [S, S, S], fail: true }); t('讀取失敗 → 不跳也不算看過，下次再試', r.shown === 0 && !r.ls.payDueShown);
  done();
})();
