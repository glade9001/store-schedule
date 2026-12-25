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
// 獎項清單（2026-12-06）：名稱「N 號｜獎品」各 1 份時，同一種獎品合併成一行「4～10 號 獎品」
// 回傳 [{ nos: '4～10 號', item: '獎品' }]；不是這種格式回 null（照原本一項一行）
function pmPrizeGroups(pz) {
  var rows = [], ok = pz.length > 1 && pz.every(function (p) { return +p.count === 1 && /^\d+ 號｜.+/.test(p.name); });
  if (!ok) return null;
  pz.forEach(function (p) {
    var m = /^(\d+) 號｜(.+)$/.exec(p.name), n = +m[1], g = rows.filter(function (r) { return r.item === m[2]; })[0];
    if (!g) rows.push(g = { item: m[2], ns: [] });
    g.ns.push(n);
  });
  return rows.map(function (g) {
    var parts = [], a = g.ns[0], b = a;
    g.ns.slice(1).concat([null]).forEach(function (n) { if (n === b + 1) { b = n; return; } parts.push(a === b ? a : a + '～' + b); a = b = n; });
    return { nos: parts.join('、') + ' 號', item: g.item };
  });
}
function pmPrizeText(pz) {
  var g = pmPrizeGroups(pz);
  if (g) return g.map(function (r) { return r.nos + ' ' + pmEsc(r.item); }).join('、');
  return pz.map(function (p) { return pmEsc(p.name) + ' ' + (+p.count || 0) + ' 份'; }).join('、');
}
function pmShow(html) { document.getElementById('app').innerHTML = html + (pmParam('p') === 'bag' ? '' : pmRules()); window.scrollTo(0, 0); }
// 活動資料晚到時（活動首頁先畫面後讀狀態）重畫活動辦法，讓獎項清單補上
function pmRefreshRules() { var d = document.querySelector('#app details.rules'); if (d) { var open = d.open; d.outerHTML = pmRules(); if (open) document.querySelector('#app details.rules').open = true; } }
// 活動辦法（2026-11-29 使用者：放在客人畫面、簡單就好）——每個畫面最下面，點開才看
function pmRules() {
  var dl = PM.camp && PM.camp.claimDeadline ? pmDate(PM.camp.claimDeadline) : '2027/1/8';
  var pz = PM.camp && PM.camp.prizes && PM.camp.prizes.length ? PM.camp.prizes : null;
  var pzText = pz ? '摸彩獎共 ' + pz.reduce(function (t, p) { return t + (+p.count || 0); }, 0) + ' 份：' + pmPrizeText(pz) : '摸彩獎 30 份以上';
  return '<details class="rules"><summary>📜 活動辦法</summary><ol>' +
    '<li>美德門市單筆消費滿 $200（不含代收、菸、儲值）可在櫃台現場抽立即獎 1 次，並且每滿 $200 送 1 張摸彩券卡</li>' +
    '<li>立即獎當場領取，送完為止，送完後仍可參加摸彩</li>' +
    '<li>12/24 23:59 前用 LINE 掃碼登錄，逾期無效；每張卡只能登錄一次，遺失不補發</li>' +
    '<li>12/25 中午開獎，' + pzText + '；每個 LINE 帳號限中 1 獎，所有參加者都中獎後才從剩下的摸彩券續抽</li>' +
    '<li>券號只是登錄的順序，不影響中獎機率；開獎用 12/25 中午 12:00 那一期台灣彩券 BINGO BINGO 號碼決定（台彩官網查得到），每張摸彩券中獎機會都一樣</li>' +
    '<li>得獎名單公告於美德 LINE 群組及門市，不另行個別通知；請於 ' + dl + ' 前到美德門市報 LINE 名稱領獎，逾期視同放棄</li>' +
    '<li>獎品以實物為準，不可兌換現金；主辦單位保留修改及取消活動的權利</li>' +
    '<li>只收 LINE 名稱與帳號 ID，僅用於本次抽獎與公告（名稱遮罩）；自願留下的手機號碼只用於通知中獎，只有門市店長以上看得到中獎者的號碼。以上資料於領獎期限後 30 天刪除</li></ol></details>';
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
  if (pmParam('p') === 'bag') bgHero();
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
  if (pmParam('p') === 'bag') return bgStart();   // 開運福袋（luckybag-liff.js）
  var k = pmParam('k');
  if (k) return pmScan(k);
  if (pmParam('p') === 'result') return pmResult();
  // 立即獎 2026-12-05 改櫃台現場抽（不經系統）；舊的櫃台 QR 若還有人掃，只顯示說明
  if (pmParam('p') === 'draw') return pmShow(pmCard('🎁', '立即抽在櫃台現場抽', '單筆結帳滿 $200，請洽店員', pmMineBtn()));
  if (pmParam('p') === 'mine') return pmMine();
  return pmHome();   // 不帶參數（群組貼的網址）→ 活動首頁（promo-home.js）
};

// 不是在 LINE 裡打開（多半是用手機相機掃）→ 請客人改用 LINE 開
function pmNeedLine() {
  var ps = new URLSearchParams();
  ['k', 'p', 'src', 'cid'].forEach(function (x) { var v = pmParam(x); if (v) ps.set(x, v); });
  var qs = ps.toString() ? '?' + ps.toString() : '';
  var url = 'https://liff.line.me/' + PM.liffId + qs;
  var ua = navigator.userAgent || '', android = /Android/i.test(ua);
  var href = android ? 'intent://app/' + PM.liffId + qs + '#Intent;scheme=line;package=jp.naver.line.android;S.browser_fallback_url=' + encodeURIComponent(url) + ';end' : url;
  if (pmParam('p') === 'bag') { bgShow(pmCard('📱', '請用 LINE 開啟', '預訂會記在你的 LINE 帳號', '<a class="btn green" href="' + pmEsc(href) + '">用 LINE 開啟</a>')); return; }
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
  PM.camp = { groupInviteUrl: r.groupInviteUrl, drawDateText: r.drawDateText, prizes: r.prizes };
  if (r.campaignId) PM.campaignId = r.campaignId;   // 「我的摸彩券」看這張卡所屬的活動
  var draw = pmEsc(r.drawDateText || '12/25');
  if (r.result === 'ok') {
    pmShow(pmCard('🎉', '已登錄第 ' + r.myCount + ' 張摸彩券', '券號 <b>' + pmNo(r.ticketNo) + '</b>',
      pmScanBtn() + pmGroupBtn() + pmMineBtn() +
      '<div class="foot" style="margin-top:12px;">' + draw + ' 開獎，得獎名單公告在美德 LINE 群組</div>') + pmPhoneBox(r.phoneMasked));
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
  if (r.campaign.status === 'drawn' || r.campaign.purged) return pmRenderResult(r);
  var n = r.tickets.filter(function (t) { return t.valid; }).length;
  var chips = r.tickets.map(function (t) { return '<span class="' + (t.valid ? '' : 'off') + '">' + pmNo(t.ticketNo) + '</span>'; }).join('');
  var ended = Date.now() > r.campaign.endAt;
  pmShow((note ? '<div class="card" style="padding:12px;"><b>' + pmEsc(note) + '</b></div>' : '') +
    pmCard('🎟️', '我的摸彩券', r.blacklisted ? '此帳號無法參加本活動' : (pmEsc(r.campaign.drawDateText || '12/25') + ' 開獎' + (ended ? '（登錄已截止）' : '・12/24 前都可以登錄')),
      '<div class="num">共 <b>' + n + '</b> 張</div>' + (chips ? '<div class="tickets">' + chips + '</div>' : '') +
      (ended ? '' : pmScanBtn()) + pmGroupBtn() + '<div class="foot" style="margin-top:12px;">得獎名單公告在美德 LINE 群組</div>') +
    (n && !r.blacklisted ? pmPhoneBox(r.phoneMasked) : ''));
}

// ===== 中獎電話通知（自願，2026-12-06）=====
// 電話存在後端 promo_phones（前端讀不到），這裡只拿到遮罩後的號碼；只有開獎後的中獎者電話會給店長看，領獎期限後 30 天刪除。
var PM_PHONE_NOTE = '電話只用於通知中獎，不做其他用途；領獎期限後 30 天刪除。';
function pmPhoneBox(masked) {
  if (masked) return '<div class="card phone" id="pmPhone"><div class="title" style="font-size:17px;">📞 中獎會打電話通知你</div>' +
    '<div class="num" style="margin:6px 0 2px;">' + pmEsc(masked) + '</div>' +
    '<div class="row2"><button type="button" class="btn plain" onclick="pmPhoneEdit()">修改電話</button><button type="button" class="btn plain" onclick="pmPhoneSave(true)">取消通知</button></div>' +
    '<div class="foot">' + PM_PHONE_NOTE + '</div></div>';
  return '<div class="card phone" id="pmPhone"><label class="chk"><input type="checkbox" id="pmPhoneChk" onchange="pmPhoneToggle(this.checked)"> 中獎時希望電話通知</label>' +
    '<div id="pmPhoneForm" style="display:none;">' + pmPhoneForm() + '</div></div>';
}
function pmPhoneForm() {
  return '<input type="tel" inputmode="numeric" maxlength="12" id="pmPhoneIn" class="tel" placeholder="手機號碼，例如 0912345678" autocomplete="tel">' +
    '<button type="button" class="btn red" id="pmPhoneBtn" onclick="pmPhoneSave(false)">儲存電話</button>' +
    '<div class="foot">' + PM_PHONE_NOTE + '</div>';
}
function pmPhoneToggle(on) { var f = document.getElementById('pmPhoneForm'); if (f) f.style.display = on ? '' : 'none'; if (on) { var i = document.getElementById('pmPhoneIn'); if (i) i.focus(); } }
function pmPhoneEdit() { var b = document.getElementById('pmPhone'); if (b) b.innerHTML = '<div class="title" style="font-size:17px;">📞 修改電話</div>' + pmPhoneForm(); }
async function pmPhoneSave(remove) {
  var phone = '';
  if (!remove) {
    phone = String((document.getElementById('pmPhoneIn') || {}).value || '').replace(/[\s-]/g, '');
    if (!/^09\d{8}$/.test(phone)) { pmPhoneErr('請輸入 09 開頭的 10 碼手機號碼'); return; }
  }
  var btn = document.getElementById('pmPhoneBtn'); if (btn) { btn.disabled = true; btn.textContent = '儲存中…'; }
  try {
    var r = (await pmTimeout(pmFn('promoSetPhone')({ idToken: PM.token, campaignId: PM.campaignId, phone: phone }), 20000)).data;
    var box = document.getElementById('pmPhone'); if (box) box.outerHTML = pmPhoneBox(r.phoneMasked);
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = '儲存電話'; }
    pmPhoneErr(pmErr(e));
  }
}
function pmPhoneErr(msg) {
  var b = document.getElementById('pmPhone'); if (!b) return;
  var m = b.querySelector('.err'); if (!m) { m = document.createElement('div'); m.className = 'err'; b.appendChild(m); }
  m.textContent = msg;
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
  if (r.campaign && r.campaign.purged) { pmShow(pmCard('🎄', '活動已結束', '參加資料已依活動辦法刪除，謝謝參加')); return; }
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

// ===== 立即獎（?p=draw，櫃台固定 QR）=====
// 抽中後畫面有跳動的時鐘＋倒數：客人給店員看、拿到獎品後自己滑動領獎（2026-11-29 使用者）；逾時沒領，籤自動放回籤池。
var PMD = { timer: 0, skew: 0, d: null };
function pmClock(ms) { var d = new Date(ms + 8 * 3600000); return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()].map(function (n) { return String(n).padStart(2, '0'); }).join(':'); }
function pmNow() { return Date.now() + PMD.skew; }
async function pmDrawPage() {
  pmLoading('讀取中…');
  var r;
  try { r = (await pmTimeout(pmFn('promoInstantStatus')({ idToken: PM.token, campaignId: PM.campaignId }), 20000)).data; }
  catch (e) { pmShow(pmCard('⚠️', '讀取失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="pmDrawPage()">再試一次</button>')); return; }
  if (!r.campaign) { pmShow(pmCard('🎄', '目前沒有進行中的活動', '')); return; }
  PM.camp = r.campaign; PMD.skew = r.serverNow - Date.now();
  if (r.last) { PMD.d = r.last; return pmDrawResult(); }   // 還有沒領的，先領
  var now = pmNow();
  if (r.campaign.status !== 'active' || !r.enabled || now < r.campaign.startAt) { pmShow(pmCard('🎄', '立即抽還沒開始', '請洽店員')); return; }
  if (now > r.campaign.endAt) { pmShow(pmCard('⏰', '活動已結束', '謝謝參加')); return; }
  if (r.soldOut) { pmShow(pmCard('🎁', '立即獎已經送完了', '謝謝！摸彩券卡請帶回家用 LINE 掃，12/25 開獎')); return; }
  if (r.nextAt > now) return pmCooldown(r.nextAt);
  pmShow(pmCard('🎁', '結帳滿 $200 立即抽', '每筆消費限抽 1 次・請在店員面前抽',
    '<button type="button" class="btn red" style="font-size:22px;padding:20px;" onclick="pmDoDraw(this)">🎄 抽！</button>'));
}
function pmCooldown(nextAt) {
  var m = Math.ceil((nextAt - pmNow()) / 60000);
  pmShow(pmCard('⏳', '剛剛抽過了', '同一個 LINE 帳號 ' + m + ' 分鐘後才能再抽'));
}
async function pmDoDraw(btn) {
  btn.disabled = true; btn.textContent = '抽獎中…';
  var r;
  try { r = (await pmTimeout(pmFn('promoInstantDraw')({ idToken: PM.token, campaignId: PM.campaignId }), 20000)).data; }
  catch (e) { pmShow(pmCard('⚠️', '抽獎失敗', pmEsc(pmErr(e)), '<button type="button" class="btn red" onclick="pmDrawPage()">再試一次</button>')); return; }
  if (r.serverNow) PMD.skew = r.serverNow - Date.now();
  if (r.result === 'ok' || r.result === 'pending') { PMD.d = r; return pmDrawResult(true); }
  if (r.result === 'cooldown') return pmCooldown(r.nextAt);
  if (r.result === 'soldout') { pmShow(pmCard('🎁', '立即獎已經送完了', '謝謝！摸彩券卡請帶回家用 LINE 掃，12/25 開獎')); return; }
  if (r.result === 'ended') { pmShow(pmCard('⏰', '活動已結束', '謝謝參加')); return; }
  if (r.result === 'blacklisted') { pmShow(pmCard('🚫', '此帳號無法參加本活動', '')); return; }
  pmShow(pmCard('🎄', '立即抽還沒開始', '請洽店員'));
}
function pmDrawResult(fresh) {
  clearInterval(PMD.timer);
  var d = PMD.d;
  if (d.status === 'claimed') {
    pmShow(pmCard('✅', pmEsc(d.prizeName), '已領取・' + pmClock(d.claimedAt), '<div class="foot" style="margin-top:10px;">摸彩券卡請帶回家用 LINE 掃，12/25 開獎</div>' +
      '<button type="button" class="btn plain" onclick="pmDrawPage()">下一筆消費再抽</button>'));
    return;
  }
  pmShow('<div class="card win" id="pmdCard"><div class="big">🎁</div><div class="sub">恭喜抽中</div>' +
    '<div class="title" style="font-size:28px;margin:6px 0 10px;">' + pmEsc(d.prizeName) + '</div>' +
    '<div style="font-size:40px;font-weight:900;font-variant-numeric:tabular-nums;letter-spacing:2px;" id="pmdClock"></div>' +
    '<div class="sub" id="pmdLeft"></div>' +
    '<div class="foot" style="margin:10px 0 2px;font-size:14px;color:#1f2937;">請把這個畫面給店員看，<br>拿到獎品後，把下面的按鈕滑到最右邊</div>' +
    '<div class="slide" id="pmdSlide"><div class="slide-fill" id="pmdFill"></div><span>滑到右邊領獎 →</span><div class="slide-knob" id="pmdKnob">🎁</div></div></div>');
  pmSlideInit();
  var tick = function () {
    var left = d.expiresAt - pmNow();
    var ck = document.getElementById('pmdClock'); if (!ck) { clearInterval(PMD.timer); return; }
    ck.textContent = pmClock(pmNow());
    if (left <= 0) { clearInterval(PMD.timer); pmShow(pmCard('⌛', '已超過確認時間', '這次抽獎已失效')); return; }
    var m = Math.floor(left / 60000), sec = Math.floor(left / 1000) % 60;
    document.getElementById('pmdLeft').textContent = '請在 ' + m + ':' + String(sec).padStart(2, '0') + ' 內領獎';
  };
  tick(); PMD.timer = setInterval(tick, 500);
}
// 滑動領獎（2026-11-29 使用者：核銷改成滑過去，客人告知店員後自己滑）
function pmSlideInit() {
  var box = document.getElementById('pmdSlide'), knob = document.getElementById('pmdKnob'), fill = document.getElementById('pmdFill');
  var x0 = 0, dx = 0, max = 0, on = false;
  var set = function (v) { knob.style.transform = 'translateX(' + v + 'px)'; fill.style.width = (v + knob.offsetWidth) + 'px'; };
  knob.addEventListener('pointerdown', function (e) { if (box.dataset.done) return; on = true; x0 = e.clientX - dx; max = box.clientWidth - knob.offsetWidth - 8; try { knob.setPointerCapture(e.pointerId); } catch (er) {} knob.style.transition = 'none'; });
  knob.addEventListener('pointermove', function (e) { if (!on) return; dx = Math.max(0, Math.min(max, e.clientX - x0)); set(dx); });
  var end = function () {
    if (!on) return; on = false; knob.style.transition = 'transform .2s';
    if (dx >= max * 0.9) { dx = max; set(dx); box.dataset.done = '1'; box.querySelector('span').textContent = '領獎中…'; pmClaim(); }
    else { dx = 0; set(0); fill.style.transition = 'width .2s'; }
  };
  knob.addEventListener('pointerup', end); knob.addEventListener('pointercancel', end);
}
async function pmClaim() {
  var r;
  try { r = (await pmTimeout(pmFn('promoInstantClaim')({ idToken: PM.token, drawId: PMD.d.drawId }), 20000)).data; }
  catch (e) { var box = document.getElementById('pmdSlide'); if (box) { delete box.dataset.done; box.querySelector('span').textContent = '沒有成功，請再滑一次'; document.getElementById('pmdKnob').style.transform = ''; document.getElementById('pmdFill').style.width = ''; } return; }
  if (r.result === 'expired') { clearInterval(PMD.timer); pmShow(pmCard('⌛', '已超過確認時間', '這次抽獎已失效')); return; }
  if (r.result === 'ok' || r.result === 'claimed') { PMD.d = r; pmDrawResult(); return; }
  pmShow(pmCard('⚠️', '找不到這次抽獎', '請洽店員'));
}
