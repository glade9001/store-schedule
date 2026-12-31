// 開運福袋 客人頁（LIFF，2026-12-25）——promo.html?p=bag 載入，登入與共用函式在 promo-liff.js
// 網址：https://liff.line.me/<LIFF_ID>?p=bag（群組）／?p=bag&src=qr（櫃台 QR）／&cid= 指定活動（測試用）
// ⚠️ 不可以用 ?c=：團購機器人會把群組裡 liff.line.me/...?c= 當成團購文案
var BG = { camp: null, items: [], mine: [], canBook: false, tab: 'list', open: null, f: { ip: '', price: '', kind: '', mine: true, avail: true }, busy: false, timer: 0 };

function bgHero() {
  document.body.className = 'bag';
  document.getElementById('heroTitle').textContent = '🧧 開運福袋';
  document.title = '開運福袋預訂';
}
function bgShow(html) { document.getElementById('app').innerHTML = html; }
function bgMoney(n) { return '$' + Number(n || 0).toLocaleString('en-US'); }
function bgDay() { var p = String((BG.camp && BG.camp.saleDate) || '').split('-'); return p.length === 3 ? (+p[1]) + '/' + (+p[2]) : ''; }

async function bgCall(action, extra) {
  var data = Object.assign({ action: action, idToken: PM.token }, extra || {});
  var cid = pmParam('cid'); if (/^[A-Za-z0-9_-]{1,40}$/.test(cid)) data.campaignId = cid;
  if (action === 'items') delete data.idToken;
  return (await pmTimeout(pmFn('promoBag')(data), 20000)).data;
}
function bgTake(r) {
  if (r.campaign) BG.camp = r.campaign;
  if (r.items) BG.items = r.items;
  if (r.mine) BG.mine = r.mine;
  BG.canBook = !!r.canBook;
}

async function bgStart() {
  bgShow('<div class="card"><div class="spin"></div><div class="sub">載入中…</div></div>');
  try {
    var r = await bgCall('state');
    if (!r.campaign) { bgShow(pmCard('🧧', '活動準備中', '請稍後再試')); return; }
    bgTake(r);
    document.getElementById('heroSub').textContent = BG.camp.storeName + '門市・' + bgDay() + ' 開賣';
    if (!r.joined) return bgAskGroup(false);
    bgRender(); bgPoll();
  } catch (e) { bgShow(pmCard('📶', '讀取失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="location.reload()">重新載入</button>')); }
}

// 第一次進來：確認已加入群組（遞補、缺貨都在群組 @ 客人）
function bgAskGroup(opened) {
  var url = BG.camp.groupInviteUrl;
  bgShow(pmCard('👋', '你已加入' + pmEsc(BG.camp.storeName) + '粉絲團了嗎？', '候補遞補與缺貨都在群組 @ 你，沒加入會 @ 不到',
    '<button type="button" class="btn red" onclick="bgJoined()">' + (opened ? '加入好了，開始選福袋' : '已加入，開始選福袋') + '</button>' +
    (url ? '<button type="button" class="btn green" onclick="bgOpenGroup()">還沒，點我加入</button>' : '')));
}
function bgOpenGroup() { liff.openWindow({ url: BG.camp.groupInviteUrl, external: false }); bgAskGroup(true); }
async function bgJoined() { await bgDo('join', {}, function () { bgRender(); bgPoll(); }); }

// 每 30 秒更新剩餘數量（畫面看得到時才更新）
function bgPoll() {
  if (BG.timer) return;
  BG.timer = setInterval(async function () {
    if (document.hidden || BG.busy || BG.tab !== 'list' || document.querySelector('.bg-mask')) return;
    try { var r = await bgCall('items'); if (BG.busy || document.querySelector('.bg-mask')) return; bgTake(r); if (BG.tab === 'list') bgRender(); } catch (e) { /* 下次再更新 */ }
  }, 30000);
}
async function bgDo(action, extra, done) {
  if (BG.busy) return;
  BG.busy = true;
  bgAsk('<div class="spin"></div><div class="sub">處理中…</div>');
  try { var r = await bgCall(action, extra); bgTake(r); BG.busy = false; bgClose(); done(r); }
  catch (e) { BG.busy = false; bgRender(); bgAsk('<div class="title">沒有完成</div><div class="sub">' + pmEsc(pmErr(e)) + '</div><button type="button" class="btn plain" onclick="bgClose()">知道了</button>'); }
}
function bgAsk(html) { bgClose(); var m = document.createElement('div'); m.className = 'bg-mask'; m.innerHTML = '<div class="bg-box">' + html + '</div>'; document.body.appendChild(m); }
function bgClose() { var m = document.querySelector('.bg-mask'); if (m) m.remove(); }
function bgTab(t) { BG.tab = t; bgRender(); window.scrollTo(0, 0); }

function bgRender() {
  var n = BG.mine.filter(function (o) { return /^(reserved|paid|waitlist)$/.test(o.status); }).length;
  bgShow('<div class="bg-tabs"><button type="button" class="' + (BG.tab === 'list' ? 'on' : '') + '" onclick="bgTab(\'list\')">福袋清單</button>' +
    '<button type="button" class="' + (BG.tab === 'mine' ? 'on' : '') + '" onclick="bgTab(\'mine\')">我的預訂' + (n ? '（' + n + '）' : '') + '</button></div>' +
    (BG.tab === 'list' ? bgList() : bgMine()));
  document.querySelectorAll('.bg-cat[data-c]').forEach(function (d) { d.addEventListener('toggle', function () { BG.open[d.getAttribute('data-c')] = d.open; }); });
}

// ===== 福袋清單 =====
// 全系列目錄（luckybag/catalog-2027.js 的 BG_CATALOG）＋門市實際進貨（雲端）。目錄有、門市沒有 → 「門市未進貨」
function bgAll() {
  var have = {}; BG.items.forEach(function (i) { have[i.sku] = i; });
  var cat = (typeof BG_CATALOG === 'undefined' ? [] : BG_CATALOG), seen = {};
  var rows = cat.filter(function (c) { return !c.hide || have[c.sku]; }).map(function (c) { seen[c.sku] = 1; var i = have[c.sku]; return i ? Object.assign({}, c, i, { kind: c.kind }) : Object.assign({ none: true, left: 0 }, c); });
  BG.items.forEach(function (i) { if (!seen[i.sku]) rows.push(Object.assign({ kind: i.category, ip: '其他' }, i)); });
  return rows;
}
// 篩選用官方公布的角色名稱（品名照總部品名表，不改）
var BG_IP = { 'KT': 'Hello Kitty', '咖波': '貓貓蟲咖波', '線條狗': '線條小狗', '牡蠣寶': '牡蠣寶寶', '奇蒂': '奇奇蒂蒂', '西村': '西村優志 studio UG', '大耳狗': '大耳狗喜拿', 'T&J': '湯姆貓與傑利鼠', '迪士尼': '迪士尼米奇' };
var BG_RANGE = [[0, 499], [500, 999], [1000, 1999], [2000, 99999]];
function bgUniq(rows, k) { var o = []; rows.forEach(function (r) { if (o.indexOf(r[k]) < 0) o.push(r[k]); }); return o; }
function bgSel(key, label, opts) {
  return '<select aria-label="' + label + '" class="' + (BG.f[key] ? 'on' : '') + '" onchange="BG.f.' + key + '=this.value;bgRender()"><option value="">' + label + '</option>' +
    opts.map(function (o) { return '<option value="' + pmEsc(o[0]) + '"' + (BG.f[key] === String(o[0]) ? ' selected' : '') + '>' + pmEsc(o[1]) + '</option>'; }).join('') + '</select>';
}
function bgList() {
  var all = bgAll(), f = BG.f, same = function (x) { return [x, x]; };
  // 預設只看門市有的＋還可以訂的（2026-12-27 使用者）；下拉選單也只列目前看得到的，免得選了是空的
  var base = all.filter(function (r) { return (!f.mine || !r.none) && (!f.avail || r.left > 0); });
  var opt = function (k) { var o = bgUniq(base, k); if (f[k] && o.indexOf(f[k]) < 0) o.push(f[k]); return o; };
  var rows = base.filter(function (r) {
    var g = f.price ? BG_RANGE[+f.price - 1] : null;
    return (!f.ip || r.ip === f.ip) && (!f.kind || r.kind === f.kind) && (!g || (r.price >= g[0] && r.price <= g[1]));
  });
  var on = !!(f.ip || f.kind || f.price), cats = bgUniq(rows, 'kind');
  if (!BG.open) { BG.open = {}; if (cats.length) BG.open[cats[0]] = true; }
  return '<div class="card bg-note">' + (BG.canBook ? '' : '<p><b class="bg-price">預訂已截止</b></p>') +
    '<p>按下預訂後，店員會到架上幫你把福袋保留起來。看到 <span class="bg-tag ok">已保留</span> 就是留好了，' + bgDay() + ' 請到' + pmEsc(BG.camp.storeName) + '結帳。</p>' +
    '<p>福袋數量有限，保留完成前可能已先被其他客人訂走或買走，會在群組通知你。</p></div>' +
    bgPromo() + bgDraws(all) +
    '<div class="bg-f">' + bgSel('ip', '聯名', opt('ip').map(function (x) { return [x, BG_IP[x] || x]; })) + bgSel('price', '金額', [[1, '$499 以下'], [2, '$500～999'], [3, '$1,000～1,999'], [4, '$2,000 以上']]) + bgSel('kind', '種類', opt('kind').map(same)) + '</div>' +
    '<label class="bg-only"><input type="checkbox"' + (f.mine ? ' checked' : '') + ' onchange="BG.f.mine=this.checked;bgRender()"> 只看' + pmEsc(BG.camp.storeName) + '有的</label>' +
    '<label class="bg-only"><input type="checkbox"' + (f.avail ? ' checked' : '') + ' onchange="BG.f.avail=this.checked;bgRender()"> 只看還可以訂的</label>' +
    '<div class="foot" style="margin:0 0 12px;">照片僅供參考，抽獎與優惠活動以 7-ELEVEN 官方資訊為準</div>' +
    (cats.length ? '' : '<div class="card sub">沒有符合的福袋' + (f.mine || f.avail ? '，取消上面的勾選可以看更多' : '') + '</div>') +
    cats.map(function (c) {
      var l = rows.filter(function (r) { return r.kind === c; }).sort(function (a, b) { return (a.none ? 1 : 0) - (b.none ? 1 : 0); });
      var left = l.reduce(function (t, i) { return t + i.left; }, 0), none = l.every(function (r) { return r.none; });
      return '<details class="bg-cat"' + (on ? '' : ' data-c="' + pmEsc(c) + '"') + (on || BG.open[c] ? ' open' : '') + '><summary>' + pmEsc(c) + '<span>' + (none ? '門市未進貨' : left ? '還有 ' + left + ' 個' : '已訂完') + '</span></summary>' + l.map(bgItem).join('') + '</details>';
    }).join('') + bgRules();
}
// 滿額優惠（2026-12-27 使用者：要一眼看懂「先折 120，折後還滿 1,111 再送衛生紙」）；內容讀活動設定 promos
function bgPromo() {
  var lv = bgLevels(); if (!lv.length) return '';
  return '<div class="card bg-promo"><b>💰 滿額優惠</b>' + lv.map(function (l) { return '<div><strong>滿 ' + bgMoney(l.t) + '</strong><span>' + pmEsc(l.text) + '</span></div>'; }).join('') + bgPromoNote() + '</div>';
}
// 每個價位總共抽幾次（含加贈，不是另外加的）：從目錄整理，改目錄就會跟著變
function bgDraws(all) {
  var m = {}; all.forEach(function (r) { if (r.draws) m[r.price] = r.draws; });
  var ps = Object.keys(m).map(Number).sort(function (a, b) { return a - b; });
  return ps.length ? '<div class="card bg-draws"><b>🎯 每袋都能抽獎</b><div>' + ps.map(function (p) { return '<span>' + bgMoney(p) + '<strong>共 ' + m[p] + ' 次</strong></span>'; }).join('') + '</div></div>' : '';
}
function bgState(i) { return i.none ? '門市未進貨' : i.left > 0 ? '剩 ' + i.left + ' 個' : i.out ? '售完' : '已訂完' + (i.waiting ? '，候補 ' + i.waiting + ' 人' : ''); }
function bgBtn(i) {
  if (i.none || i.out || !BG.canBook) return '';
  return i.left > 0 ? '<button type="button" class="btn red" onclick="bgBook(\'' + pmEsc(i.sku) + '\')">預訂</button>' : '<button type="button" class="btn wait" onclick="bgWait(\'' + pmEsc(i.sku) + '\')">排候補</button>';
}
function bgItem(i) {
  var pic = i.img ? '<button type="button" class="bg-pic" aria-label="看 ' + pmEsc(i.name) + ' 圖片" onclick="bgPhoto(\'' + pmEsc(i.sku) + '\')"><img src="luckybag/' + pmEsc(i.sku) + '.jpg?v=1231" alt="" loading="lazy" width="64" height="64"></button>' : '<span class="bg-pic">🧧</span>';
  return '<div class="bg-row' + (i.none ? ' none' : '') + '">' + pic + '<div><b>' + pmEsc(i.name) + '</b><small><span class="bg-price">' + bgMoney(i.price) + '</span>・' + bgState(i) + (i.draws ? '・抽獎共 ' + i.draws + ' 次' : '') + '</small></div>' + bgBtn(i) + '</div>';
}
// 大圖：聯名合照，框出這個福袋的商品
function bgPhoto(sku) {
  var i = bgAll().filter(function (r) { return r.sku === sku; })[0]; if (!i || !i.img) return;
  bgAsk('<div class="bg-big"><img src="luckybag/' + pmEsc(i.img) + '.jpg" alt="' + pmEsc(i.ip) + '系列合照">' + i.box.map(function (b) { return '<i style="left:' + b[0] + '%;top:' + b[1] + '%;width:' + b[2] + '%;height:' + b[3] + '%"></i>'; }).join('') + '</div><div class="foot">照片僅供參考</div>' +
    '<div class="title" style="margin-top:8px;">' + pmEsc(i.name) + '</div><div class="sub"><span class="bg-price">' + bgMoney(i.price) + '</span>・' + pmEsc(i.sku) + '・' + bgState(i) + '</div>' + (i.draws ? '<div class="sub">抽獎共 ' + i.draws + ' 次' + (i.snack === 1 ? '・附零食飲料組' : i.snack === 0 ? '・此款沒有零食飲料組' : '') + '</div>' : '') + bgBtn(i) +
    '<button type="button" class="btn plain" onclick="bgClose()">關閉</button>');
}
function bgRules() {
  return '<details class="rules"><summary>📜 預訂說明</summary><ol>' +
    '<li>照片僅供參考，品項實際以到貨為準；沒到貨的預訂會取消並在群組通知</li>' +
    '<li>可以隨時取消，取消後名額依順序給候補的人</li>' +
    '<li>候補遞補一律在群組 @ 通知，@ 不到或沒有回應，名額會給下一位；請用已加入群組的 LINE 帳號預訂</li>' +
    '<li>' + bgDay() + ' 當天沒有結帳的預訂，當晚會釋出</li>' +
    '<li>優惠活動以 7-ELEVEN 官方資訊為準</li>' +
    '<li>只收 LINE 名稱與帳號 ID，僅用於這次預訂與通知，開賣日後 30 天刪除</li></ol></details>';
}
function bgFind(sku) { return BG.items.filter(function (i) { return i.sku === sku; })[0]; }
function bgBook(sku) {
  var i = bgFind(sku); if (!i) return;
  bgAsk('<div class="title">預訂這個福袋？</div><div class="num">' + pmEsc(i.name) + '<br><b>' + bgMoney(i.price) + '</b></div><div class="sub">店員保留好會顯示「已保留」，保留完成前可能已先被其他客人訂走或買走</div>' +
    '<button type="button" class="btn red" onclick="bgGo(\'book\',\'' + pmEsc(sku) + '\')">確定預訂</button><button type="button" class="btn plain" onclick="bgClose()">再看看</button>');
}
function bgWait(sku, taken) {
  var i = bgFind(sku); if (!i) return;
  bgAsk('<div class="title">' + (taken ? '剛剛被訂走了，要排候補嗎？' : '排候補？') + '</div><div class="num">' + pmEsc(i.name) + '</div><div class="sub">輪到你會在群組 @ 你，@ 不到就給下一位</div>' +
    '<button type="button" class="btn red" onclick="bgGo(\'wait\',\'' + pmEsc(sku) + '\')">排候補</button><button type="button" class="btn plain" onclick="bgClose()">不用了</button>');
}
function bgGo(action, sku) {
  bgDo(action, { sku: sku, entry: pmParam('src') === 'qr' ? 'qr' : 'group' }, function (r) {
    bgRender();
    if (r.result === 'soldout') return bgWait(sku, true);
    var w = BG.mine.filter(function (o) { return o.sku === sku && o.status === 'waitlist'; }).pop();
    var hint = r.result === 'reserved' ? bgHint() : '';
    bgAsk('<div class="big">' + (r.result === 'reserved' ? '🧧' : '🙋') + '</div><div class="title">' + (r.result === 'reserved' ? '收到預訂，保留處理中' : '已排候補，目前第 ' + (w ? w.pos : 1) + ' 位') + '</div>' + hint +
      '<button type="button" class="btn red" onclick="bgClose();bgTab(\'mine\')">看我的預訂</button><button type="button" class="btn plain" onclick="bgClose()">繼續選</button>');
  });
}

// ===== 滿額優惠 =====
function bgTotal() { return BG.mine.filter(function (o) { return o.status === 'reserved' || o.status === 'paid'; }).reduce(function (t, o) { return t + o.price; }, 0); }
function bgLevels() {
  var m = {}; (BG.camp.promos || []).filter(function (p) { return !p.perItem; }).forEach(function (p) { (m[p.threshold] = m[p.threshold] || []).push(p.title); });
  return Object.keys(m).map(Number).sort(function (a, b) { return a - b; }).map(function (t) { return { t: t, text: m[t].join('、') }; });
}
function bgHint() {
  var sum = bgTotal(), nx = bgLevels().filter(function (l) { return sum < l.t; })[0];
  return nx ? '<div class="sub">再訂 ' + bgMoney(nx.t - sum) + '，結帳滿 ' + bgMoney(nx.t) + '：' + pmEsc(nx.text) + '</div>' + bgPromoNote() : '';
}
function bgPromoNote() { return '<div class="foot">優惠活動以 7-ELEVEN 官方資訊為準' + (BG.camp.promoNote ? '<br>' + pmEsc(BG.camp.promoNote) : '') + '</div>'; }

// ===== 我的預訂 =====
var BG_END = { cancelled: '已取消', released: '已釋出', forfeited: '已放棄', unavailable: '缺貨取消' };
function bgMine() {
  var act = BG.mine.filter(function (o) { return o.status === 'reserved' || o.status === 'paid'; });
  var wait = BG.mine.filter(function (o) { return o.status === 'waitlist'; });
  var end = BG.mine.filter(function (o) { return BG_END[o.status]; }).sort(function (a, b) { return (b.status === 'unavailable') - (a.status === 'unavailable'); });
  if (!BG.mine.length) return pmCard('🧧', '還沒有預訂', '', '<button type="button" class="btn red" onclick="bgTab(\'list\')">去選福袋</button>');
  var row = function (o, tag) {
    return '<div class="bg-row"><div><b>' + pmEsc(o.itemName) + '</b><small><span class="bg-price">' + bgMoney(o.price) + '</span> ' + tag + '</small></div>' +
      (o.status === 'reserved' || o.status === 'waitlist' ? '<button type="button" class="btn plain" onclick="bgCancel(\'' + pmEsc(o.id) + '\')">取消</button>' : '') + '</div>';
  };
  var tagOf = function (o) {
    if (o.status === 'paid') return '<span class="bg-tag ok">已結帳</span>';
    return (o.promoted ? '<span class="bg-tag">已遞補</span> ' : '') + (o.tagged ? '<span class="bg-tag ok">✅ 已保留</span>' : '<span class="bg-tag">保留處理中</span>');
  };
  var sum = bgTotal(), due = act.filter(function (o) { return o.status === 'reserved'; }).reduce(function (t, o) { return t + o.price; }, 0), lv = bgLevels(), top = lv.length ? lv[lv.length - 1].t : 0;
  return (act.length ? '<details class="bg-cat" open><summary>已預訂<span>' + act.length + ' 個</span></summary>' + act.map(function (o) { return row(o, tagOf(o)); }).join('') + '</details>' +
      '<div class="card"><div class="num" style="margin:0;">結帳金額 <b>' + bgMoney(due) + '</b></div>' +
      (top ? '<div class="bg-bar"><i style="width:' + Math.min(100, sum / top * 100) + '%"></i></div>' + lv.map(function (l) { return '<div class="sub" style="text-align:left;">' + (sum >= l.t ? '✅' : '▫️') + ' 滿 ' + bgMoney(l.t) + '：' + pmEsc(l.text) + '</div>'; }).join('') + bgPromoNote() : '') + '</div>' : '') +
    (wait.length ? '<details class="bg-cat" open><summary>候補中<span>' + wait.length + ' 個</span></summary>' + wait.map(function (o) { return row(o, '<span class="bg-tag">第 ' + o.pos + ' 位</span>'); }).join('') + '</details>' : '') +
    (end.length ? '<details class="bg-cat"' + (end[0].status === 'unavailable' ? ' open' : '') + '><summary>歷史紀錄<span>' + end.length + ' 筆</span></summary>' + end.map(function (o) { return row(o, '<span class="bg-tag off">' + BG_END[o.status] + '</span>'); }).join('') + '</details>' : '');
}
function bgCancel(id) {
  var o = BG.mine.filter(function (x) { return x.id === id; })[0]; if (!o) return;
  bgAsk('<div class="title">' + (o.status === 'waitlist' ? '取消候補？' : '取消預訂？') + '</div><div class="num">' + pmEsc(o.itemName) + '</div><div class="sub">取消後要再訂，得重新排</div>' +
    '<button type="button" class="btn red" onclick="bgDo(\'cancel\',{orderId:\'' + pmEsc(id) + '\'},bgRender)">確定取消</button><button type="button" class="btn plain" onclick="bgClose()">保留</button>');
}
