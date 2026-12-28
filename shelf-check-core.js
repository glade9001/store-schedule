// 即期品檢查表（2026-12-28 使用者；先限美德）。判斷規則與讀取，檢查頁與首頁待處理共用。本檔頂層只有 function（前綴 sh）。
// 規則：每架 2 個月挑一次，1 月挑 2、3 月到期的，3 月再挑 4、5 月。各架各算各的。
//   第一次（從沒看過）連當月一起挑；之後當月的上一輪已經挑過。拖過頭 → 從上次挑到的隔月接著挑，中間不漏。
//   打一個勾＝即期品和清潔都做完。
// 資料：stores/{店}/config/shelfCheck ＝ { shelves:[{id,name,off}], last:{ id:{date,thru,from,by,prev,ev} } }（thru＝已挑到哪個月 YYYY-MM）
//       stores/{店}/shelfChecks/{自動} ＝ 每次打勾一筆（歷史紀錄）
function shStores() { return ['美德']; }
/** 預設名單照改裝前手繪圖（扣掉鮮食、乳品、3C、襪子）；店長存過就用存的 */
function shDefault() {
  return ['專案', '不冰水', '精品用品', '精品零食', '玩具', '日用品', '衛生用品', '百貨1', '百貨2', '文具',
    '架前架1（思樂冰・咖啡機）', '架前架2（機02）', '架前架3（機01）', '落地1', 'i划算', '落地2', '落地3', '落地4', '調味',
    '泡麵1', '泡麵2', '泡麵3', '泡麵庫存', '糖果1', '糖果2', '糖果3', '精補', '烈酒', '禮盒',
    '零食1', '零食2', '零食3', '零食4', '零食5', '零食6', '吊掛（含左右兩側）', '常溫1', '常溫2', '常溫3', '常溫4', '啤酒', '冷凍',
    '子櫃', '臥式', '餅乾庫存（1F＋2F）'].map(function (n, i) { return { id: 's' + String(i + 1).padStart(2, '0'), name: n }; });
}
function shToday() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function shAdd(ym, k) { var t = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7)) - 1 + k; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); }

/** 這架今天的狀態：late＝從沒看過或已過期限、due＝這個月該挑、ok＝還沒輪到；from～to＝這次要挑哪幾個月到期的 */
function shState(last, today) {
  var m = today.slice(0, 7), to = shAdd(m, 2);
  if (!last || !last.thru) return { st: 'late', from: m, to: to };
  return { st: m > last.thru ? 'late' : m === last.thru ? 'due' : 'ok', from: shAdd(last.thru, 1), to: to };
}
/** 「2、3 月」；跨年寫成「12、1、2 月」 */
function shMonths(from, to) { var a = []; for (var m = from; m <= to && a.length < 24; m = shAdd(m, 1)) a.push(+m.slice(5)); return a.join('、') + ' 月'; }

/** 排好的清單：todo 最久沒看的在前（從沒看過的最前，同一天照貨架順序）、done＝還沒輪到，最近看的在前 */
function shRows(cfg, today) {
  var last = (cfg && cfg.last) || {}, list = (cfg && cfg.shelves) || shDefault();
  var rows = list.map(function (s, i) { return Object.assign({ id: s.id, name: s.name, off: !!s.off, i: i, last: last[s.id] || null }, shState(last[s.id], today)); })
    .filter(function (r) { return !r.off; });
  var d = function (r) { return (r.last && r.last.date) || ''; };
  return {
    todo: rows.filter(function (r) { return r.st !== 'ok'; }).sort(function (a, b) { return d(a) < d(b) ? -1 : d(a) > d(b) ? 1 : a.i - b.i; }),
    done: rows.filter(function (r) { return r.st === 'ok'; }).sort(function (a, b) { return d(a) > d(b) ? -1 : d(a) < d(b) ? 1 : a.i - b.i; })
  };
}
function shRef(store) { return window.db.collection('stores').doc(store).collection('config').doc('shelfCheck'); }
/** 首頁待處理那一行要不要顯示：使用者 2026-12-28「先保留不上線」，要開改成 true */
function shHomeOn() { return false; }
/** 首頁一行：只有開放的門市才讀（1 份文件）；沒有要挑的回 null */
async function shHome(store) {
  if (!shHomeOn() || shStores().indexOf(store) < 0) return null;
  var s = await shRef(store).get(), t = shRows(s.exists ? s.data() : null, shToday()).todo;
  return t.length ? { n: t.length, late: t.filter(function (r) { return r.st === 'late'; }).length } : null;
}
