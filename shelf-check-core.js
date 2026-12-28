// 即期品檢查表（2026-12-28 使用者；先限美德）。判斷規則與讀取，檢查頁與首頁待處理共用。本檔頂層只有 function（前綴 sh）。
// 規則：每架 2 個月挑一次，1 月挑 2、3 月到期的，3 月再挑 4、5 月。各架各算各的。
//   第一次（從沒看過）連當月一起挑；之後當月的上一輪已經挑過。拖過頭 → 從上次挑到的隔月接著挑，中間不漏。
//   打一個勾＝即期品和清潔都做完。
// 資料：stores/{店}/config/shelfCheck ＝ { layout, shelves:[{id,name,off}], last:{ id:{date,thru,from,by,prev,ev} } }（thru＝已挑到哪個月 YYYY-MM）
//       stores/{店}/shelfChecks/{自動} ＝ 每次打勾一筆（歷史紀錄）
function shStores() { return ['美德']; }
/**
 * 店內圖＝預設貨架名單（美德 RESTORE 圖 2026-11-06 修正版＋使用者 2026-12-28 現場更正；只求相對位置跟順序對，不照比例，手機上才點得到）。
 * 每格 [代號或''（不用挑，灰色）, 名稱, x, y, 寬, 高, 直書]；分兩張：入口這側（圖的左半）、賣場這側（右半）。
 * ⚠️ 代號一旦有人打過勾就不能改；增減貨架請加新代號。圖上短名直接用貨架名稱（括號去掉）。
 */
function shMap() {
  return [
    { t: '入口・櫃台這側', h: 232, b: [
      ['', '座位區', 0, 52, 60, 104], ['', '咖啡機・製冰機', 80, 0, 200, 46], ['', 'EC置物櫃', 296, 0, 134, 46],
      ['', '櫃台', 80, 70, 200, 30], ['r49', '架前架1', 80, 102, 66, 40], ['r50', '架前架2', 147, 102, 66, 40], ['r51', '架前架3', 214, 102, 66, 40],
      ['r52', '落地1', 296, 86, 44, 48], ['r53', '落地2', 341, 86, 44, 48], ['r54', '落地3', 386, 86, 44, 48],
      ['', '3C', 28, 164, 46, 30], ['r06', '專案', 76, 184, 46, 48], ['r07', '不冰水', 124, 184, 48, 48], ['', '大門', 186, 206, 70, 26],
      ['', '烘焙', 328, 184, 44, 48], ['r10', '國際精品（食品）', 374, 184, 56, 48]] },
    { t: '賣場這側', h: 500, b: [
      ['r11', '水類＋啤酒庫存', 10, 0, 66, 58], ['r12', '常溫1', 82, 0, 42, 58], ['r13', '常溫2', 125, 0, 42, 58], ['r14', '常溫3', 168, 0, 42, 58], ['r15', '常溫4', 211, 0, 42, 58],
      ['r16', '啤酒1（大冰箱）', 254, 0, 42, 58], ['r17', '冷凍', 297, 0, 42, 58],
      ['r18', '零食3', 30, 82, 46, 52], ['r19', '零食4', 30, 136, 46, 52], ['r20', '零食5', 30, 190, 46, 52], ['r21', '走秀（樓梯旁）', 30, 252, 46, 46],
      ['r24', '零食1', 128, 106, 45, 46], ['r25', '零食2', 174, 106, 45, 46], ['r26', '零食6', 220, 106, 45, 46], ['r55', '落地4', 82, 154, 44, 46], ['', '乳品1～3', 128, 154, 137, 46],
      ['', '鮮食', 338, 82, 48, 42], ['', '速食1', 338, 126, 48, 42], ['', '速食2', 338, 170, 48, 42], ['', '速食3', 338, 214, 48, 42], ['', '吊掛', 312, 206, 24, 50, 1],
      ['r29', '啤酒2（右牆）', 338, 258, 48, 52], ['', '甜點', 338, 312, 48, 42], ['r30', '餅乾庫存（1F＋2F）', 390, 160, 40, 64], ['r31', '泡麵庫存', 390, 226, 40, 64],
      ['r32', '區域', 140, 240, 24, 98, 1], ['r33', '健美', 166, 240, 45, 48], ['r34', '烈酒', 212, 240, 45, 48], ['r35', '禮盒', 258, 240, 45, 48], ['r36', '麵食1', 166, 290, 45, 48], ['r37', '麵食2', 212, 290, 45, 48], ['r38', '麵食3', 258, 290, 45, 48],
      ['r40', '糖果1', 0, 326, 42, 46], ['r41', '糖果2', 43, 326, 42, 46], ['r42', '糖果3', 86, 326, 42, 46], ['r43', '食材調味品', 0, 374, 42, 46], ['r44', '用品3', 43, 374, 42, 46], ['r45', '用品4（文具）', 86, 374, 42, 46],
      ['', '自助區', 0, 452, 128, 48], ['r46', '用品1', 146, 452, 46, 48], ['r47', '用品2', 193, 452, 46, 48], ['r56', '冷凍子櫃', 250, 452, 46, 48], ['r57', '冷凍臥式', 297, 452, 46, 48], ['', '側門', 358, 474, 50, 26]] }
  ];
}
/** 預設名單＝圖上要挑的那些；店長存過就用存的 */
function shDefault() {
  return shMap().reduce(function (a, z) { return a.concat(z.b.filter(function (b) { return b[0]; }).map(function (b) { return { id: b[0], name: b[1] }; })); }, []);
}
/** 店面配置版本：改裝換圖時改這個，並給新代號 */
function shLayout() { return '20261228'; }
/**
 * 資料庫存的 → 現在該用的。存的是舊配置（或還沒存過）就換成現在這張圖的名單；last 照留（舊代號對不到新貨架，不會誤認）。
 * 2026-12-28：改裝前的名單上線後有人試勾，舊 45 架已存進資料庫。
 */
function shUse(data) {
  if (data && data.layout === shLayout() && data.shelves) return data;
  return { layout: shLayout(), shelves: shDefault(), last: (data && data.last) || {} };
}
function shToday() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function shAdd(ym, k) { var t = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7)) - 1 + k; return Math.floor(t / 12) + '-' + String(t % 12 + 1).padStart(2, '0'); }

/** 第一輪從這個月算（使用者 2026-12-28：第一次啟用就是挑 1、2、3 月）：12 月底先開始勾，也當成 1 月 */
function shStart() { return '2027-01'; }
/** 這架今天的狀態：late＝從沒看過或已過期限、due＝這個月該挑、ok＝還沒輪到；from～to＝這次要挑哪幾個月到期的 */
function shState(last, today) {
  var m = today.slice(0, 7); if (m < shStart()) m = shStart();
  var to = shAdd(m, 2);
  if (!last || !last.thru) return { st: 'late', from: m, to: to };
  return { st: m > last.thru ? 'late' : m === last.thru ? 'due' : 'ok', from: shAdd(last.thru, 1), to: to };
}
/** 「2、3 月」；跨年寫成「12、1、2 月」 */
function shMonths(from, to) { var a = []; for (var m = from; m <= to && a.length < 24; m = shAdd(m, 1)) a.push(+m.slice(5)); return a.join('、') + ' 月'; }

/** 排好的清單：todo 最久沒看的在前（從沒看過的最前，同一天照貨架順序）、done＝還沒輪到，最近看的在前 */
function shRows(cfg, today) {
  cfg = shUse(cfg);
  var last = cfg.last || {}, list = cfg.shelves;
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
