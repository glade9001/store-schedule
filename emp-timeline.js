// 員工異動時間軸（2027-01-01 使用者）：到職、轉正、轉工讀、調店、職稱、離職、回歸、薪水，依日期排成一條。
// 來源：門市員工檔（調店、離職、轉工讀）、特休帳本（到職日、轉正日 regularDate）、employmentLog（前一段任職）、帳號的職稱異動、empEvents（之後每次異動都記）。
// etBuild 是純函式（tools/check/emp-timeline-check.js）；其餘負責讀資料與畫面。
var ET_ICON = { hire: '🌱', rehire: '🔄', regular: '⭐', part: '🕐', transfer: '🏪', role: '🪪', retire: '🚪', pay: '💰' };
var ET_PAY_FROM = '2026-05';   // 三店都正式發布薪資的第一個月；更早是試用，底薪填法不同，比了會像減薪
/** 一筆薪資紀錄的敘薪方式：工讀看時薪、正職看底薪＋職務津貼、部分工時月薪看月薪；看不出來回 null（不可當成 0） */
function etPayOf(rec) {
  var v = function (x) { return parseFloat(x) || 0; }, ptm = rec.ptm && v(rec.ptm.monthly);
  if (ptm) return { kind: '部分工時月薪', amt: ptm, bonus: 0 };
  if (rec.role === '工讀' || rec.payAsPartTime) return v(rec.wage) > 0 && v(rec.wage) < 1000 ? { kind: '時薪', amt: v(rec.wage), bonus: 0 } : null;
  return v(rec.baseSalary) > 0 ? { kind: '底薪', amt: v(rec.baseSalary), bonus: v(rec.roleBonus) } : null;
}
/** pays [{ym, rec}]（只放已發布的月份）→ [{ym, text}]，只留有變動的月份 */
function etPayChanges(pays) {
  var $ = function (n) { return '$' + n.toLocaleString('en-US'); }, prev = null, out = [];
  pays.slice().sort(function (a, b) { return a.ym.localeCompare(b.ym); }).forEach(function (x) {
    var p = etPayOf(x.rec), t = []; if (!p || x.ym < ET_PAY_FROM) return;
    if (!prev || prev.kind !== p.kind) t.push((prev ? '改領' : '') + p.kind + ' ' + $(p.amt) + (p.bonus ? '＋職務津貼 ' + $(p.bonus) : ''));
    else {
      if (prev.amt !== p.amt) t.push(p.kind + ' ' + $(prev.amt) + ' → ' + $(p.amt));
      if (prev.bonus !== p.bonus) t.push('職務津貼 ' + $(prev.bonus) + ' → ' + $(p.bonus));
    }
    if (t.length) out.push({ ym: x.ym, text: t.join('、'), first: !prev });
    prev = p;
  });
  return out;
}
/**
 * @param o { hire 最早到職日, regular 轉正日, stores:[{store,data}], log:[employmentLog], history:[changeHistory], events:[empEvents], pays:[{ym,rec}], today }
 * @returns [{date,type,text,future}] 舊的在前
 */
function etBuild(o) {
  var out = [], add = function (date, type, text) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(date || '')) return; date = date.slice(0, 10);
    if (out.some(function (x) { return x.date === date && x.type === type; })) return;
    out.push({ date: date, type: type, text: text, future: date > o.today });
  };
  var stores = o.stores || [], log = (o.log || []).slice().sort(function (a, b) { return String(a.hireDate).localeCompare(String(b.hireDate)); });
  var cur = stores.filter(function (s) { return s.data.status !== '調走'; });
  function firstStore() {
    var t = stores.filter(function (s) { return s.data.transferFrom; }).sort(function (a, b) { return String(a.data.transferDate).localeCompare(String(b.data.transferDate)); })[0];
    return t ? t.data.transferFrom : (cur[0] || stores[0] || {}).store || '';
  }
  log.forEach(function (l, i) {
    add(l.hireDate, i ? 'rehire' : 'hire', (i ? '回歸 ' : '到職 ') + (l.store || ''));
    add(l.regularDate, 'regular', '轉正');
    add(l.retireDate, 'retire', '離職 ' + (l.store || ''));
  });
  // 之後記的事件比較完整，先放；同一天同種類只留一筆
  (o.events || []).forEach(function (e) { add(e.date, e.type, e.text); });
  var back = stores.filter(function (s) { return s.data.status !== '調走' && s.data.status !== '離職'; })[0];
  add(o.hire, log.length ? 'rehire' : 'hire', log.length ? '回歸 ' + ((back || {}).store || firstStore()) : '到職 ' + firstStore());
  stores.forEach(function (s) {
    var d = s.data;
    if (d.transferDate && d.transferFrom) add(d.transferDate, 'transfer', '調店 ' + d.transferFrom + ' → ' + s.store);
    else if (d.transferDate && d.transferTo) add(d.transferDate, 'transfer', '調店 ' + s.store + ' → ' + d.transferTo);
    if (d.partTimeFrom) add(d.partTimeFrom, 'part', '轉工讀');
    if (d.retireDate) add(d.retireDate, 'retire', '離職 ' + s.store);
  });
  add(o.regular, 'regular', '轉正');
  // 帳號上的職稱異動記的是「操作那天」：前後 45 天內已有轉正／轉工讀就不重複列
  var near = function (date, type) { return out.some(function (x) { return x.type === type && Math.abs(Date.parse(x.date) - Date.parse(date)) < 45 * 864e5; }); };
  (o.history || []).forEach(function (h) {
    var r = h.roleChange; if (!r || !h.effectDate) return;
    var type = r.to === '工讀' ? 'part' : r.from === '工讀' ? 'regular' : 'role';
    if (type !== 'role' && near(h.effectDate, type)) return;
    add(h.effectDate, type, '職稱 ' + r.from + ' → ' + r.to);
  });
  // 薪水：那個月才到職／回歸的，日期用到職那天，不要排到到職前面
  etPayChanges(o.pays || []).forEach(function (p) {
    var h = out.filter(function (x) { return (x.type === 'hire' || x.type === 'rehire') && x.date.slice(0, 7) === p.ym; })[0];
    add(h ? h.date : p.ym + '-01', 'pay', p.text + (p.first && !h ? '（最早的紀錄）' : ''));
  });
  var ord = { retire: 0, hire: 1, rehire: 1, transfer: 2, part: 3, regular: 3, role: 4, pay: 5 };
  return out.sort(function (a, b) { return a.date.localeCompare(b.date) || ord[a.type] - ord[b.type]; });
}
/** 記一筆異動；記不到不影響原本的動作（時間軸還有其他來源） */
async function etLog(emp, type, date, text, by) {
  try { await window.db.collection('employees').doc(emp).collection('empEvents').doc(type + '_' + date).set({ type: type, date: date, text: text, by: by || '', at: new Date().toISOString() }); }
  catch (e) { console.warn('異動紀錄沒記到', e); }
}
async function etUnlog(emp, type, date) {
  if (date) await window.db.collection('employees').doc(emp).collection('empEvents').doc(type + '_' + date).delete().catch(function (e) { console.warn('異動紀錄沒刪到', e); });
}
/**
 * 已發布的薪資。金額不可寫進 empEvents（那裡登入就讀得到），每次都從薪資文件讀：
 * 看自己走 getMySalary（只回本人）；看別人直接讀，店長只讀得到本店（firestore.rules）。
 */
async function etLoadPays(emp, stores, me) {
  var now = lvLocalYmd().slice(0, 7), months = [], out = [];
  if (me.empName === emp) {
    for (var y = +now.slice(0, 4), m = +now.slice(5); months.length < 36; m--) {
      if (!m) { m = 12; y--; }
      var ym = y + '-' + String(m).padStart(2, '0'); if (ym < ET_PAY_FROM) break; months.push(ym);
    }
    var r = await firebase.app().functions('asia-east1').httpsCallable('getMySalary')({ months: months, prefer: me.store || '', publishedOnly: true });
    return r.data.items.filter(function (i) { return i.rec && i.status === 'published'; }).map(function (i) { return { ym: i.ym, rec: i.rec }; });
  }
  var all = me.permission === 'owner' || me.permission === 'admin';
  if (!all && me.permission !== 'manager') return [];
  var snaps = await Promise.all(stores.filter(function (s) { return all || s === me.store; }).map(function (s) {
    return window.db.collection('stores').doc(s).collection('salary').where('status', '==', 'published').get(); }));
  snaps.forEach(function (q) { q.forEach(function (d) {
    var rec = (d.data().records || []).filter(function (x) { return x && x.empName === emp; })[0];
    if (rec) out.push({ ym: d.id, rec: rec });
  }); });
  return out;
}
/** 讀一個人的時間軸；任何一項讀失敗就丟錯，不顯示不完整的紀錄 */
async function etLoad(emp, storeNames, me) {
  var ref = window.db.collection('employees').doc(emp), today = lvLocalYmd();
  var r = await Promise.all([lvLeavesSnap(emp, new Date().getFullYear()), ref.collection('employmentLog').get(), ref.collection('empEvents').get(), window.db.collection('account').where('empName', '==', emp).get()]
    .concat(storeNames.map(function (s) { return window.db.collection('stores').doc(s).collection('employees').doc(emp).get(); })));
  var docs = function (q) { var a = []; q.forEach(function (d) { a.push(d.data()); }); return a; };
  var lv = r[0].exists ? r[0].data() : {}, hist = [];
  docs(r[3]).forEach(function (a) { hist = hist.concat(a.changeHistory || []); });
  var first = lv.firstHireDate || lv.hireDate || '', stores = r.slice(4).map(function (d, i) { return { store: storeNames[i], data: d.exists ? d.data() : null }; }).filter(function (x) { return x.data; });
  var pays = await etLoadPays(emp, stores.map(function (x) { return x.store; }), me || {});
  return { list: etBuild({ hire: first, regular: lv.regularDate, stores: stores, log: docs(r[1]), events: docs(r[2]), history: hist, pays: pays, today: today }) };
}
function etHtml(list) {
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  if (!list.length) return '<p class="et-empty">還沒有異動紀錄</p>';
  return '<ol class="et">' + list.map(function (x) {
    return '<li class="' + x.type + (x.future ? ' future' : '') + '"><i aria-hidden="true">' + (ET_ICON[x.type] || '•') + '</i><div><b>' + esc(x.text) + (x.future ? '<em>尚未生效</em>' : '') + '</b><span>' + x.date.replace(/-/g, '/') + '</span></div></li>';
  }).join('') + '</ol>';
}
