// ===== 首頁改版（2026-09-15）：功能清單＋左側 ☰ ＋ 常用功能 3＋3 =====
// 所有功能入口只在 HOME_FEATURES 定義一次：☰ 抽屜、首頁常用、搜尋、新版教學都讀這一份。
// 權限一律在「顯示當下」判斷（show()），所以調職／角色預覽後沒權限的功能會自動從常用消失。
//
// 常用功能存在 users/{uid}.homeFavs = { me:[id…], mgmt:[id…] }（沒存過＝用角色預設）。
// 規則：users/{uid} 本人可寫，不必動 firestore.rules。
// ⚠️ 本檔頂層只用 function 與 var：跟 home-page.js 共用全域語彙環境，頂層 const/let 撞名會讓整段 script 失效。

var HN_FAV_MAX = 3;
var HN_DS_INPUTTER = false;   // 是否為本店作帳人員（stores/{店}/config/dailySales.inputters；initHomeNav 時讀）
var HN_TIER_LABEL = { owner: '加盟主', admin: '管理者' };   // 選單上的權限標籤（樣式見 home-page.css .nd-tier）

// 順序＝抽屜顯示順序。門市工具是全員功能，要排在「管理功能」分隔線之前，否則看起來像管理專用
// 2026-11-01 除了「我的」都收成一行（使用者覺得眼花撩亂）；hint 給收起來時也要看得到裡面有什麼的群組（☰ →「設定」的文案很多）
var HN_GROUPS = [
  { key: 'me',     title: '我的',       fav: 'me' },
  { key: 'acct',   title: '作帳人員限定', fav: 'me' },   // 店長在每日營業頁指派的人才看得到（2026-10-11）
  // 門市工具、商品查詢（2026-12-30 使用者）：首頁已固定顯示，選單不再列，只留給搜尋用
  { key: 'store',  title: '門市工具',   fav: '', hidden: true },
  { key: 'goods',  title: '商品查詢',   fav: '', hidden: true },
  { key: 'sched',  title: '排班・出勤', fav: 'mgmt', fold: true },
  { key: 'people', title: '人事・薪資', fav: 'mgmt', fold: true },
  { key: 'ops',    title: '門市經營',   fav: 'mgmt', fold: true },   // 2026-12-07 選單整併：拿掉「文件報表」組，盤點資料移到這裡
  { key: 'tools',  title: '管理工具',   fav: 'mgmt', fold: true },
  { key: 'sys',    title: '系統',       fav: '', fold: true, hint: '設定、教學、登出' },
];

// 店長以上的選單排法（2026-12-30）：管理功能攤平成兩欄放最上面，其餘各收成一行。
// 原本「我的」7 列排最前、管理功能藏在 3 個收合組後面，光收合就有 13 列。一般員工照 HN_GROUPS。
var HN_LEAD_GRID = ['sched', 'people', 'ops'];
var HN_LEAD_FOLDS = [
  { key: 'me',    title: '我的',       from: ['me'], fold: true },
  { key: 'tools', title: '管理者工具', from: ['tools'], fold: true },
  { key: 'sys',   title: '系統',       from: ['sys'], fold: true, hint: '設定、教學、登出' },
];

function hnIsLead() { return ['manager', 'owner', 'admin'].includes(currentUser?.permission); }
function hnIsOwner() { return ['owner', 'admin'].includes(currentUser?.permission); }
function hnIsAdmin() { return currentUser?.permission === 'admin'; }

var HOME_FEATURES = [
  // ── 我的（所有人）──
  { id: 'schedule',  group: 'me', icon: '📅', label: '班表',       sub: '本週、下週與月曆',         go: 'schedule-V2.html' },
  { id: 'leaveReq',  group: 'me', icon: '🗓️', label: '劃休申請',   sub: '排休、特休、補休月曆申請', go: 'leave-request.html', kw: '請假 排休 畫休' },
  { id: 'leaveRec',  group: 'me', icon: '🏖️', label: '特補休紀錄', sub: '餘額查詢、批次與異動明細', go: 'leave.html?mode=self', kw: '特休 補休 餘額' },
  { id: 'mySalary',  group: 'me', icon: '💰', label: '薪水',       sub: '薪資明細與簽收',           go: 'my-salary.html', show: function () { return !!currentUser?.empName; }, kw: '薪資 簽收' },
  { id: 'myAttend',  group: 'me', icon: '🕐', label: '我的出勤',   sub: '打卡紀錄、遲到早退、補登', go: 'my-attendance.html', kw: '打卡 補登 缺卡' },
  // 作帳人員（店長在每日營業頁指派，2026-10-11）：獨立一區「作帳人員限定」；店長以上走「營運」那一項
  { id: 'dailySalesInput', group: 'acct', icon: '🧾', label: '輸入營業額', sub: '早班日結後輸入營業額、來客數', go: 'daily-sales.html', show: function () { return !hnIsLead() && HN_DS_INPUTTER; }, kw: '營業額 來客 日結' },
  { id: 'todo',      group: 'me', icon: '✅', label: '代辦清單',   sub: '待辦事項與公告',           go: 'todo.html', kw: '待辦 公告' },
  // 許願・回報（2027-01-01）：寫的內容只有本人和系統管理員看得到
  { id: 'wish',      group: 'me', icon: '💡', label: '許願・回報', sub: '想要的功能、哪裡不好用', go: 'wish.html', isNew: '2027-01-01', kw: '建議 意見 壞掉 問題 回饋' },
  // 即期品檢查（2026-12-28，先限美德）：門市清單在 shelf-check-core.js shStores()
  { id: 'shelfCheck', group: 'me', icon: '🏷️', label: '即期品檢查', sub: '哪一架最久沒挑、挑完打勾', go: 'shelf-check.html', show: function () { return typeof shStores === 'function' && (hnIsOwner() || shStores().indexOf(currentUser?.store) >= 0); }, kw: '即期 效期 過期 貨架 清潔' },
  // ── 管理（店長以上）──
  { id: 'adminSchedule', group: 'sched',  icon: '📋', label: '排班',       sub: '排班、發布班表、自動排班', go: 'schedule-V2.html?mode=admin', show: hnIsLead, kw: 'AI 自動排班 排班設定 草稿 草稿設定 產生草稿 需求 可上班別 寒暑假' },  // 自動排班設定 2026-12-07 併入排班頁「⚙️ 草稿設定」
  { id: 'attendance',    group: 'sched',  icon: '🗂️', label: '出勤管理',   sub: '打卡紀錄、補登審核、缺卡',   go: 'attendance.html', show: hnIsLead, kw: '打卡 補登 審核 遲到' },
  { id: 'salary',        group: 'people', icon: '💳', label: '算薪水',     sub: '每月薪資計算與發布、勞檢資料', go: 'salary.html', show: hnIsLead, kw: '薪資 匯出 月結 Excel PDF 簽收 勞檢 出勤紀錄 出勤表 簽名' },  // 勞檢資料 2026-12-07 併入（薪水頁按鈕列「🗃️ 勞檢資料」）  // 薪資匯出 2026-10-10 併入（加盟主看得到「📤 月結與匯出」）
  { id: 'employees',     group: 'people', icon: '👥', label: '員工資料',   sub: '帳號、職位、調店、離職',     go: 'employee-mgmt.html', show: hnIsLead, kw: '員工 帳號 密碼 離職' },
  { id: 'leaveMgmt',     group: 'people', icon: '📆', label: '員工特補休', sub: '假別管理、紀錄查詢',         go: 'leave.html?mode=mgmt', show: hnIsLead, kw: '特休 補休' },
  // 2026-12-07 選單整併：每日營業＋經營績效合成「門市經營」（兩頁上方共用分頁 store-ops-tabs.js）；月結與月報整頁拿掉
  { id: 'storeOps',      group: 'ops',    icon: '🏪', label: '門市經營',   sub: '每日營業、每月損益、類別毛利', go: 'daily-sales.html', show: hnIsLead, kw: '損益 經營績效 營業額 盤損 來客 日結 客單價 每日營業 類別 毛利 PMA 區平均 報表 上傳' },
  { id: 'inspection',    group: 'ops',    icon: '📦', label: '盤點資料',   sub: '盤點用的輪班表、出勤記錄表、薪資單', go: 'inspection.html?ref=home.html', show: hnIsLead },
  { id: 'owner',         group: 'ops',    tier: 'owner', icon: '👑', label: '決策儀表板', sub: '三店總覽、人事分析、店長管理力',       go: 'owner-dashboard.html', show: hnIsOwner, kw: '加盟主 人事分析 人事成本 加班 跨店支援' },  // 人事分析 2026-10-10 併入儀表板〔人事〕分頁
  { id: 'cityAdmin',     group: 'tools',  tier: 'admin', icon: '🧾', label: 'CITY手順管理', sub: '確認每週同步的變動後發佈', go: 'city-admin.html', show: hnIsAdmin },
  { id: 'audit',         group: 'tools',  tier: 'admin', icon: '🩺', label: '資料健檢',   sub: '假別／到職日／跨店一致性',   go: 'data-audit.html', show: hnIsAdmin },
  { id: 'rolePreview',   group: 'tools',  tier: 'admin', icon: '🎭', label: '角色預覽',   sub: '以不同角色體驗介面',         run: function () { openRolePreviewModal(); }, show: function () { return (realUser || currentUser)?.permission === 'admin'; } },
  // ── 門市工具（首頁已固定顯示，這裡只為了搜尋得到）──
  { id: 'city',    group: 'store', icon: '☕', label: 'CITY手順',   sub: '飲品製作手順',   go: 'city.html' },
  // 團購（2026-10-10 第 1 階段）：全員可用——員工補本店單、看取貨名單；開團／編輯在頁面內依角色開放
  { id: 'groupbuy',  group: 'store', icon: '🛒', label: '團購',     sub: '開團、補單、取貨名單',     go: 'groupbuy.html', show: function () { return !!currentUser?.empName; }, kw: '團購 補單 開團 +1 取貨 付款 棄單' },
  // 線下活動（2026-12-25，原「聖誕歡樂抽」改成外層入口）：點進 events.html 再選活動。福袋要全店標註、結帳，所以活動門市員工也看得到
  { id: 'promo', group: 'store', icon: '🎪', label: '線下活動', sub: '開運福袋、聖誕歡樂抽', go: 'events.html', show: function () { return hnIsOwner() || (!!currentUser?.empName && currentUser?.store === '美德'); }, kw: '福袋 預訂 候補 聖誕 抽獎 摸彩 摸彩券 活動 開獎' },
  { id: 'wasteBc', group: 'goods', icon: '🗑️', label: '報廢條碼',   sub: '自助區商品・報廢時掃或 KEY', go: 'waste-barcode.html', kw: '報廢 條碼 品號 滷味 熱食 關東煮 熱狗 蒸煮' },
  { id: 'barcode', group: 'goods', icon: '▥',  label: '條碼查詢',   sub: '外部網站',       href: 'https://bk-bc.github.io/Barcode/' },
  { id: 'itemno',  group: 'goods', icon: '🔍', label: '品號查詢',   sub: '外部網站・品號／PMA類別', href: 'https://7-11howhowfun.netlify.app/', kw: '品號 商品號 PMA 7-11' },
  { id: 'wds',     group: 'store', icon: '💬', label: '大智通小智', sub: '外部網站',       href: 'https://www.wds.com.tw/webchat/?action=dispatch2&bb=2&openExternalBrowser=1' },
  { id: 'learn',   group: 'store', icon: '📚', label: '學習平台',   sub: '外部網站・線上課程', href: 'https://e-learning.unipcsc.com.tw/eHRD/eHRDOrg', browser: true, kw: '教育訓練 課程 e-learning' },
  { id: 'logiAI',  group: 'store', icon: '🚚', label: '物流AI客服', sub: '外部網站・要登入', href: 'https://lumineai.pic.net.tw/logistic/sso', browser: true, kw: '物流 客服 交貨單 進貨 配送 LumineOne' },
  // ── 帳號與系統 ──
  // 2026-09-23：帳號、通知、加入主畫面、更新日誌、系統設定原本是 ☰ 的五個項目，
  // 全部收進「設定」一頁（設定頁最上面是所有人都有的「我的」，其餘依權限折疊）。
  { id: 'settings',  group: 'sys', icon: '⚙️', label: '設定',         sub: '帳號密碼、通知、更新紀錄',   go: 'settings.html', kw: '密碼 推播 通知 加入主畫面 更新日誌 系統設定 班別 投保級距' },
  { id: 'tour',      group: 'sys', icon: '🎓', label: 'App 使用教學',  sub: '打卡、劃休、看班表、薪資簽收', run: function () { startHomeTour(true); }, kw: '教學 新人 導覽 怎麼用' },
  { id: 'logout',    group: 'sys', icon: '🚪', label: '登出',         sub: '退出目前帳號',               run: function () { doLogout(); }, danger: true },
];

// ===== 可折疊群組（目前只有門市工具）=====
// 首頁已固定顯示的功能在抽屜裡是重複資訊，預設收起來；展開與否記在 localStorage，換人登入不影響。
var hnForceOpen = '';   // 教學要指收合組裡的某一列時暫時展開（home-tour.js htPoint），關抽屜就還原
function hnFoldKey(key) { return 'navFold_' + key; }
var hnLeadOpen = {};   // 店長以上：展開狀態只留在這次打開，關掉再開一律收合（2026-12-30 使用者）
function hnFoldOpen(key) { if (hnIsLead()) return !!hnLeadOpen[key]; try { return localStorage.getItem(hnFoldKey(key)) === '1'; } catch (e) { return false; } }
function hnToggleGroup(key) {
  if (hnIsLead()) { hnLeadOpen[key] = !(hnLeadOpen[key] || hnForceOpen === key); hnForceOpen = ''; renderNavDrawer(); return; }
  try { localStorage.setItem(hnFoldKey(key), hnFoldOpen(key) ? '0' : '1'); } catch (e) { /* 無痕模式：這次展開，下次回到預設 */ }
  renderNavDrawer();
}

var hnPendingPages = [];   // 待處理事項連到的頁面（home-pending.js 寫入）：收起來的群組靠它亮紅點
function hnGroupHasPending(items) {
  return items.some(function (f) { return f.go && hnPendingPages.indexOf(f.go.split('?')[0]) >= 0; });
}

function hnFeature(id) { return HOME_FEATURES.find(function (f) { return f.id === id; }); }
function hnVisible(f) { return !!f && (!f.show || !!f.show()); }
// 線下活動放在「門市工具」（收合、不能加常用的組），但首頁沒有固定顯示它 → 開放加 ☆：店長以上進管理列，員工進自己的
function hnFavKind(f) { if (f.id === 'promo') return hnIsLead() ? 'mgmt' : 'me'; var g = HN_GROUPS.find(function (x) { return x.key === f.group; }); return g ? g.fav : ''; }

// 到職前（users.preStartUntil）：這些功能反灰不能點，真正的擋在 firestore.rules 與打卡函式
var HN_PRESTART_LOCKED = ['myAttend', 'shelfCheck', 'city', 'groupbuy', 'wasteBc', 'barcode', 'itemno', 'wds', 'promo'];
var hnPreviewPreStart = 0;   // 角色預覽「到職前新人」（home-preview.js）
function hnPreStartAt() { return hnPreviewPreStart || (hnUserDoc && hnUserDoc.preStartUntil) || 0; }
function hnPreStart() { return hnPreStartAt() > Date.now(); }
function hnLocked(id) { return hnPreStart() && HN_PRESTART_LOCKED.indexOf(id) >= 0; }
function hnPreStartToast() {
  var d = new Date(hnPreStartAt());
  showToast((d.getMonth() + 1) + '/' + d.getDate() + ' 到職後才能使用');
}
// 首頁打卡卡片與門市工具不是走 hnGo，統一在這裡攔
document.addEventListener('click', function (e) {
  if (!hnPreStart() || !e.target.closest('#homeClockCard, .tool-item[data-prestart-lock]')) return;
  e.preventDefault(); e.stopPropagation(); hnPreStartToast();
}, true);

// 首頁門市工具「商品查詢」圓鈕（2026-11-08）：底部選單列出 goods 分組的三個工具
function hnOpenGoods() {
  if (hnPreStart()) { hnPreStartToast(); return; }
  var items = HOME_FEATURES.filter(function (f) { return f.group === 'goods' && hnVisible(f); });
  document.getElementById('goodsBody').innerHTML = items.map(function (f) {
    return '<div class="bs-item" role="button" tabindex="0" onclick="hnCloseGoods();hnGo(\'' + f.id + '\')"><div class="bs-item-icon" style="background:#eef2ff;">' + f.icon + '</div>' +
      '<div class="bs-item-text"><div class="bs-item-label">' + f.label + '</div><div class="bs-item-sub">' + f.sub + '</div></div><div class="bs-item-arrow">' + (f.href ? '↗' : '›') + '</div></div>';
  }).join('');
  document.getElementById('goodsOverlay').classList.add('active');
  document.getElementById('goodsSheet').classList.add('active');
}
function hnCloseGoods() {
  document.getElementById('goodsOverlay').classList.remove('active');
  document.getElementById('goodsSheet').classList.remove('active');
}

function hnGo(id) {
  var f = hnFeature(id);
  if (!f) return;
  if (hnLocked(id)) { hnPreStartToast(); return; }
  hnTrack(id);
  closeNavDrawer();
  if (f.run) { f.run(); return; }
  if (f.href && f.browser) { hpOpenInBrowser(f.href); return; }
  if (f.href) { window.open(f.href, '_blank', 'noopener'); return; }
  if (f.go) window.location.href = f.go;
}

// ===== 常用功能：預設、讀取、儲存 =====
var hnFavs = null;        // { me:[], mgmt:[] }；null＝尚未設定（用預設）
var hnUserDoc = null;     // users/{uid} 快照資料（常用＋教學紀錄）
var hnUserDocPromise = null;
var hnUserDocRemoteOk = false;   // 這次載入有沒有成功讀到雲端的 users/{uid}
var hnDsInputterPromise = null;

function hnDefaultFavs() {
  return {
    me: ['schedule', 'leaveReq', 'mySalary'],
    mgmt: hnIsOwner() ? ['owner', 'storeOps', 'salary'] : ['adminSchedule', 'salary', 'attendance'],
  };
}
// 已經併掉的入口 → 換成併進去的那一個（2026-12-07 選單整併）；monthReport 整頁拿掉，沒有對應
var HN_FAV_ALIAS = { performance: 'storeOps', dailySales: 'storeOps', autoSchedule: 'adminSchedule', laborRecord: 'salary' };
function hnMapFavIds(ids) {
  var out = [];
  ids.forEach(function (id) { id = HN_FAV_ALIAS[id] || id; if (hnFeature(id) && out.indexOf(id) < 0) out.push(id); });
  return out;
}
// 兩區各自回退預設：員工只改過「常用功能」時，mgmt 仍是 null，之後升店長／加盟主會拿到對應角色的預設
function hnCurrentFavs() {
  var d = hnDefaultFavs();
  var me = (hnFavs && Array.isArray(hnFavs.me)) ? hnFavs.me : d.me;
  var mgmt = (hnFavs && Array.isArray(hnFavs.mgmt)) ? hnFavs.mgmt : d.mgmt;
  // 已經拿掉的入口（例：2026-10-10 人事分析併入儀表板）存在別人的常用裡 → 換成新入口或略過，不讓整排捷徑出錯
  return { me: hnMapFavIds(me), mgmt: hnMapFavIds(mgmt) };
}
function hnLocalKey() { return 'homeUserDoc:' + (currentUser?.uid || ''); }

// 先用本機快取畫、再讀遠端；同一次載入只讀一次 users/{uid}
var hnLoadedFor = '';   // 快取是誰的：登出不會重新整理頁面，同一支手機換人登入要重讀（2026-12-07）
function hnResetIfOtherUser() {
  var k = (currentUser?.uid || '') + '|' + (currentUser?.store || '') + '|' + (currentUser?.empName || '') + '|' + (currentUser?.permission || '');
  if (k === hnLoadedFor) return;
  hnLoadedFor = k;
  hnUserDocPromise = null; hnUserDoc = null; hnFavs = null; hnUserDocRemoteOk = false;
  hnDsInputterPromise = null; HN_DS_INPUTTER = false;
}
function hnLoadUserDoc() {
  hnResetIfOtherUser();
  if (hnUserDocPromise) return hnUserDocPromise;
  try {
    var c = JSON.parse(localStorage.getItem(hnLocalKey()) || 'null');
    if (c) { hnUserDoc = c; hnFavs = c.homeFavs || null; }
  } catch (e) {}
  hnUserDocPromise = (async function () {
    if (!currentUser?.uid) return hnUserDoc;
    try {
      var snap = await Promise.race([
        window.db.collection('users').doc(currentUser.uid).get(),
        new Promise(function (res) { setTimeout(function () { res(null); }, 6000); }), // ⚠️ get 卡住不會 reject
      ]);
      if (snap && !snap.exists) hnUserDocRemoteOk = true;   // 雲端確定沒有＝真的沒設定過
      if (snap && snap.exists) {
        var d = snap.data() || {};
        hnUserDoc = { homeFavs: d.homeFavs || null, homeTour: d.homeTour || null, pushInvite: d.pushInvite || null, a2hsInvite: d.a2hsInvite || null,
          preStartUntil: d.preStartUntil && d.preStartUntil.toMillis ? d.preStartUntil.toMillis() : 0 };
        hnFavs = hnUserDoc.homeFavs;
        hnUserDocRemoteOk = true;
        try { localStorage.setItem(hnLocalKey(), JSON.stringify(hnUserDoc)); } catch (e) {}
      }
    } catch (e) { console.warn('讀取首頁常用設定失敗:', e); }
    return hnUserDoc;
  })();
  return hnUserDocPromise;
}

function hnSaveUserField(field, value) {
  hnUserDoc = Object.assign({}, hnUserDoc || {}, { [field]: value });
  try { localStorage.setItem(hnLocalKey(), JSON.stringify(hnUserDoc)); } catch (e) {}
  if (!currentUser?.uid) return Promise.resolve();
  return window.db.collection('users').doc(currentUser.uid)
    .set({ [field]: value }, { merge: true })
    .catch(function (e) { console.warn('儲存 ' + field + ' 失敗:', e); showToast('⚠️ 沒有存到雲端，換手機登入會回到舊設定'); });
}

function hnSaveFavs(favs) {
  var mgmtSaved = hnFavs && Array.isArray(hnFavs.mgmt);
  hnFavs = {
    me: favs.me.slice(0, HN_FAV_MAX),
    mgmt: (hnIsLead() || mgmtSaved) ? favs.mgmt.slice(0, HN_FAV_MAX) : null,
  };
  renderQuickBtns();
  return hnSaveUserField('homeFavs', hnFavs);
}

// ===== 首頁常用區塊 =====
function renderQuickBtns() {
  var personal = document.getElementById('grid-personal');
  var mgmt = document.getElementById('grid-mgmt');
  var mgmtSec = document.getElementById('mgmtSection');
  if (!personal) return;
  var favs = hnCurrentFavs();
  var tile = function (id) {
    var f = hnFeature(id);
    return '<button class="fav-btn' + (hnLocked(f.id) ? ' nd-lock' : '') + '" data-fid="' + f.id + '" onclick="hnGo(\'' + f.id + '\')"><span class="fav-ic">' + f.icon + '</span><span class="fav-label">' + f.label + '</span></button>';
  };
  var fill = function (ids) {
    var shown = ids.filter(function (id) { return hnVisible(hnFeature(id)); });
    var html = shown.map(tile).join('');
    for (var i = shown.length; i < HN_FAV_MAX; i++) {
      html += '<button class="fav-btn add" onclick="openNavDrawer()"><span class="fav-ic">＋</span><span class="fav-label">加入常用</span></button>';
    }
    return html;
  };
  personal.innerHTML = fill(favs.me);
  if (!hnIsLead()) { if (mgmtSec) mgmtSec.style.display = 'none'; return; }
  mgmtSec.style.display = '';
  mgmt.innerHTML = fill(favs.mgmt);
}

// 作帳人員旗標：一般員工才需要查（店長以上本來就看得到每日營業）；讀到後重畫首頁常用與抽屜
function hnLoadDsInputter() {
  hnResetIfOtherUser();
  if (hnDsInputterPromise) return hnDsInputterPromise;
  if (!currentUser || hnIsLead() || !currentUser.store || !currentUser.empName || !window.db) return (hnDsInputterPromise = Promise.resolve());
  return (hnDsInputterPromise = window.db.collection('stores').doc(currentUser.store).collection('config').doc('dailySales').get().then(function (d) {
    var on = !!(d.exists && (d.data().inputters || []).indexOf(currentUser.empName) >= 0);
    if (on === HN_DS_INPUTTER) return;
    HN_DS_INPUTTER = on;
    renderQuickBtns(); renderNavDrawer();
  }).catch(function () {}));
}

// ⚠️ 2026-12-07 修「常用功能自己回到預設」：
//   ① 雲端設定還沒讀到時，畫面暫時是預設值；這時按 ☆／編輯會把「預設＋這次改動」存回去，蓋掉原本的自訂。
//   ② 作帳人員的「輸入營業額」要等作帳身分讀到才顯示；在那之前修改常用，會被當成沒權限而刪掉。
//   所以修改常用前一定先等兩者都讀完；雲端讀不到就不讓改（寧可請他稍後再試，也不要蓋掉）。
async function hnFavsReady() {
  await Promise.all([hnLoadUserDoc(), hnLoadDsInputter()]);
  if (!hnUserDocRemoteOk) { showToast('⚠️ 還沒讀到你的常用設定，請確認網路後再試一次'); return false; }
  return true;
}

// 首頁載入時呼叫：先畫（快取或預設），遠端回來若不同再重畫
// ===== 選單點擊統計（2026-12-07 使用者：記到每個人，看哪些功能真的有人用）=====
// featureUsage/{uid}_{YYYY-MM} = { uid, ym, counts:{功能id:次數}, last:{功能id:ISO時間}, updatedAt }（不存姓名門市：報表用 uid 對 users，避免自填冒名）
// 只有加盟主／admin 讀得到（firestore.rules）。點下去頁面常立刻跳走 → 先記在手機，回首頁時一次寫上去（hnFlushTrack）。
// 不記：角色預覽、本機測試（localhost 會汙染正式統計，見 reference_dev_analytics_pollution）。
function hnTrackKey() { return 'hnTrack:' + (currentUser?.uid || ''); }
function hnTrackOff() {
  try { if (sessionStorage.getItem('isPreviewMode') === '1') return true; } catch (e) {}
  // 只在正式網址記錄（區網 IP、本機網域測試都不算）
  return !currentUser?.uid || !/^(store-schedule-3b056\.(web|firebaseapp)\.(app|com)|glade9001\.github\.io)$/.test(location.hostname);
}
function hnTrack(id) {
  if (hnTrackOff()) return;
  try {
    var k = hnTrackKey(), p = JSON.parse(localStorage.getItem(k) || '{}');
    p[id] = { n: ((p[id] && p[id].n) || 0) + 1, at: new Date().toISOString() };
    localStorage.setItem(k, JSON.stringify(p));
  } catch (e) {}
  var f = hnFeature(id);
  if (f && f.run) setTimeout(hnFlushTrack, 1500);   // 不換頁的（教學、角色預覽、登出前）就順手送出
}
// 首頁大卡片（2026-12-25）：不經過 hnGo 的入口也要記，id 用 home_ 開頭，跟選單分開看。
// 只加記錄、不影響原本的點擊；卡片裡的關閉鈕（自己有動作的按鈕）不算。
var HN_HOME_TRACK = [
  ['#homeClockCard', 'home_clock'], ['#attnMissPill,#attnAnomPill', 'home_attendance'], ['.attn-mine', 'home_missClock'], ['#leaveHintBanner', 'home_leaveReq'],
  ['#salaryAckBanner', 'home_mySalary'], ['#dsHomeCard', 'home_board'], ['#pendingList .hq-row', 'home_pending'], ['#pendingMore', 'home_pendingMore'],
  ['#pnlPendingBanner', 'home_pnl'], ['#homeNextWeekBanner', 'home_nextWeek'], ['#myCalToggleBtn', 'home_myCal'], ['#homeWeekShifts', 'home_myShift'], ['#statAnnualLeave,#statCompLeave', 'home_myLeave'], ['[onclick*="notifications.html"]', 'home_notice'], ['[onclick*="todo.html"]', 'home_todo'],
  ['a[href^="city.html"]', 'home_city'], ['a[href^="groupbuy.html"],[onclick*="groupbuy.html"]', 'home_groupbuy'],
];
function hnHomeTrackId(t) {
  if (!t || !t.closest) return '';
  for (var i = 0; i < HN_HOME_TRACK.length; i++) {
    var box = t.closest(HN_HOME_TRACK[i][0]); if (!box) continue;
    var own = t.closest('button,a,[onclick]');
    return own && own !== box && box.contains(own) ? '' : HN_HOME_TRACK[i][1];
  }
  return '';
}
document.addEventListener('click', function (e) { if (e.defaultPrevented) return; var id = hnHomeTrackId(e.target); if (id) hnTrack(id); }, true);
function hnFlushTrack() {
  if (hnTrackOff() || !window.db) return;
  var k = hnTrackKey(), p;
  try { p = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return; }
  var ids = Object.keys(p);
  if (!ids.length) return;
  var n = new Date(), ym = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0');
  var inc = firebase.firestore.FieldValue.increment, counts = {}, last = {};
  ids.forEach(function (id) { counts[id] = inc(p[id].n); last[id] = p[id].at; });
  try { localStorage.removeItem(k); } catch (e) {}   // 先清掉：送出失敗再放回去，避免重複計數
  window.db.collection('featureUsage').doc(currentUser.uid + '_' + ym).set({
    uid: currentUser.uid, ym: ym, counts: counts, last: last, updatedAt: n.toISOString(),
  }, { merge: true }).catch(function (e) {
    console.warn('點擊統計送出失敗，下次再送:', e);
    try {
      var q = JSON.parse(localStorage.getItem(k) || '{}');
      ids.forEach(function (id) { q[id] = { n: ((q[id] && q[id].n) || 0) + p[id].n, at: (q[id] && q[id].at) || p[id].at }; });
      localStorage.setItem(k, JSON.stringify(q));
    } catch (e2) {}
  });
}

// 首頁卡片順序（2027-01-01 使用者看過點擊紀錄後定案）：員工先看自己的班、常用功能；店長以上先看要處理的事、經營看板。
// 打卡、本人缺卡、還沒開通知固定在最上面，不在這裡排。
function hnArrange() {
  var page = document.getElementById('page-home'); if (!page) return;
  (hnIsLead() ? ['pendingCard', 'announceBannerWrap', 'dsHomeCard', 'favPersonalCard', 'myShiftCard', 'homeTools', 'gbDashCard']
    : ['announceBannerWrap', 'myShiftCard', 'favPersonalCard', 'pendingCard', 'homeTools', 'gbDashCard'])
    .forEach(function (id) { var e = document.getElementById(id); if (e) page.appendChild(e); });
}

function initHomeNav() {
  hnResetIfOtherUser();
  hnArrange(); pdLayout();
  setTimeout(hnFlushTrack, 3000);   // 回首頁時把上次記在手機的點擊送出
  renderQuickBtns();
  hnLoadDsInputter();
  hnLoadUserDoc().then(function () {
    document.body.classList.toggle('prestart', hnPreStart());
    renderQuickBtns(); maybeAutoStartHomeTour();
  });
}

// ===== ☰ 抽屜 =====
function openNavDrawer() {
  var dName = displayNameMap[currentUser.empName] || currentUser.displayName || currentUser.empName || '';
  document.getElementById('ndAvatar').textContent = dName ? dName[0] : '👤';
  document.getElementById('ndName').textContent = dName || '--';
  document.getElementById('ndRole').textContent =
    ({ employee: '員工', manager: '店長', owner: '加盟主', admin: '系統管理者' }[currentUser.permission] || '') +
    (currentUser.store ? ' · ' + currentUser.store : '');
  var s = document.getElementById('ndSearch');
  if (s) s.value = '';
  renderNavDrawer();
  document.getElementById('navDrawerOverlay').classList.add('active');
  var d = document.getElementById('navDrawer');
  d.classList.add('active');
  d.setAttribute('aria-hidden', 'false');
  document.getElementById('ndBody').scrollTop = 0;
}
function closeNavDrawer() {
  hnForceOpen = ''; hnLeadOpen = {};
  var o = document.getElementById('navDrawerOverlay');
  var d = document.getElementById('navDrawer');
  if (o) o.classList.remove('active');
  if (d) { d.classList.remove('active'); d.setAttribute('aria-hidden', 'true'); }
}

function hnNewTag(f) { return f.isNew ? '<span data-new="' + f.isNew + '" data-new-id="' + f.id + '"></span>' : ''; }   // 字由 new-tag.js 補上
function hnItemHtml(f, favs, showGroup) {
  var kind = hnFavKind(f);
  var on = kind && favs[kind].indexOf(f.id) >= 0;
  var star = kind
    ? '<button class="nd-star' + (on ? ' on' : '') + '" onclick="event.stopPropagation();hnToggleFav(\'' + f.id + '\')" aria-label="' + (on ? '從首頁移除' : '加到首頁') + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '★' : '☆') + '</button>'
    : '';
  var g = showGroup ? HN_GROUPS.find(function (x) { return x.key === f.group; }) : null;
  // 加盟主／管理者專用項目上底色＋左側色條＋標籤：清單太長時一眼看出哪些不是店長層級的功能
  var tierCls = f.tier ? ' tier-' + f.tier : '';
  var tierTag = f.tier ? '<span class="nd-tier">' + HN_TIER_LABEL[f.tier] + '</span>' : '';
  return '<div class="nd-item' + (f.danger ? ' danger' : '') + tierCls + (hnLocked(f.id) ? ' nd-lock' : '') + '" role="button" tabindex="0"' + (hnLocked(f.id) ? ' aria-disabled="true"' : '') + ' data-fid="' + f.id + '" onclick="hnGo(\'' + f.id + '\')" onkeydown="if(event.key===\'Enter\')hnGo(\'' + f.id + '\')">' +
    '<span class="nd-ic">' + f.icon + '</span>' +
    '<span class="nd-text"><span class="nd-label">' + f.label + hnNewTag(f) + tierTag + '</span><span class="nd-sub">' + (g ? g.title + '・' : '') + f.sub + '</span></span>' +
    (f.href ? '<span class="nd-ext" aria-hidden="true">↗</span>' : '') + star + '</div>';
}

// 線下活動首頁沒有固定按鈕，選單裡一定要留：店長以上放管理功能，員工放「我的」
function hnMenuGroup(f) { return f.id === 'promo' ? (hnIsLead() ? 'ops' : 'me') : f.group; }
// 兩欄方格（管理功能、我的）：只放圖示、名稱、☆；加盟主專用的沿用底色區分
function hnTileHtml(f, favs) {
  var on = favs[hnFavKind(f)].indexOf(f.id) >= 0;
  return '<div class="nd-item nd-tile' + (f.tier ? ' tier-' + f.tier : '') + (hnLocked(f.id) ? ' nd-lock' : '') + '" role="button" tabindex="0"' + (hnLocked(f.id) ? ' aria-disabled="true"' : '') + ' data-fid="' + f.id + '" title="' + f.sub + '" onclick="hnGo(\'' + f.id + '\')" onkeydown="if(event.key===\'Enter\')hnGo(\'' + f.id + '\')">' +
    '<span class="nd-ic">' + f.icon + (hnGroupHasPending([f]) ? '<i class="nd-pdot" aria-label="有待處理"></i>' : '') + '</span>' +
    '<span class="nd-label">' + f.label + hnNewTag(f) + '</span>' +
    '<button class="nd-star' + (on ? ' on' : '') + '" onclick="event.stopPropagation();hnToggleFav(\'' + f.id + '\')" aria-label="' + (on ? '從首頁移除' : '加到首頁') + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '★' : '☆') + '</button></div>';
}
function hnGridHtml(items, favs) { return '<div class="nd-grid">' + items.map(function (f) { return hnTileHtml(f, favs); }).join('') + '</div>'; }

function renderNavDrawer() {
  var body = document.getElementById('ndBody');
  if (!body) return;
  var favs = hnCurrentFavs();
  var q = (document.getElementById('ndSearch')?.value || '').trim().toLowerCase();
  var visible = HOME_FEATURES.filter(hnVisible);
  var countTag = function (kind) {
    var n = favs[kind].filter(function (id) { return hnVisible(hnFeature(id)); }).length;
    return '<em>首頁 ' + n + '／' + HN_FAV_MAX + '</em>';
  };

  if (q) {
    var hits = visible.filter(function (f) { return (f.label + ' ' + f.sub + ' ' + (f.kw || '')).toLowerCase().indexOf(q) >= 0; });
    body.innerHTML = hits.length
      ? hits.map(function (f) { return hnItemHtml(f, favs, true); }).join('')
      : '<div class="nd-empty">找不到「' + q.replace(/[<>&"]/g, '') + '」，換個關鍵字試試</div>';
    return;
  }

  var pendN = Number(document.getElementById('pendingBadgeCount')?.textContent || 0);
  var html = pendN > 0
    ? '<div class="nd-pending" role="button" tabindex="0" onclick="closeNavDrawer();document.getElementById(\'pendingCard\').scrollIntoView({behavior:\'smooth\'})"><span class="dot d-red"></span>待處理事項 ' + pendN + ' 件<span class="nd-go">›</span></div>'
    : '';
  var mgmtHeaderDone = false, mgmtEnded = false;
  var lead = hnIsLead();
  if (lead) {
    html += '<div class="nd-group nd-gridhead">管理功能' + countTag('mgmt') + '</div>' +
      hnGridHtml(visible.filter(function (f) { return HN_LEAD_GRID.indexOf(hnMenuGroup(f)) >= 0; }), favs);
  }
  (lead ? HN_LEAD_FOLDS : HN_GROUPS).forEach(function (g) {
    if (g.hidden) return;
    var items = visible.filter(function (f) { return g.from ? g.from.indexOf(hnMenuGroup(f)) >= 0 : hnMenuGroup(f) === g.key; });
    var rows = function () { return g.key === 'me' ? hnGridHtml(items, favs) : items.map(function (f) { return hnItemHtml(f, favs, false); }).join(''); };
    if (!items.length) return;
    if (g.fav === 'mgmt' && !mgmtHeaderDone) {
      html += '<div class="nd-divider">管理功能' + countTag('mgmt') + '</div>';
      mgmtHeaderDone = true;
    } else if (g.fav !== 'mgmt' && mgmtHeaderDone && !mgmtEnded) {
      html += '<div class="nd-sep"></div>';   // 管理功能區塊結束，後面是全員項目
      mgmtEnded = true;
    }
    if (g.fold && items.length > 1) {   // 只剩一項就不用折了（例：店長的「營運」只有經營績效）
      var open = hnFoldOpen(g.key) || hnForceOpen === g.key;
      html += '<div class="nd-group nd-fold' + (open ? ' open' : '') + '" role="button" tabindex="0" aria-expanded="' + (open ? 'true' : 'false') + '"' +
        ' onclick="hnToggleGroup(\'' + g.key + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();hnToggleGroup(\'' + g.key + '\');}">' +
        '<span>' + g.title + '<em>' + (g.hint || items.length + ' 項') + '</em>' + (!open && hnGroupHasPending(items) ? '<i class="nd-pdot" aria-label="有待處理"></i>' : '') + '</span><span class="nd-chev">▸</span></div>';
      if (open) html += rows();
      return;
    }
    html += '<div class="nd-group">' + g.title + (g.key === 'me' ? countTag('me') : '') + '</div>';   // 首頁 n／3 只標在「我的」，作帳區共用同一組常用
    html += rows();
  });
  body.innerHTML = html;
  if (typeof newTagApply === 'function') newTagApply();
}

async function hnToggleFav(id) {
  if (!(await hnFavsReady())) return;
  var f = hnFeature(id);
  var kind = f && hnFavKind(f);
  if (!kind) return;
  var favs = hnCurrentFavs();
  // 先把已經沒權限的清掉，避免「看不到的項目」佔名額
  favs[kind] = favs[kind].filter(function (x) { return hnVisible(hnFeature(x)); });
  var i = favs[kind].indexOf(id);
  if (i >= 0) {
    favs[kind].splice(i, 1);
    showToast('已從首頁移除「' + f.label + '」');
  } else {
    if (favs[kind].length >= HN_FAV_MAX) {
      showToast((kind === 'me' ? '常用功能' : '常用管理') + '已經有 ' + HN_FAV_MAX + ' 個，請先移除一個');
      return;
    }
    favs[kind].push(id);
    showToast('已加到首頁「' + f.label + '」');
  }
  hnSaveFavs(favs);
  renderNavDrawer();
}

// ===== 編輯常用（調順序、移除、恢復預設）=====
var hnEditDraft = null;

async function openFavEditor() {
  if (!(await hnFavsReady())) return;
  var favs = hnCurrentFavs();
  hnEditDraft = {
    me: favs.me.filter(function (id) { return hnVisible(hnFeature(id)); }),
    mgmt: favs.mgmt.filter(function (id) { return hnVisible(hnFeature(id)); }),
  };
  renderFavEditor();
  document.getElementById('favEditOverlay').classList.add('active');
  document.getElementById('favEditSheet').classList.add('active');
}
function closeFavEditor() {
  document.getElementById('favEditOverlay').classList.remove('active');
  document.getElementById('favEditSheet').classList.remove('active');
  hnEditDraft = null;
}
function renderFavEditor() {
  var box = document.getElementById('favEditBody');
  if (!box || !hnEditDraft) return;
  var sec = function (kind, title) {
    var ids = hnEditDraft[kind];
    var rows = ids.map(function (id, i) {
      var f = hnFeature(id);
      return '<div class="fe-row">' +
        '<button class="fe-rm" onclick="hnEditMove(\'' + kind + '\',' + i + ',0)" aria-label="移除' + f.label + '">−</button>' +
        '<span class="nd-ic">' + f.icon + '</span><span class="fe-label">' + f.label + '</span>' +
        '<button class="fe-arr" ' + (i === 0 ? 'disabled' : '') + ' onclick="hnEditMove(\'' + kind + '\',' + i + ',-1)" aria-label="上移">▲</button>' +
        '<button class="fe-arr" ' + (i === ids.length - 1 ? 'disabled' : '') + ' onclick="hnEditMove(\'' + kind + '\',' + i + ',1)" aria-label="下移">▼</button>' +
        '</div>';
    }).join('');
    return '<div class="fe-sec"><div class="fe-title">' + title + ' ' + ids.length + '／' + HN_FAV_MAX + '</div>' +
      (rows || '<div class="fe-empty">目前是空的</div>') + '</div>';
  };
  box.innerHTML = sec('me', '常用功能') + (hnIsLead() ? sec('mgmt', '常用管理') : '') +
    '<div class="fe-note">要換成別的功能：先按 − 移除，再到左上角 ☰ 裡點 ☆</div>' +
    '<button class="fe-reset" onclick="hnEditReset()">恢復預設</button>';
}
function hnEditMove(kind, i, dir) {
  var ids = hnEditDraft[kind];
  if (dir === 0) { ids.splice(i, 1); }
  else {
    var j = i + dir;
    if (j < 0 || j >= ids.length) return;
    var t = ids[i]; ids[i] = ids[j]; ids[j] = t;
  }
  renderFavEditor();
}
function hnEditReset() {
  var d = hnDefaultFavs();
  hnEditDraft = {
    me: d.me.filter(function (id) { return hnVisible(hnFeature(id)); }),
    mgmt: d.mgmt.filter(function (id) { return hnVisible(hnFeature(id)); }),
  };
  renderFavEditor();
}
function saveFavEditor() {
  if (!hnEditDraft) return;
  // 管理區塊沒顯示（員工）時保留原本的 mgmt，不要被清空
  hnSaveFavs({ me: hnEditDraft.me, mgmt: hnIsLead() ? hnEditDraft.mgmt : hnCurrentFavs().mgmt });
  closeFavEditor();
  showToast('✅ 已更新首頁常用');
}
