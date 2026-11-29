// 聖誕歡樂抽 客人頁（LIFF，2026-11-29）——promo.html 載入
// 網址：https://liff.line.me/<LIFF_ID>?k=<卡片代碼>（摸彩券卡上的 QR）／?p=result（查詢中獎 QR）／不帶參數＝我的摸彩券
// ⚠️ 參數用 k 不用 c：團購機器人看到群組裡 liff.line.me/...?c= 的網址會當成團購文案（functions/groupbuy.js）
// 客人沒有 Firebase 登入：所有資料都走雲端函式 promoScanCard／promoMyStatus，帶 LINE ID Token 由伺服器驗證。
var PM = { liffId: '', campaignId: '', token: '', camp: null };

function pmEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function pmParam(k) {
  var q = new URLSearchParams(location.search);
  if (q.get(k)) return q.get(k);
  try { var st = q.get('liff.state') || ''; return new URLSearchParams(decodeURIComponent(st).replace(/^[^?]*\?/, '')).get(k) || ''; } catch (e) { return ''; }
}
function pmTimeout(p, ms) { return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('網路不穩，請稍後再試')); }, ms || 15000); })]); }
function pmFn(name) { return firebase.app().functions('asia-east1').httpsCallable(name); }
function pmErr(e) {
  var m = String((e && e.message) || e || '');
  if (/unauthenticated|過期/.test(m)) return 'LINE 登入已過期，請關閉頁面重新開啟';
  return m.replace(/^(FirebaseError|Error):\s*/, '') || '發生錯誤，請稍後再試';
}
function pmDate(ms) { var d = new Date(ms + 8 * 3600000); return d.getUTCFullYear() + '/' + (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); }
function pmNo(n) { return String(n).padStart(4, '0'); }
function pmShow(html) { document.getElementById('app').innerHTML = html + pmRules(); window.scrollTo(0, 0); }
// 活動辦法（2026-11-29 使用者：放在客人畫面、簡單就好）——每個畫面最下面，點開才看
function pmRules() {
  var dl = PM.camp && PM.camp.claimDeadline ? pmDate(PM.camp.claimDeadline) : '2027/1/8';
  return '<details class="rules"><summary>📜 活動辦法</summary><ol>' +
    '<li>美德門市單筆消費滿 $200（不含代收、菸、儲值）可抽立即獎 1 次，並且每滿 $200 送 1 張摸彩券卡</li>' +
    '<li>12/24 23:59 前用 LINE 掃碼登錄，逾期無效；每張卡只能登錄一次，遺失不補發</li>' +
    '<li>12/25 開獎，摸彩獎 30 份以上；每個 LINE 帳號限中 1 獎，所有參加者都中獎後才從剩下的摸彩券續抽</li>' +
    '<li>得獎名單公告於美德 LINE 群組及門市，不另行個別通知；請於 ' + dl + ' 前到美德門市報 LINE 名稱領獎，逾期視同放棄</li>' +
    '<li>員工及其家屬不得參加摸彩；獎品以實物為準，不可兌換現金</li>' +
    '<li>只收 LINE 名稱與帳號 ID，僅用於本次抽獎與公告（名稱遮罩），領獎期限後 30 天刪除</li></ol></details>';
}
function pmLoading(msg) { pmShow('<div class="card"><div class="spin"></div><div class="sub">' + pmEsc(msg || '處理中…') + '</div></div>'); }
function pmCard(icon, title, sub, extra, cls) {
  return '<div class="card' + (cls ? ' ' + cls : '') + '"><div class="big">' + icon + '</div><div class="title">' + title + '</div>' +
    (sub ? '<div class="sub">' + sub + '</div>' : '') + (extra || '') + '</div>';
}

// 共用按鈕
function pmGroupBtn() {
  var url = PM.camp && PM.camp.groupInviteUrl;
  return url ? '<a class="btn green" href="' + pmEsc(url) + '">加入美德 LINE 群組</a>' : '';
}
function pmScanBtn() {
  if (!(window.liff && liff.isInClient && liff.isInClient() && liff.isApiAvailable && liff.isApiAvailable('scanCodeV2'))) {
    return '<div class="foot" style="margin-top:12px;">還有卡？用 LINE 掃下一張</div>';
  }
  return '<button type="button" class="btn red" onclick="pmScanNext()">📷 繼續掃下一張</button>';
}
function pmMineBtn() { return '<button type="button" class="btn plain" onclick="pmMine()">看我的摸彩券</button>'; }

window.onload = async function () {
  try {
    var s = await pmTimeout(window.db.collection('promo_settings').doc('current').get(), 10000);
    if (s.exists) { PM.liffId = s.data().liffId || ''; PM.campaignId = s.data().campaignId || ''; }
  } catch (e) { pmShow(pmCard('📶', '網路不穩', '請切換 Wi-Fi／行動數據後再試一次', '<button type="button" class="btn red" onclick="location.reload()">重新載入</button>')); return; }
  if (!PM.liffId) { pmShow(pmCard('🎄', '活動準備中', '請稍後再試')); return; }
  if (/^[A-Za-z0-9_-]{1,40}$/.test(pmParam('cid'))) PM.campaignId = pmParam('cid');   // 測試活動用：?cid=活動代號（正式卡不帶）
  try { await pmTimeout(liff.init({ liffId: PM.liffId }), 15000); }
  catch (e) { pmShow(pmCard('📶', 'LINE 連線失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="location.reload()">重新載入</button>')); return; }
  if (!liff.isLoggedIn()) {
    if (liff.isInClient()) { liff.login(); return; }
    pmNeedLine(); return;
  }
  PM.token = liff.getIDToken() || '';
  var k = pmParam('k');
  if (k) return pmScan(k);
  if (pmParam('p') === 'result') return pmResult();
  return pmMine();
};

// 不是在 LINE 裡打開（多半是用手機相機掃）→ 請客人改用 LINE 開
function pmNeedLine() {
  var ps = new URLSearchParams();
  ['k', 'p'].forEach(function (x) { var v = pmParam(x); if (v) ps.set(x, v); });
  var qs = ps.toString() ? '?' + ps.toString() : '';
  var url = 'https://liff.line.me/' + PM.liffId + qs;
  var ua = navigator.userAgent || '', android = /Android/i.test(ua);
  var href = android ? 'intent://app/' + PM.liffId + qs + '#Intent;scheme=line;package=jp.naver.line.android;S.browser_fallback_url=' + encodeURIComponent(url) + ';end' : url;
  pmShow(pmCard('📱', '請用 LINE 掃碼', '摸彩券要登錄到你的 LINE 帳號',
    '<a class="btn green" href="' + pmEsc(href) + '">用 LINE 開啟</a>' +
    '<div class="foot" style="margin-top:10px;">下次可以直接打開 LINE，按上方搜尋列右邊的掃描圖示掃卡</div>'));
}

// ===== 登錄 =====
async function pmScan(code) {
  pmLoading('登錄中…');
  var r;
  try { r = (await pmTimeout(pmFn('promoScanCard')({ idToken: PM.token, code: code }), 20000)).data; }
  catch (e) { pmShow(pmCard('⚠️', '登錄失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="pmScan(\'' + pmEsc(code).replace(/[^A-Za-z0-9]/g, '') + '\')">再試一次</button>')); return; }
  PM.camp = { groupInviteUrl: r.groupInviteUrl, drawDateText: r.drawDateText };
  if (r.campaignId) PM.campaignId = r.campaignId;   // 「我的摸彩券」看這張卡所屬的活動
  var draw = pmEsc(r.drawDateText || '12/25');
  if (r.result === 'ok') {
    pmShow(pmCard('🎉', '已登錄第 ' + r.myCount + ' 張摸彩券', '券號 <b>' + pmNo(r.ticketNo) + '</b>',
      pmScanBtn() + pmGroupBtn() + pmMineBtn() +
      '<div class="foot" style="margin-top:12px;">' + draw + ' 開獎，得獎名單公告在美德 LINE 群組</div>'));
  } else if (r.result === 'mine') {
    await pmMine('這張卡你已經登錄過了');
  } else if (r.result === 'used') {
    pmShow(pmCard('🙅', '這張卡已經登錄過了', '每張卡只能登錄一次', pmScanBtn() + pmMineBtn()));
  } else if (r.result === 'ended') {
    pmShow(pmCard('⏰', '活動已截止', '登錄已於 12/24 截止，' + draw + ' 開獎', '<button type="button" class="btn plain" onclick="pmResult()">查詢中獎</button>'));
  } else if (r.result === 'notyet') {
    pmShow(pmCard('🎄', '活動還沒開始', '這張卡目前無法使用，請洽美德門市'));
  } else if (r.result === 'blacklisted') {
    pmShow(pmCard('🚫', '此帳號無法參加本活動', ''));
  } else {
    pmShow(pmCard('⚠️', '這張卡目前無法使用', '請洽美德門市', pmScanBtn() + pmMineBtn()));
  }
}

// 連續掃：LINE 內建掃描器，掃到摸彩券卡網址就登錄
async function pmScanNext() {
  var v = '';
  try { v = ((await liff.scanCodeV2()) || {}).value || ''; } catch (e) { return; }   // 客人按了取消
  if (!v) return;
  var k = '';
  try {
    var u = new URL(v);
    k = u.searchParams.get('k') || '';
    if (!k) { var st = u.searchParams.get('liff.state') || ''; k = new URLSearchParams(decodeURIComponent(st).replace(/^[^?]*\?/, '')).get('k') || ''; }
    if (!/(^|\.)line\.me$/.test(u.hostname)) k = '';
  } catch (e) { k = ''; }
  if (!k) { pmShow(pmCard('🤔', '這不是摸彩券卡的 QR', '請掃「聖誕歡樂抽」卡片上的 QR', pmScanBtn() + pmMineBtn())); return; }
  pmScan(k);
}

// ===== 我的摸彩券 =====
async function pmMine(note) {
  pmLoading('讀取中…');
  var r;
  try { r = (await pmTimeout(pmFn('promoMyStatus')({ idToken: PM.token, campaignId: PM.campaignId }), 20000)).data; }
  catch (e) { pmShow(pmCard('⚠️', '讀取失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="pmMine()">再試一次</button>')); return; }
  if (!r.campaign) { pmShow(pmCard('🎄', '目前沒有進行中的活動', '')); return; }
  PM.camp = r.campaign;
  if (r.campaign.status === 'drawn') return pmRenderResult(r);
  var n = r.tickets.filter(function (t) { return t.valid; }).length;
  var chips = r.tickets.map(function (t) { return '<span class="' + (t.valid ? '' : 'off') + '">' + pmNo(t.ticketNo) + '</span>'; }).join('');
  var ended = Date.now() > r.campaign.endAt;
  pmShow((note ? '<div class="card" style="padding:12px;"><b>' + pmEsc(note) + '</b></div>' : '') +
    pmCard('🎟️', '我的摸彩券', r.blacklisted ? '此帳號無法參加本活動' : (pmEsc(r.campaign.drawDateText || '12/25') + ' 開獎' + (ended ? '（登錄已截止）' : '・12/24 前都可以登錄')),
      '<div class="num">共 <b>' + n + '</b> 張</div>' + (chips ? '<div class="tickets">' + chips + '</div>' : '') +
      (ended ? '' : pmScanBtn()) + pmGroupBtn() + '<div class="foot" style="margin-top:12px;">得獎名單公告在美德 LINE 群組</div>'));
}

// ===== 我的摸彩獎（?p=result）=====
async function pmResult() {
  pmLoading('查詢中…');
  var r;
  try { r = (await pmTimeout(pmFn('promoMyStatus')({ idToken: PM.token, campaignId: PM.campaignId }), 20000)).data; }
  catch (e) { pmShow(pmCard('⚠️', '查詢失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="pmResult()">再試一次</button>')); return; }
  if (!r.campaign) { pmShow(pmCard('🎄', '目前沒有進行中的活動', '')); return; }
  PM.camp = r.campaign;
  pmRenderResult(r);
}
function pmRenderResult(r) {
  var c = r.campaign;
  if (c.status !== 'drawn') {
    pmShow(pmCard('🎄', pmEsc(c.drawDateText || '12/25') + ' 開獎', '目前共 ' + (r.totalTickets || 0) + ' 張摸彩券參加', '<div class="num">你有 <b>' + r.tickets.filter(function (t) { return t.valid; }).length + '</b> 張</div>' + pmGroupBtn()));
    return;
  }
  var store = pmEsc(c.storeName || '美德');
  if (r.wins && r.wins.length) {
    var expired = Date.now() > c.claimDeadline;
    var list = r.wins.map(function (w) { return '<div class="title" style="font-size:22px;">' + pmEsc(w.prizeName) + '</div><div class="sub">券號 ' + pmNo(w.ticketNo) + '</div>'; }).join('<div style="height:8px"></div>');
    pmShow(pmCard('🎁', '恭喜你中獎了！', '', list +
      '<div class="num" style="margin-top:14px;">' + (expired ? '領獎已於 ' + pmDate(c.claimDeadline) + ' 截止' : '請於 <b style="font-size:18px;">' + pmDate(c.claimDeadline) + '</b> 前到' + store + '門市，<br>跟店員說你的 LINE 名稱領獎') + '</div>', 'win'));
  } else {
    pmShow(pmCard('🎄', '這次沒有中獎，謝謝參加', '共 ' + (r.totalTickets || 0) + ' 張摸彩券參加・你有 ' + r.tickets.filter(function (t) { return t.valid; }).length + ' 張'));
  }
}
