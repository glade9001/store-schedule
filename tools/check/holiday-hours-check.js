// 國定假日時數：2027-01 起工讀只算當天 00:00–24:00；聯鑫 2027 元旦單次特例（工讀加給＋正職補休，前後端一致）。假資料，不連線
const { loadFront, ok, bad, done, ROOT } = require('./lib'), fs = require('fs'), path = require('path'), vm = require('vm');
const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'salary-calc.js']);
const SC = vm.runInContext('SalaryCalc', c);
const H = { '2026-12-25': '行憲紀念日', '2027-01-01': '元旦', '2027-02-05': '除夕', '2027-02-06': '春節' };
const R = (day, shift, h, st, x) => Object.assign({ name: '甲', day, shift, actualHours: h, _store: st || '美德' }, x || {});
const hrs = (ym, ws, ...recs) => SC.calcEmpHolidayHours('甲', { currentMonth: ym, holidays: H, scheduleData: { [ws]: recs } });
const eq = (n, got, want) => got === want ? ok(n) : bad(n, `${got}，應為 ${want}`);
const W = '2026-W53';
eq('12/31 23-07 → 7 小時', hrs('2027-01', W, R('週四', '23-7', 8)), 7);
eq('1/1 23-07 → 1 小時', hrs('2027-01', W, R('週五', '23-7', 8)), 1);
eq('連兩晚 23-07 → 8 小時', hrs('2027-01', W, R('週四', '23-07', 8), R('週五', '23-07', 8)), 8);
eq('1/1 白天班整班算', hrs('2027-01', W, R('週五', '8-16', 8)), 8);
eq('半點班 12/31 23.5-07.5 → 7.5', hrs('2027-01', W, R('週四', '23.5-07.5', 8)), 7.5);
eq('16-24 不跨日、前一天的不算', hrs('2027-01', W, R('週四', '16-24', 8)), 0);
eq('兩頭班', hrs('2027-01', W, R('週五', '7-11,17-21', 8)), 8);
eq('改過實際時數 → 按比例', hrs('2027-01', W, R('週四', '23-7', 4)), 3.5);
eq('排休、特休不算', hrs('2027-01', W, R('週四', '排休', 0), R('週五', '特休', 0)), 0);
eq('連假相鄰：2/5 23-07 跨進 2/6 → 整班 8', hrs('2027-02', '2027-W05', R('週五', '23-7', 8)), 8);
eq('去別店支援的班也算', hrs('2027-01', W, R('週五', '23-7', 8, '美德', { name: '🆘待補1', supportEmp: '聯鑫-甲', approvalStatus: 'approved' })), 1);
eq('2026-12 照舊整班算', hrs('2026-12', '2026-W52', R('週五', '23-7', 8)), 8);
eq('2026-12 照舊：前一晚跨進來不算', hrs('2026-12', '2026-W52', R('週四', '23-7', 8)), 0);
eq('特例：聯鑫 12/31 19-03 整班 8', hrs('2027-01', W, R('週四', '19-03', 8, '聯鑫')), 8);
eq('特例：聯鑫 1/1 早班算、夜班不算', hrs('2027-01', W, R('週五', '08-16', 8, '聯鑫')) * 10 + hrs('2027-01', W, R('週五', '23-7', 8, '聯鑫')), 80);
eq('特例：聯鑫 12/31 早班不算', hrs('2027-01', W, R('週四', '08-16', 8, '聯鑫')), 0);
const det = (...r) => SC.detectHolidayWork('甲', '2027-01', { holidays: H, scheduleData: { [W]: r } }).length;
eq('特例補休：聯鑫 12/31 夜班、1/1 休 → 1 天', det(R('週四', '22-06', 8, '聯鑫'), R('週五', '排休', 0, '聯鑫')), 1);
eq('特例補休：12/31 晚班＋1/1 晚班也只有 1 天', det(R('週四', '16-04', 12, '聯鑫'), R('週五', '16-01', 9, '聯鑫')), 1);
eq('特例補休：只上 1/1 晚班 → 0', det(R('週五', '16-01', 9, '聯鑫')), 0);
eq('別店：12/31 夜班正職不補休、1/1 晚班照補', det(R('週四', '23-7', 8)) * 10 + det(R('週五', '15-23', 8)), 1);
// 前後端 holShiftCounts 要一致
const src = fs.readFileSync(path.join(ROOT, 'functions/schedule.js'), 'utf8'), b = {}; vm.createContext(b);
for (const n of ['holShiftException', 'holShiftCounts']) vm.runInContext(src.match(new RegExp('\\nfunction ' + n + '\\([\\s\\S]*?\\n}\\n'))[0], b);
let diff = '';
for (const hd of ['2027-01-01', '2027-02-06']) for (const st of ['聯鑫', '美德', '錦花']) for (const d of ['2026-12-31', '2027-01-01', '2027-01-02', '2027-02-05', '2027-02-06']) for (const s of ['7-15', '08-16', '15-23', '16-04', '23.5-07.5', '00-08', '7-11,17-21', '作帳'])
  if (c.holShiftCounts(hd, st, d, s) !== b.holShiftCounts(hd, st, d, s)) diff += [hd, st, d, s].join(' ') + '；';
diff ? bad('前後端規則一致', diff) : ok('前後端規則一致');
done();
