// 最低工資（勞動部公告；每年新數字加在最上面）。薪資頁低於標準會提醒、新增工讀的預設時薪也讀這裡。
// 2027：https://www.mol.gov.tw/1607/1632/1633/102791/
(function (root) {
  var T = [
    { from: '2027-01', hour: 205, month: 30900 },
    { from: '2026-01', hour: 196, month: 29500 },
  ];
  function of(ym) { ym = String(ym).slice(0, 7); return T.filter(function (x) { return x.from <= ym; })[0] || T[T.length - 1]; }
  /** 這筆薪資有沒有低於當月標準；沒有回 null。部分工時月薪換算成時薪（月薪 ÷ 約定天數 ÷ 8） */
  function check(rec, ym, isPart) {
    var m = of(ym), v;
    if (!isPart) { v = parseFloat(rec.baseSalary) || 0; return v < m.month ? { label: '底薪', now: v, need: m.month } : null; }
    if (rec.ptm) { v = Math.floor((parseFloat(rec.ptm.monthly) || 0) / ((parseFloat(rec.ptm.agreedDays) || 15) * 8) * 10) / 10; return v < m.hour ? { label: '月薪換算時薪', now: v, need: m.hour } : null; }
    v = parseFloat(rec.wage) || 0;
    return v < m.hour ? { label: '時薪', now: v, need: m.hour } : null;
  }
  root.MinWage = { of: of, check: check };
})(window);
