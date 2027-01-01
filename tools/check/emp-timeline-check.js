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
  t('內容會轉義', c.etHtml([{ date: '2026-01-01', type: 'hire', text: '<img src=x>' }]).includes('<img'), false);
  done();
})();
