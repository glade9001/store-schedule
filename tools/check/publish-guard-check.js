// 薪資發布防誤按（2027-01-01）：系統管理員送審後跟店長一樣、發布要過確認視窗、剛送出 3 秒內不能發。假資料，不連線
const vm = require('vm'), { loadFront, ok, bad, done } = require('./lib');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
function page(perm, status, store) {
  const c = loadFront(['holidays.js', 'leave-rules.js', 'shift-utils.js', 'salary-calc.js', 'rest-days.js', 'leave-settle.js', 'ins-grades.js', 'min-wage.js', 'salary-page.js'], { confirm: () => true, alert: () => {} });
  c.__w = []; const ref = { collection: () => ({ doc: () => ref }), set: async d => { c.__w.push(d.status); } }; c.db = { collection: () => ({ doc: () => ref }) };
  const run = s => vm.runInContext(s, c);
  run(`currentUser={permission:'${perm}',store:'甲店',displayName:'某'};currentStore='${store || '甲店'}';currentMonth='2026-12';empList=[{name:'A',role:'正職'},{name:'B',role:'正職'}];
    salaryData={status:'${status}',records:[{empName:'A'},{empName:'B'},{empName:'已調走'}]};calcTotal=()=>1000;insTableReady=()=>true;confirmWageLow=()=>true;expiryAllHandled=async()=>true;holidayDoubleList=async()=>[];
    collectRecords=()=>{};stampPayHashes=()=>{};renderEmpList=()=>{};renderMonthInfo=()=>{};updateStatusBadge=()=>{};settleCaseOf=()=>null;calcMonthOffDays=()=>99;`);
  return { run, c, bar: () => { run('renderBottomAction()'); return c.els.bottomAction.innerHTML; } };
}
(async () => {
  let p = page('admin', 'submitted'), h = p.bar();
  t('管理員自己的店：等審核＋收回，沒有發布大按鈕', /等加盟主審核/.test(h) && /收回修改/.test(h) && !/✅ 發布/.test(h) && /class="proxy-publish"/.test(h));
  t('管理員送審後不能直接改（避免自動存回草稿）', p.run('isReadonly()') === true);
  h = page('admin', 'submitted', '乙店').bar(); t('管理員看別店：退回（會通知店長）', /↩️ 退回</.test(h) && !/✅ 發布/.test(h));
  p = page('owner', 'submitted'); h = p.bar(); t('加盟主照舊：退回、修正、發布', /退回/.test(h) && /修正/.test(h) && /✅ 發布/.test(h) && !/proxy-publish/.test(h) && p.run('isReadonly()') === false);
  h = page('manager', 'submitted').bar(); t('店長照舊：只有收回', /收回修改/.test(h) && !/發布/.test(h));
  p = page('admin', 'submitted'); let r = p.run('publishSalary()'); await new Promise(x => setTimeout(x, 5));
  const b = p.c.els.publishBody.innerHTML; t('確認視窗寫出門市、月份、人數、總額（不含已調走的人）', /甲店/.test(b) && /12/.test(b) && /2 人/.test(b) && /\$2,000/.test(b) && p.c.els.publishGo.textContent === '發布甲店薪資', b);
  p.run('answerPublish(false)'); await r; t('按先不要 → 沒有寫入', p.c.__w.length === 0);
  r = p.run('publishSalary()'); await new Promise(x => setTimeout(x, 5)); p.run('answerPublish(true)'); await r; t('按發布 → 寫入已發布', p.c.__w.join() === 'published');
  for (const perm of ['admin', 'owner']) {
    p = page(perm, 'submitted'); p.run('publishHoldUntil=Date.now()+3000'); h = p.bar(); await p.run('publishSalary()');
    t(`剛送出 3 秒內不能發布（${perm}）`, /publishSalary\(\)" disabled/.test(h) && p.c.__w.length === 0); p.run('clearTimeout(publishHoldTimer)');
  }
  p = page('admin', 'draft'); await p.run('publishSalary()'); t('草稿不能直接發布', p.c.__w.length === 0);
  p = page('owner', 'draft'); p.run('alignHolidayComp=async()=>null'); await p.run('submitSalary()'); t('真的送出後會啟動 3 秒保護', p.c.__w.join() === 'submitted' && p.run('publishHoldUntil > Date.now()'), p.c.__w.join()); 
  done();
})();
