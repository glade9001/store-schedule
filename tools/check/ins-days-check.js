// 月中到職／離職保費按天數 × 健保未投保（2027-01-01）：切換幾次都不可以重複打折、下個月要帶著「未投保」。用正式級距表、假員工
const vm = require('vm'), { loadFront, getDoc, ok, bad, done } = require('./lib');
const t = (n, a, b) => JSON.stringify(a) === JSON.stringify(b) ? ok(n) : bad(n, `得到 ${JSON.stringify(a)}，應為 ${JSON.stringify(b)}`);
(async () => {
  const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'salary-calc.js', 'rest-days.js', 'leave-settle.js', 'ins-grades.js', 'min-wage.js', 'salary-page.js'], { confirm: () => true, alert: () => {} });
  const [a, b] = await Promise.all([getDoc('settings/insuranceGrades'), getDoc('settings/insuranceGrades_2027')]);
  const doc = d => ({ exists: !!d, data: () => d.data }); c.__db = { collection: () => ({ doc: id => ({ get: async () => doc(id.endsWith('2027') ? b : a) }) }) };
  const run = s => vm.runInContext(s, c);
  await run(`InsGrades.load(__db,'2027-01')`);
  const T = b.data.grades, i = T.findIndex(g => g.laborEmp === 288), g = T[i], r30 = (v, d) => Math.round(v * d / 30);
  const set = (emp, rec) => run(`currentMonth='2027-01';insuranceGradesData=InsGrades.forMonth('2027-01');_rerenderModal=()=>{};prevSalaryData=[];empList=[${JSON.stringify({ name: 'A', role: '工讀', ...emp })}];salaryData={status:'draft',records:[${JSON.stringify({ empName: 'A', insYear: 2027, ...rec })}]};`);
  const R = () => run('getSalaryRecord("A")'), pick = () => { const r = R(); return [r.laborInsurance, r.laborEr, r.pensionEr, r.healthInsurance, r.healthEr, r.dependentInsurance]; };
  const exp = (d, h, dc) => [r30(g.laborEmp, d), r30(g.laborEr, d), r30(g.pension, d), h ? g.healthEmp : 0, h ? g.healthEr : 0, h ? g.healthEmp * (dc || 0) : 0];
  set({ startDate: '2027-01-02' }, {}); run(`onInsuranceGradeChange('A','${i}',0)`); t('1/2 到職、有健保：勞保勞退 29/30、健保整月', pick(), exp(29, true));
  for (let k = 1; k <= 7; k++) run(`toggleHealthUninsured('A',0)`);
  t('健保切換 7 次（停在未投保）：勞保勞退不變、健保 0', pick(), exp(29, false)); run(`toggleHealthUninsured('A',0)`); t('再切回已投保：健保整月回來', pick(), exp(29, true));
  run(`onDependentCountChange('A',2,0)`); t('眷屬 2 人', pick(), exp(29, true, 2)); run(`toggleHealthUninsured('A',0)`); t('未投保 → 眷屬也 0', pick(), exp(29, false)); run(`toggleHealthUninsured('A',0)`); t('切回 → 眷屬回來', pick(), exp(29, true, 2));
  set({ startDate: '2027-01-02' }, { insuranceGrade: i, healthUninsured: true, laborInsurance: 156, laborEr: 549, pensionEr: 363, healthInsurance: 0, insFull: { laborInsurance: 161, laborEr: 568, pensionEr: 375, healthInsurance: 0, healthEr: 0, dependentInsurance: 0 } });
  run(`applyInsProration(getSalaryRecord('A'),empList[0])`); t('已經折錯的草稿，打開就自動改對', pick(), exp(29, false));
  set({ startDate: '2026-01-01', retireDate: '2027-01-16' }, { insuranceGrade: i, healthUninsured: true }); run(`applyInsProration(getSalaryRecord('A'),empList[0])`); t('1/16 離職（最後一天 1/15）、未投保：15/30', pick(), exp(15, false));
  set({ startDate: '2026-01-01', retireDate: '2027-01-16' }, {}); run(`onInsuranceGradeChange('A','${i}',0)`); t('1/16 離職、有健保：退保當月健保 0', pick(), exp(15, false)); t('退保當月不會被誤標成未投保', !!R().healthUninsured, false);
  set({ startDate: '2026-01-01' }, { insuranceGrade: i, healthInsurance: 0, laborInsurance: g.laborEmp }); run(`applyInsProration(getSalaryRecord('A'),empList[0])`); t('整月在職、健保 0 但漏標記 → 補上未投保、金額不變', [pick(), R().healthUninsured], [exp(30, false), true]);
  set({ startDate: '2026-12-10' }, {}); run(`prevSalaryData=[{empName:'A',insYear:2027,insuranceGrade:${i},healthUninsured:true,laborInsurance:1,healthInsurance:0,insFull:{laborInsurance:1,healthInsurance:0}}];__n=buildDefaultRecord(empList[0]);salaryData.records=[__n]`); t('下個月沿用：整月勞保、仍是未投保', [pick(), R().healthUninsured], [exp(30, false), true]);
  set({ startDate: '2027-01-02' }, { insuranceGrade: i, insManual: true, laborInsurance: 50, healthInsurance: 7 }); run(`applyInsProration(getSalaryRecord('A'),empList[0])`); t('手動修正的不動', [R().laborInsurance, R().healthInsurance], [50, 7]);
  run(`toggleHealthUninsured('A',0)`); t('手動修正的人切未投保：只動健保', [R().laborInsurance, R().healthInsurance], [50, 0]); run(`toggleHealthUninsured('A',0)`); run(`insSetManual('A',false)`); t('按「回到自動計算」→ 從級距表重算', pick(), exp(29, true));
  const hi = T.find(x => x.type === 'fullTime' && x.insuredSalary > g.insuredSalary + 5000), X = (nh, d) => c.__x = run(`SalaryCalc.insExtraFor(${JSON.stringify(hi)},${JSON.stringify(g)},${nh},${JSON.stringify(d || null)})`);
  t('自願提高級距差額：未投保不算健保', X(true), hi.laborEr + hi.pension - g.laborEr - g.pension);
  done();
})();
