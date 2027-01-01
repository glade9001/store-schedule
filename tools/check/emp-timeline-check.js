// 到職日兩個日期（轉正後特休從轉正日算）與異動時間軸（2027-01-01）。假資料，不連線
const { loadFront, ok, bad, done } = require('./lib');
const t = (n, a, b) => JSON.stringify(a) === JSON.stringify(b) ? ok(n) : bad(n, `得到 ${JSON.stringify(a)}，應為 ${JSON.stringify(b)}`);
const docs = {}, c = loadFront(['leave-rules.js', 'emp-timeline.js']);
c.db = c.window.db = { collection: () => ({ doc: () => ({ collection: () => ({ doc: y => ({ get: async () => ({ exists: !!docs[y], data: () => docs[y] }) }) }) }) }) };
const E = (d, day) => { const x = c.lvEffHire(d, day); return [x.hireDate, x.firstHireDate || '']; };
const line = o => c.etBuild({ today: '2027-01-01', stores: [], ...o }).map(x => x.date.slice(2) + x.text + (x.future ? '（未）' : ''));
(async () => {
  t('轉正後：年資從轉正日算、最早到職日留著', E({ hireDate: '2026-01-01', regularDate: '2026-08-01' }, '2027-01-01'), ['2026-08-01', '2026-01-01']);
  t('轉正日還沒到：照原本', E({ hireDate: '2026-01-01', regularDate: '2027-02-01' }, '2027-01-01'), ['2026-01-01', '']);
  t('轉正當天就生效', E({ hireDate: '2026-01-01', regularDate: '2027-01-01' }, '2027-01-01'), ['2027-01-01', '2026-01-01']);
  t('沒有轉正日、或比到職早：不變', [E({ hireDate: '2026-01-01' }, '2027-01-01'), E({ hireDate: '2026-09-01', regularDate: '2026-08-01' }, '2027-01-01')], [['2026-01-01', ''], ['2026-09-01', '']]);
  docs['2026'] = { hireDate: '2026-01-01', regularDate: '2026-08-01' }; docs['2027'] = { usedAnnual: 1 };
  let d = (await c.lvLeavesSnap('A', 2027)).data(); t('跨年：今年文件沒有到職日，沿用去年的兩個日期', [d.hireDate, d.firstHireDate, d.usedAnnual], ['2026-08-01', '2026-01-01', 1]);
  docs['2027'] = { hireDate: '2027-01-05' }; d = (await c.lvLeavesSnap('A', 2027)).data(); t('回歸（今年寫了新到職日）：不沿用以前的轉正日', [d.hireDate, d.firstHireDate || ''], ['2027-01-05', '']);
  t('工讀到職 → 轉正', line({ hire: '2026-01-01', regular: '2026-08-01', stores: [{ store: '甲', data: { status: '在職' } }], history: [{ effectDate: '2026-07-31', roleChange: { from: '工讀', to: '正職' } }] }), ['26-01-01到職 甲', '26-08-01轉正']);
  t('沒補轉正日：用帳號異動那天', line({ hire: '2026-01-01', stores: [{ store: '甲', data: { status: '在職' } }], history: [{ effectDate: '2026-07-31', roleChange: { from: '工讀', to: '正職' } }] }), ['26-01-01到職 甲', '26-07-31職稱 工讀 → 正職']);
  t('調店：兩家店各有一筆只列一次，到職在原本的店', line({ hire: '2025-07-01', stores: [{ store: '甲', data: { status: '調走', transferDate: '2026-07-01', transferTo: '乙' } }, { store: '乙', data: { status: '在職', transferDate: '2026-07-01', transferFrom: '甲' } }] }), ['25-07-01到職 甲', '26-07-01調店 甲 → 乙']);
  t('離職後回別店', line({ hire: '2026-09-07', regular: '2026-11-01', log: [{ hireDate: '2025-07-01', retireDate: '2026-09-01', store: '甲' }], stores: [{ store: '甲', data: { status: '離職', retireDate: '2026-09-01' } }, { store: '乙', data: { status: '在職' } }] }), ['25-07-01到職 甲', '26-09-01離職 甲', '26-09-07回歸 乙', '26-11-01轉正']);
  t('還沒生效的標出來；事件與推算不重複', line({ hire: '2026-01-01', regular: '2027-02-01', events: [{ date: '2027-02-01', type: 'regular', text: '轉正' }], stores: [{ store: '甲', data: { status: '在職' } }] }), ['26-01-01到職 甲', '27-02-01轉正（未）']);
  const R = (ym, rec) => ({ ym, rec }), W = (ym, w) => R(ym, { role: '工讀', wage: w }), B = (ym, b, j) => R(ym, { role: '正職', baseSalary: b, roleBonus: j || 0 });
  t('調薪：只列有變的月份', line({ hire: '2025-07-01', stores: [{ store: '甲', data: { status: '在職' } }], pays: [W('2027-01', 205), W('2026-05', 196), W('2026-06', 196)] }), ['25-07-01到職 甲', '26-05-01時薪 $196（最早的紀錄）', '27-01-01時薪 $196 → $205']);
  t('當月才到職：起薪記在到職那天；轉正改領底薪', line({ hire: '2026-07-15', regular: '2026-09-01', stores: [{ store: '甲', data: { status: '在職' } }], pays: [W('2026-07', 196), B('2026-09', 29500, 1000), B('2026-10', 30900, 1000), B('2026-11', 30900, 2000)] }),
    ['26-07-15到職 甲', '26-07-15時薪 $196', '26-09-01轉正', '26-09-01改領底薪 $29,500＋職務津貼 $1,000', '26-10-01底薪 $29,500 → $30,900', '26-11-01職務津貼 $1,000 → $2,000']);
  t('試用期月份、空白金額、時薪欄存到月薪：都不列', c.etPayChanges([B('2026-04', 50000), B('2026-05', 0), W('2026-06', 34000), B('2026-07', 34800)]).map(x => x.ym + x.text), ['2026-07底薪 $34,800']);
  t('店長領時薪、部分工時月薪', [c.etPayOf({ role: '店長', payAsPartTime: true, wage: 205, baseSalary: 1 }).kind, c.etPayOf({ role: '工讀', wage: 196, ptm: { monthly: 24000 } }).amt], ['時薪', 24000]);
  // 誰讀得到：員工只走 getMySalary；店長只查本店；沒權限的人什麼都不查
  const asked = []; c.lvLocalYmd = () => '2026-07-10';
  c.firebase = { app: () => ({ functions: () => ({ httpsCallable: n => async a => { asked.push(n + a.months.length + a.publishedOnly); return { data: { items: [{ ym: '2026-07', status: 'draft', rec: {} }, { ym: '2026-06', status: 'published', rec: { wage: 196 } }] } }; } }) }) };
  c.db = c.window.db = { collection: () => ({ doc: s => ({ collection: () => ({ where: (f, o, v) => ({ get: async () => { asked.push(s + v); return [{ id: '2026-06', data: () => ({ records: [{ empName: 'A', wage: 1 }, { empName: 'B', wage: 2 }] }) }]; } }) }) }) }) };
  t('看自己：只走 getMySalary、只認已發布', [(await c.etLoadPays('A', ['甲', '乙'], { empName: 'A', permission: 'employee' })).map(x => x.ym), asked.splice(0)], [['2026-06'], ['getMySalary3true']]);
  t('店長看別人：只讀本店', [(await c.etLoadPays('A', ['甲', '乙'], { empName: 'M', permission: 'manager', store: '乙' })).map(x => x.rec.wage), asked.splice(0)], [[1], ['乙published']]);
  t('加盟主：各店都讀；員工看別人：不讀', [(await c.etLoadPays('A', ['甲', '乙'], { permission: 'owner' })).length, asked.splice(0), await c.etLoadPays('A', ['甲'], { empName: 'B', permission: 'employee', store: '甲' }), asked.splice(0)], [2, ['甲published', '乙published'], [], []]);
  t('內容會轉義', c.etHtml([{ date: '2026-01-01', type: 'hire', text: '<img src=x>' }]).includes('<img'), false);
  done();
})();
