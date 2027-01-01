// 盤點資料頁保費：月中到職／離職按天數，跟薪資頁同一個結果；重新儲存不會變回整月（2027-01-01）。正式級距表、假員工
const vm = require('vm'), { loadFront, getDoc, ok, bad, done } = require('./lib');
const t = (n, a, b) => JSON.stringify(a) === JSON.stringify(b) ? ok(n) : bad(n, `得到 ${JSON.stringify(a)}，應為 ${JSON.stringify(b)}`);
(async () => {
  const c = loadFront(['holidays.js', 'schedule-draw.js', 'utils.js', 'shift-utils.js', 'rest-days.js', 'leave-rules.js', 'ins-grades.js', 'min-wage.js', 'inspection-page.js'], { confirm: () => true, alert: () => {} });
  const run = s => vm.runInContext(s, c), [a, b] = await Promise.all([getDoc('settings/insuranceGrades'), getDoc('settings/insuranceGrades_2027')]);
  c.__db = { collection: () => ({ doc: id => ({ get: async () => ({ exists: true, data: () => (id.endsWith('2027') ? b : a).data }) }) }) };
  await run(`InsGrades.load(__db,'2027-01')`);
  const T = b.data.grades, i = T.findIndex(g => g.laborEmp === 288), g = T[i], K = ['laborInsurance', 'laborEr', 'pensionEr', 'healthInsurance', 'healthEr', 'dependentInsurance'];
  const exp = (d, h, dc) => [Math.round(g.laborEmp * d / 30), Math.round(g.laborEr * d / 30), Math.round(g.pension * d / 30), h ? g.healthEmp : 0, h ? g.healthEr : 0, h ? g.healthEmp * (dc || 0) : 0];
  // 模擬開啟編輯視窗後按儲存：表單填入 → gradeFields()
  const save = (e, hire, no, dc) => { c.__e = e; run(`sheet={salaryMonth:'2027-01',employees:__e?[__e]:[]};editingEmpId=${e ? "'x'" : "''"}`);
    const f = (id, v) => { c.document.getElementById(id).value = v; }; f('eGrade', String(i)); f('eDepCount', String(dc || 0)); f('eHire', hire); c.document.getElementById('eHealthUninsured').checked = !!no;
    const r = run('gradeFields()'); return K.map(k => r[k]); };
  t('手動新增、1/2 到職', save(null, '2027-01-02'), exp(29, true)); t('1/2 到職、健保未投保', save(null, '2027-01-02', true), exp(29, false));
  t('1/1 到職＝整月', save(null, '2027-01-01'), exp(30, true)); t('以前到職＝整月、眷屬 2 人', save(null, '2024-05-20', false, 2), exp(30, true, 2)); t('1/31 到職算 1 天', save(null, '2027-01-31'), exp(1, true));
  const imp = (r, ym) => { c.__r = r; run(`sheet={salaryMonth:'2027-01',employees:[]}`); return run(`salaryToSheet(__r,true,'${ym}')`); };
  const full = { laborInsurance: g.laborEmp, laborEr: g.laborEr, pensionEr: g.pension, healthInsurance: g.healthEmp, healthEr: g.healthEr, dependentInsurance: 0 };
  const left = { insuranceGrade: i, insYear: 2027, ...Object.fromEntries(K.map((k, n) => [k, exp(15, false)[n]])), insFull: full, insDays: { labor: 15, healthFull: false, why: '1/15 最後一天' } };
  let o = imp(left, '2027-01'); t('從薪資帶入月中離職：金額照薪資、不誤標未投保', [K.map(k => o[k]), o.healthUninsured], [exp(15, false), false]);
  t('帶入後重新儲存：不會變回整月', save({ id: 'x', hireDate: '2020-01-01', ...o }, '2020-01-01'), exp(15, false));
  o = imp({ insuranceGrade: i, insYear: 2027, healthUninsured: true, ...Object.fromEntries(K.map((k, n) => [k, exp(29, false)[n]])), insFull: { ...full, healthInsurance: 0, healthEr: 0 }, insDays: { labor: 29, healthFull: true, why: '1/2 到職' } }, '2027-01');
  t('帶入月中到職＋未投保', [K.map(k => o[k]), o.healthUninsured], [exp(29, false), true]);
  o = imp({ ...left, insYear: undefined, insDays: { labor: 8, healthFull: true, why: '' } }, '2026-12'); t('這個月沒有薪資、退一個月帶入：用整月，不帶上個月的折扣', [K.map(k => o[k]), o.insDays], [exp(30, true), null]);
  done();
})();
