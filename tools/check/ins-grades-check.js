// 投保級距表依薪資月份套用（ins-grades.js）：用正式的 2026 表＋三店最近一個月的薪資紀錄，模擬放進「假的 2027 表」。唯讀、不印姓名。
const { loadFront, getDoc, ok, bad, done } = require('./lib');
const t = (name, cond, d) => cond ? ok(name) : bad(name, d);
const clone = x => JSON.parse(JSON.stringify(x));
(async () => {
  const base = (await getDoc('settings/insuranceGrades')).data;
  const F = ['laborEmp', 'laborEr', 'healthEmp', 'healthEr', 'pension'];
  // 假 2027 表：費率調高、拿掉最低月薪級距（模擬基本工資調漲）、最前面多一列部分工時（所有列號都位移）
  const nt = Object.assign(clone(base), { year: base.year + 1, effectiveDate: `${base.year + 1}-01-01`, laborRate: base.laborRate + 5 });
  const fts = base.grades.filter(g => g.type === 'fullTime').map(g => g.insuredSalary).sort((a, b) => a - b);
  const low = base.grades.findIndex(g => g.insuredSalary === fts[0]);
  nt.healthMinSalary = fts[1];
  nt.grades = nt.grades.filter((g, i) => i !== low);
  nt.grades[low].wageMin = base.grades[low].wageMin;
  nt.grades.unshift(Object.assign({}, base.grades[0], { wageMax: 1000, insuredSalary: 1000 })); nt.grades[1].wageMin = 1001;
  const Y = nt.year, jan = `${Y}-01`, dec = `${base.year}-12`;
  { const c0 = loadFront(['ins-grades.js']); nt.grades = nt.grades.map(g => c0.InsGrades.calcRow(g, nt)); }
  const mk = async (docs, ym) => {
    const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'salary-calc.js', 'rest-days.js', 'leave-settle.js', 'ins-grades.js', 'min-wage.js', 'salary-page.js']);
    await c.InsGrades.load({ collection: () => ({ doc: id => ({ get: async () => { if (docs[id] === 'ERR') throw new Error('x'); return { exists: !!docs[id], data: () => docs[id] }; } }) }) }, ym);
    return c;
  };
  const two = { insuranceGrades: base, ['insuranceGrades_' + Y]: nt };
  const c = await mk(two, jan), I = c.InsGrades;
  const miss = base.grades.filter(g => { const r = I.calcRow(g, base); return F.some(k => r[k] !== g[k]) || r.type !== g.type || r.wageMax !== g.wageMax; });
  t(`「重新計算」算出來跟官方 ${base.year} 表 ${base.grades.length} 列一樣`, !miss.length, `${miss.length} 列不同`);
  t('12 月用舊表、1 月用新表', I.forMonth(dec).year === base.year && I.forMonth(jan).year === Y);
  t('還沒放新表 → 1 月沿用舊表', (await mk({ insuranceGrades: base }, jan)).InsGrades.forMonth(jan).year === base.year);
  t('新表讀取失敗 → 不默默用舊表', (await mk(Object.assign({}, two, { ['insuranceGrades_' + Y]: 'ERR' }), jan)).InsGrades.forMonth(jan) === null);
  const late = await mk(Object.assign({}, two, { ['insuranceGrades_' + Y]: Object.assign(clone(nt), { effectiveDate: `${Y}-05-01` }) }), `${Y}-05`);
  t('年中才生效的表，生效前的月份用舊表', late.InsGrades.forMonth(`${Y}-04`).year === base.year && late.InsGrades.forMonth(`${Y}-05`).year === Y);
  t('存檔位置：舊年度原位、新年度另存', I.docId(base.year) === 'insuranceGrades' && I.docId(Y) === 'insuranceGrades_' + Y);

  // 完全預防：表只要有一格不對就不能用
  let miss1 = 0; base.grades.forEach((g, i) => F.forEach(k => { const b = clone(base); b.grades[i][k] += 1; if (!I.check(b).length) miss1++; }));
  t(`任何一格差 1 元都抓得到（試 ${base.grades.length * F.length} 格）`, !I.check(base).length && !miss1, `${miss1} 格沒抓到`);
  const oldBug = clone(base); oldBug.grades = oldBug.grades.map(g => ({ insuredSalary: g.insuredSalary, laborEmp: g.laborEmp, laborEr: g.laborEr, healthEmp: Math.round(g.insuredSalary * .0517 * .3), healthEr: Math.round(g.insuredSalary * .0517 * .6), pension: g.pension }));
  t('舊「重新計算」產生的表會被拒用', (await mk({ insuranceGrades: oldBug }, dec)).InsGrades.forMonth(dec) === null);
  t('2027 表有錯 → 1 月不能算，也不會偷用舊表；12 月不受影響', await (async () => { const b = clone(nt); b.grades[30].laborEr++; const q = (await mk(Object.assign({}, two, { ['insuranceGrades_' + Y]: b }), jan)).InsGrades; return q.forMonth(jan) === null && q.forMonth(dec).year === base.year; })());

  let n = 0; const err = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const st of ['美德', '聯鑫', '錦花']) for (const m of ['2026-11', '2026-12']) {
    const doc = await getDoc(`stores/${st}/salary/${m}`); if (!doc) continue;
    for (const rec of doc.data.records || []) {
      const old = clone(rec), g0 = old.insuranceGrade >= 0 && old.insuranceGrade != null ? base.grades[old.insuranceGrade] : null;
      const r0 = clone(rec); if (I.convert(r0, I.forMonth(m)) || !same(r0, old)) err.push('當年度的紀錄被動到');
      const r = clone(rec); r.insManual = false; I.convert(r, nt); n++;
      if (!g0) { if (r.insuranceGrade != old.insuranceGrade || r.laborInsurance !== old.laborInsurance) err.push('未投保的人被動到'); continue; }
      const g1 = nt.grades[r.insuranceGrade];
      const want = g0.type === 'fullTime' && g0.insuredSalary === fts[0] ? fts[1] : g0.insuredSalary;
      if (!g1 || g1.type !== g0.type || g1.insuredSalary !== want) err.push(`級距 ${g0.insuredSalary}→${g1 && g1.insuredSalary}`);
      if (g1 && (r.laborInsurance !== g1.laborEmp || r.pensionEr !== g1.pension)) err.push('金額沒換成新表');
      const h0 = (old.insFull || old).healthInsurance;
      if (!h0 && (r.healthInsurance || r.healthEr)) err.push('沒投健保的人被加上健保');
      const again = clone(r); if (I.convert(again, nt)) err.push('同一年換了兩次');
      // 從 12 月帶出 1 月的預設紀錄（薪資頁實際流程）
      c.__p = [old]; c.__e = { name: old.empName, role: old.role, payAsPartTime: old.payAsPartTime };
      require('vm').runInContext(`prevSalaryData = __p; currentMonth = '${jan}'; insuranceGradesData = InsGrades.forMonth('${jan}'); scheduleData = {}; empList = [__e]; salaryData = {status:'draft',records:[]};`, c);
      const b = c.buildDefaultRecord(c.__e);
      if (b.insuranceGrade !== r.insuranceGrade || b.laborInsurance !== r.laborInsurance || b.healthInsurance !== r.healthInsurance || b.insYear !== Y) err.push('1 月預設紀錄沒換到新表');
    }
  }
  t(`真實薪資 ${n} 筆換年度：級距對到同一級（沒有就上一級）、保費換新、當年度紀錄不動`, n > 20 && !err.length, `${n} 筆，${err.length} 個問題：${[...new Set(err)].slice(0, 5).join('、')}`);
  const man = { insuranceGrade: 24, insManual: true, laborInsurance: 1, healthInsurance: 2 }; I.convert(man, nt);
  t('手動修正過的草稿：金額不動、只換列號', man.laborInsurance === 1 && nt.grades[man.insuranceGrade].insuredSalary === fts[1]);
  // 送審把關
  { const vm = require('vm'); let msg = ''; c.alert = m => { msg = m; };
    const gate = (ym, recs, tbl) => { c.__r = recs; c.__t = tbl; msg = ''; vm.runInContext(`currentMonth='${ym}'; insuranceGradesData=__t; empList=[{name:'甲'}]; salaryData={status:'draft',records:__r};`, c); return c.insTableReady('送審'); };
    const nT = I.byYear(Y), bT = I.byYear(base.year), g = { empName: '甲', insuranceGrade: 5, laborInsurance: 1 };
    t('把關：表讀不到、1 月還用舊表、級距停在舊年度、有保費沒級距 → 都不能送審', !gate(jan, [], null) && !gate(jan, [], bT) && !gate(jan, [g], nT) && !gate(dec, [{ empName: '甲', insuranceGrade: null, laborInsurance: 277 }], bT));
    t('把關：正常的 12 月、1 月可以送審', gate(dec, [g], bT) && gate(jan, [Object.assign({ insYear: Y }, g)], nT) && gate(dec, [{ empName: '甲', insuranceGrade: -1 }, { empName: '甲', insuranceGrade: null }], bT)); }
  // 系統裡之後年度的正式表：每列都要跟公式一致（防手動改錯）
  for (let y = base.year + 1; y <= new Date().getFullYear() + 1; y++) {
    const d = await getDoc('settings/insuranceGrades_' + y).catch(() => null); if (!d) continue;
    const b = I.check(d.data);
    t(`系統裡的 ${y} 年表 ${d.data.grades.length} 列跟費率一致`, d.data.year === y && !b.length, `${b.length} 列不同`);
  }
  // 最低工資提醒
  const W = c.MinWage;
  t('最低工資：2026-12 看 196／29,500，2027-01 起看 205／30,900', W.of('2026-12').hour === 196 && W.of('2027-01').hour === 205 && W.of('2027-01').month === 30900);
  t('剛好達標不提醒、低 1 元就提醒', !W.check({ wage: 205 }, '2027-01', true) && !W.check({ baseSalary: 30900 }, '2027-01', false) && !!W.check({ wage: 204 }, '2027-01', true) && !!W.check({ baseSalary: 30899 }, '2027-01', false));
  t('部分工時月薪換算時薪', !W.check({ ptm: { monthly: 25200, agreedDays: 15 } }, '2027-01', true) && W.check({ ptm: { monthly: 24000, agreedDays: 15 } }, '2027-01', true).now === 200);
  done();
})().catch(e => { console.error(e); process.exit(1); });
