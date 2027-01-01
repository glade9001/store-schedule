// 工讀（含領時薪）滿年度不提醒特休（使用者 2027-01-01）；正職照舊。只抽判斷式跑假資料，不連線
const fs = require('fs'), path = require('path'), vm = require('vm'), { ROOT, ok, bad, done } = require('./lib');
const rd = f => fs.readFileSync(path.join(ROOT, f), 'utf8'), t = (n, c) => c ? ok(n) : bad(n);
const ctx = {}; vm.createContext(ctx); vm.runInContext(rd('leave-rules.js'), ctx);
const src = rd('home-pending.js').match(/const isPT = lvIsPayPartTime[\s\S]*?const whenTxt/)[0].replace(/const whenTxt$/, '');
const due = (emp, d) => { ctx.emp = emp; ctx.d = d; return vm.runInContext(`(() => { const todayStr = '2027-01-01', batches = []; ${src} return dueNow(d); })()`, ctx); };
t('首頁：工讀週年當天不提醒', !due({ role: '工讀' }, '2027-01-01'));
t('首頁：領時薪的店長不提醒', !due({ role: '店長', payAsPartTime: true }, '2027-01-01'));
t('首頁：正職當天與過後都提醒', due({ role: '正職' }, '2027-01-01') && due({ role: '正職' }, '2026-12-01'));
t('首頁：正職辦離職中不提醒', !due({ role: '正職', retireDate: '2027-02-01' }, '2027-01-01'));
const ex = {}; vm.createContext(ex); vm.runInContext(rd('export-page.js').match(/const annualRemindable = .*/)[0].replace('const ', 'var '), ex);
t('匯出：只列正職', !ex.annualRemindable({ role: '工讀' }) && !ex.annualRemindable({ role: '店長', payAsPartTime: true }) && ex.annualRemindable({ role: '正職' }));
done();
