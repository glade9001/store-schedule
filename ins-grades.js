// 投保級距表（勞保／健保／勞退），依「薪資月份」用當年度的那一份（2026-12-27）
// 資料：settings/insuranceGrades＝最早那一份（2026）；之後每年一份 settings/insuranceGrades_2027、_2028…
//       哪年沒有新表就沿用前一年。舊年度的表不可覆蓋：12 月薪資是隔年 1 月才算。
// 薪資紀錄 insuranceGrade 存的是「表的第幾列」→ 換年度一定要用 convert() 對到新表，不能直接沿用數字。
//   rec.insYear＝這個列號屬於哪一年的表；沒有這個欄位＝最早那一份。
(function (root) {
  var BASE = 'insuranceGrades', tables = {}, baseYear = 0, tried = {}, failed = {}, bad = {};
  var num = function (v) { return +v || 0; };
  function docId(year) { return !baseYear || year === baseYear ? BASE : BASE + '_' + year; }

  /** 用表之前先驗：分類、級距連續、每一格保費都要等於依費率算出來的。回傳問題清單，空的＝可以用 */
  function check(t) {
    var e = [], gs = (t && t.grades) || [];
    if (!t || !t.year || !t.laborRate || !t.healthRate || !t.pensionRate || !t.healthMinSalary || !t.laborMaxSalary || !t.pensionMaxSalary) return ['缺少年度或費率'];
    if (gs.length < 60) return ['級距只有 ' + gs.length + ' 列'];
    gs.forEach(function (g, i) {
      if (g.type !== 'partTime' && g.type !== 'fullTime') { e.push('第 ' + (i + 1) + ' 列沒有分類'); return; }
      if (i && !(g.insuredSalary > gs[i - 1].insuredSalary)) e.push('第 ' + (i + 1) + ' 列級距順序不對');
      if (i && g.wageMin !== gs[i - 1].wageMax + 1) e.push('第 ' + (i + 1) + ' 列薪資範圍沒接上');
      var r = calcRow(g, t);
      ['laborEmp', 'laborEr', 'healthEmp', 'healthEr', 'pension'].forEach(function (k) { if (r[k] !== g[k]) e.push(g.insuredSalary + ' 的 ' + k + ' 是 ' + g[k] + '，應為 ' + r[k]); });
    });
    return e;
  }
  /** 驗過才收；沒過就記下來，那一年當作讀不到（不拿錯的表算薪資） */
  function take(y, t) {
    var e = +t.year === y ? check(t) : ['年度不符'];
    bad[y] = e; failed[y] = e.length > 0;
    if (e.length) delete tables[y]; else tables[y] = t;
  }

  /** 讀到 ym 那年為止需要的表；讀失敗的年度會記下來（跟「沒有這一年」分開），下次再讀 */
  async function load(db, ym) {
    var col = db.collection('settings');
    if (!baseYear) { var b = await col.doc(BASE).get(); if (!b.exists) return; baseYear = +b.data().year; take(baseYear, b.data()); }
    else if (!tables[baseYear]) { var b2 = await col.doc(BASE).get(); if (b2.exists) take(baseYear, b2.data()); }
    for (var y = baseYear + 1, jobs = []; y <= +String(ym).slice(0, 4); y++) if (!tables[y] && !tried[y]) jobs.push(y);
    await Promise.all(jobs.map(async function (y) {
      try { var d = await col.doc(BASE + '_' + y).get(); failed[y] = false; if (d.exists) take(y, d.data()); tried[y] = !failed[y]; }
      catch (e) { failed[y] = true; }
    }));
  }
  /** 這個月該用哪一份：生效日在當月 1 號（含）以前、最新的；中間有年度讀失敗 → null（不可默默拿舊表算） */
  function forMonth(ym) {
    var Y = +String(ym).slice(0, 4), first = String(ym).slice(0, 7) + '-01';
    for (var y = Y; y > baseYear; y--) {
      if (failed[y]) return null;
      if (tables[y] && (tables[y].effectiveDate || y + '-01-01') <= first) return tables[y];
    }
    return tables[baseYear] || null;
  }
  function ofRec(rec) { return tables[(rec && rec.insYear) || baseYear] || null; }
  function stamp(rec, t) { if (t && t.year !== baseYear) rec.insYear = t.year; else delete rec.insYear; }

  /** 舊表第 idx 列 → 新表第幾列。月薪制：同金額，沒有就往上一級（基本工資調高時最低那級會這樣）；部分工時：同上限，沒有就往上 */
  function remap(idx, from, to) {
    if (idx == null || idx < 0) return idx;
    var g = from && from.grades && from.grades[idx]; if (!g) return null;
    var k = g.type === 'partTime' ? 'wageMax' : 'insuredSalary', best = -1, full = -1;
    to.grades.forEach(function (x, i) {
      if (x.type === 'fullTime' && (full < 0 || x.insuredSalary < to.grades[full].insuredSalary)) full = i;
      if (x.type === g.type && x[k] >= g[k] && (best < 0 || x[k] < to.grades[best][k])) best = i;
    });
    return best >= 0 ? best : g.type === 'partTime' ? full : null;
  }
  /** 把一筆紀錄換到 to 那一年的表：列號＋整月保費。有換回 true。手動修正過的只換列號、不動金額 */
  function convert(rec, to) {
    var from = ofRec(rec);
    if (!rec || !to || !from || from.year === to.year) return false;
    var i = remap(rec.insuranceGrade, from, to), g = i != null && i >= 0 ? to.grades[i] : null;
    if (g && !rec.insManual) {
      var full = rec.insFull || rec, noHealth = !!rec.healthUninsured || !num(full.healthInsurance);
      rec.insFull = null; rec.insDays = null;   // 呼叫端再依到職／離職按天數算
      rec.laborInsurance = num(g.laborEmp); rec.laborEr = num(g.laborEr); rec.pensionEr = num(g.pension);
      rec.healthInsurance = noHealth ? 0 : num(g.healthEmp); rec.healthEr = noHealth ? 0 : num(g.healthEr);
      rec.dependentInsurance = rec.healthInsurance * num(rec.dependentCount);
      if (rec._healthErBackup) rec._healthErBackup = num(g.healthEr);
    }
    if (rec.insuranceGrade != null) rec.insuranceGrade = i;
    if (rec.ptm && rec.ptm.baseGradeIdx != null) rec.ptm = Object.assign({}, rec.ptm, { baseGradeIdx: remap(rec.ptm.baseGradeIdx, from, to) });
    stamp(rec, to);
    return true;
  }

  /** 依費率算一列。勞保＝普通事故＋就業保險「各自」四捨五入；健保雇主乘平均眷口數；2026 整張表 82 列都對得上官方數字 */
  function calcRow(g, t) {
    var r = function (x) { return Math.floor(x + 0.5 + 1e-9); };
    var ei = num(t.empInsRate) || 10, li = num(t.laborRate) - ei, h = num(t.healthRate) / 10000;
    var ls = Math.min(Math.max(g.insuredSalary, num(t.laborMinSalary) || 11100), num(t.laborMaxSalary));
    var hs = Math.max(g.insuredSalary, num(t.healthMinSalary)), ps = Math.min(g.insuredSalary, num(t.pensionMaxSalary));
    var es = Math.min(Math.max(g.insuredSalary, num(t.laborMinSalary) || 11100), num(t.empInsMaxSalary) || num(t.laborMaxSalary));   // 就保上限跟勞保不同時才設 empInsMaxSalary
    var two = function (p) { return r(ls * li * p / 1000) + r(es * ei * p / 1000); };
    return Object.assign({}, g, {
      laborEmp: two(0.2), laborEr: two(0.7), healthEmp: r(hs * h * 0.3), healthEr: r(hs * h * 0.6 * (num(t.healthDepFactor) || 1.56)),
      pension: r(ps * num(t.pensionRate) / 1000)
    });
  }
  root.InsGrades = { load: load, forMonth: forMonth, ofRec: ofRec, stamp: stamp, remap: remap, convert: convert, calcRow: calcRow, docId: docId,
    years: function () { return Object.keys(tables).map(Number).sort(); }, byYear: function (y) { return tables[y] || null; },
    check: check, problems: function (y) { return bad[y] || []; } };
})(window);
