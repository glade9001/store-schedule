// ===== 生日驚喜（2026-12-28）=====
// 本人：生日當天第一次進首頁跳滿版「拆禮物」，拆開就記 openedAt（birthdayLog/{日期}_{uid}），之後不再跳。
//       拆完後首頁整天掛生日橫幅；打開 App 噴 2 秒彩帶（無聲、不擋點擊、隔 30 分鐘才再噴，返回首頁不算）。
//       離上班剩 1 分鐘內（或已到班還沒打上班卡）先不跳，打完卡才跳，免得害人遲到。
// 店長／加盟主：首頁膠囊「今天生日」；本人有沒有打開只顯示給 admin。
// birthdayLog 由後端每小時檢查建立（functions/birthday.js）；前端讀不到生日本身，只知道「今天是不是」。
// 首頁與打卡頁共用。⚠️ 本檔頂層只用 function 與 var（見 home-nav.js 開頭說明）。
var bdBusy = false;

function bdToday() {
  var d = new Date(Date.now() + 8 * 3600000);
  return d.toISOString().slice(0, 10);   // 台北日期（後端也用台北日期建文件）
}
function bdLogRef() {
  var u = firebase.auth().currentUser;
  return u ? window.db.collection('birthdayLog').doc(bdToday() + '_' + u.uid) : null;
}

/** 首頁：載入完成與回到前景時呼叫 */
async function bdHome() {
  bdStaffPill();
  await bdMaybeShow(true);
}
/** 打卡頁：打卡成功後呼叫（這時已經打完卡，不必再檢查班別） */
function bdAfterPunch() { setTimeout(function () { bdMaybeShow(false); }, 1500); }

async function bdMaybeShow(onHome) {
  if (bdBusy || document.getElementById('bdScene')) return;
  bdBusy = true;
  try {
    var ref = bdLogRef();
    if (!ref) return;
    var s = await ref.get();
    if (!s.exists) { bdBanner(null); return; }   // 不是今天生日（或已過午夜）
    var log = s.data(), opened = !!log.openedAt;
    try { opened = opened || localStorage.getItem('bdOpened') === ref.id; } catch (e) {}
    if (opened && !onHome) return;   // 打卡頁只負責還沒拆的
    if (onHome) bdBanner(log, opened ? null : ref);
    if (opened && !bdRainDue()) return;
    if (onHome && await Promise.race([bdMustPunchFirst(), new Promise(function (r) { setTimeout(function () { r(false); }, 4000); })])) return;
    if (opened) bdRain(); else bdShow(ref, log);
  } catch (e) { console.warn('[birthday]', e.message); }
  finally { bdBusy = false; }
}

/** 首頁生日橫幅（打卡卡片上方）；log 為空＝收掉。點一下可以再看一次拆禮物（已拆過就不重複記錄） */
function bdBanner(log, unopenedRef) {
  var el = document.getElementById('bdBanner');
  if (!log) { if (el) el.remove(); return; }
  var card = document.getElementById('homeClockCard');
  if (!card) return;   // 打卡頁沒有橫幅
  bdCss();
  if (!el) {
    el = document.createElement('button');
    el.id = 'bdBanner'; el.type = 'button';
    el.innerHTML = '<span aria-hidden="true">🎂</span><span><b></b><small>今天你最大</small></span>';
    card.parentNode.insertBefore(el, card);
  }
  el.querySelector('b').textContent = (log.displayName || log.empName || '') + '，生日快樂！';
  el.onclick = function () { if (!document.getElementById('bdScene')) bdShow(unopenedRef || null, log); };
}

function bdRainDue() {
  try { return Date.now() - (+localStorage.getItem('bdRainAt') || 0) > 30 * 60000; } catch (e) { return false; }
}
function bdConfettiHtml(n, dur, wait) {
  var cols = ['#ffd65c', '#ff5d73', '#6fc3df', '#b388eb', '#8bd17c', '#ffffff'], h = '';
  for (var i = 0; i < n; i++) h += `<i style="left:${Math.random() * 100}%;background:${cols[i % 6]};--d:${dur + Math.random() * dur * 0.5}s;--w:${Math.random() * wait}s;--x:${Math.random() * 80 - 40}px"></i>`;
  return h;
}
/** 首頁噴彩帶約 2 秒：無聲、點擊會穿過去 */
function bdRain() {
  try { localStorage.setItem('bdRainAt', String(Date.now())); } catch (e) {}
  if (document.getElementById('bdRain')) return;
  bdCss();
  var el = document.createElement('div');
  el.id = 'bdRain'; el.setAttribute('aria-hidden', 'true');
  el.innerHTML = bdConfettiHtml(60, 1.2, 0.4);
  document.body.appendChild(el);
  setTimeout(function () { el.remove(); }, 2400);
}

/** 離上班剩 1 分鐘內、或已到班但還沒打上班卡 → true（只有壽星當天會執行，讀取量可忽略） */
async function bdMustPunchFirst() {
  var me = currentUser.empName, home = currentUser.store || '', now = Date.now(), today = bdToday();
  var cfg = (typeof appConfig !== 'undefined' && appConfig) || {};
  var stores = Array.from(new Set([home].concat(cfg.stores || []))).filter(Boolean);
  try { if (JSON.parse(localStorage.getItem('offlinePunches') || '[]').some(function (p) { return p.type === '上班'; })) return false; } catch (e) {}
  var days = [shiftDateAdd(today, -1), today];
  for (var i = 0; i < days.length; i++) {
    var ds = days[i];
    var found = await Promise.all(stores.map(async function (st) {
      var w = await window.db.collection('stores').doc(st).collection('weeks').doc(shiftWeekStr(ds)).get().catch(function () { return null; });
      var starts = [];
      ((w && w.exists && w.data().records) || []).forEach(function (r) {
        if (r.day !== shiftDayName(ds)) return;
        var mine = (st === home && r.name === me) || (r.supportEmp === home + '-' + me && r.approvalStatus === 'approved');
        if (mine) parseShiftSegs(r.shift).forEach(function (g) { starts.push(shiftTimeMs(ds, g.startH)); });
      });
      starts = starts.filter(function (t) { return now >= t - 60000 && now <= t + punchWindowMs().inAfter; });
      if (!starts.length) return false;
      var from = Math.max.apply(null, starts) - punchWindowMs().inBefore;
      for (var k = 0; k < days.length; k++) {
        var a = await window.db.collection('stores').doc(st).collection('attendance').where('date', '==', days[k]).where('empName', '==', me).get();
        if (a.docs.some(function (d) { var p = d.data(); return p.type === '上班' && !p.voided && (p.tsMs || 0) >= from; })) return false;
      }
      return true;
    }));
    if (found.some(Boolean)) return true;
  }
  return false;
}

function bdCss() {
  if (document.getElementById('bdCss')) return;
  var st = document.createElement('style');
  st.id = 'bdCss';
  st.textContent = `
#bdScene{position:fixed;inset:0;z-index:99990;overflow:hidden;background:linear-gradient(#ff5d73,#ff8f6b);color:#fff;font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;-webkit-user-select:none;user-select:none;animation:bdIn .35s}
@keyframes bdIn{from{opacity:0}}
#bdScene svg{position:absolute;left:50%;bottom:0;transform:translateX(-50%);height:100%;aspect-ratio:360/740;overflow:visible}
#bdScene .bd-msg{position:absolute;left:6vw;right:6vw;top:13vh;z-index:4;text-align:center;transition:opacity .6s,transform .7s}
#bdScene .bd-msg b{display:block;font-weight:900;font-size:min(14vw,8vh);line-height:1.15;overflow-wrap:anywhere}
#bdScene .bd-msg span{display:block;margin-top:1.4vh;font-size:max(17px,min(5vw,2.8vh));font-weight:700}
#bdScene .bd-post{top:7vh;opacity:0;transform:translateY(16px)}
#bdScene.on .bd-post{opacity:1;transform:none;transition-delay:.9s}
#bdScene.on .bd-pre{opacity:0}
#bdScene button{position:absolute;z-index:6;left:50%;bottom:calc(5vh + env(safe-area-inset-bottom,0px));transform:translateX(-50%);min-height:56px;padding:0 34px;white-space:nowrap;border:0;border-radius:28px;background:#fff;color:#c4213d;font:900 19px "Noto Sans TC","PingFang TC",sans-serif;box-shadow:0 5px 0 rgba(0,0,0,.18);cursor:pointer}
#bdScene button:focus-visible{outline:3px solid #ffd65c;outline-offset:3px}
#bdBox{transform-box:fill-box;transform-origin:50% 100%;animation:bdWig 2s infinite}
@keyframes bdWig{0%,60%,100%{transform:rotate(0)}68%,84%{transform:rotate(-3deg)}76%,92%{transform:rotate(3deg)}}
#bdScene.on #bdBox{animation:none}
#bdLid{transition:transform .9s cubic-bezier(.2,.8,.3,1),opacity .5s .5s}
#bdScene.on #bdLid{transform:translate(150px,-330px) rotate(70deg);opacity:0}
.bd-bal{transform:translateY(330px);opacity:0;transition:transform 1.7s cubic-bezier(.2,.8,.3,1),opacity .2s}
#bdScene.on .bd-bal{transform:none;opacity:1}
.bd-bal g{animation:bdBob 3s ease-in-out infinite alternate}
@keyframes bdBob{to{transform:translateY(-12px)}}
#bdScene i,#bdRain i{position:absolute;z-index:3;top:-6%;width:10px;height:16px;opacity:0}
#bdScene.on i{animation:bdFall var(--d) var(--w) linear 2 both}
#bdRain{position:fixed;inset:0;z-index:99980;overflow:hidden;pointer-events:none}
#bdRain i{animation:bdFall var(--d) var(--w) linear both}
#bdBanner{display:flex;align-items:center;gap:12px;width:100%;min-height:64px;margin:0 0 12px;padding:12px 16px;border:0;border-radius:16px;background:linear-gradient(100deg,#c4213d,#d9482f);color:#fff;font-family:inherit;text-align:left;cursor:pointer}
#bdBanner>span:first-child{font-size:30px;line-height:1}
#bdBanner b{display:block;font-size:18px;font-weight:900;line-height:1.3;overflow-wrap:anywhere}
#bdBanner small{font-size:13.5px;font-weight:700}
@keyframes bdFall{0%{opacity:1;transform:translate(0,0)}90%{opacity:1}100%{opacity:0;transform:translate(var(--x),112vh) rotate(900deg) rotateX(700deg)}}
@media(prefers-reduced-motion:reduce){#bdRain{display:none}#bdScene,#bdScene *{animation:none!important;transition:none!important}}`;
  document.head.appendChild(st);
}

/** 音效：拆開「啵」一聲＋音樂盒版生日快樂歌（即時合成，不用音檔）。一定要在點擊當下呼叫，手機才准出聲；回傳停止函式 */
function bdSound() {
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return function () {};
    var ac = new AC(), out = ac.createGain();
    out.gain.value = 0.35; out.connect(ac.destination);
    if (ac.state === 'suspended') ac.resume().catch(function () {});
    var tone = function (at, f0, f1, dur, vol, type) {
      var o = ac.createOscillator(), g = ac.createGain();
      o.type = type; o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + Math.min(dur, 0.12));
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g); g.connect(out); o.start(at); o.stop(at + dur + 0.02);
    };
    var t = ac.currentTime + 0.03, beat = 0.42;
    tone(t, 220, 880, 0.16, 0.9, 'sine');
    t += 0.55;
    // [半音（C5＝0）, 拍數]
    [[-5, .75], [-5, .25], [-3, 1], [-5, 1], [0, 1], [-1, 2], [-5, .75], [-5, .25], [-3, 1], [-5, 1], [2, 1], [0, 2],
      [-5, .75], [-5, .25], [7, 1], [4, 1], [0, 1], [-1, 1], [-3, 1], [5, .75], [5, .25], [4, 1], [0, 1], [2, 1], [0, 2.5]].forEach(function (n) {
      var f = 523.25 * Math.pow(2, n[0] / 12), d = Math.max(0.5, n[1] * beat * 1.6);
      tone(t, f, f, d, 0.6, 'sine'); tone(t, f * 3, f * 3, d * 0.5, 0.12, 'sine');
      t += n[1] * beat;
    });
    var stop = function () { if (ac.state !== 'closed') ac.close().catch(function () {}); };
    setTimeout(stop, (t - ac.currentTime + 1.5) * 1000);
    return stop;
  } catch (e) { return function () {}; }
}

/** 滿版拆禮物。ref 省略＝只看畫面、不記錄 */
function bdShow(ref, log) {
  bdCss();
  var bal = [[70, 330, '#ffd65c'], [290, 320, '#6fc3df'], [125, 235, '#ffffff'], [238, 225, '#b388eb'], [180, 320, '#8bd17c']].map(function (b, i) {
    var x = b[0], y = b[1], c = b[2];
    return `<g class="bd-bal" style="transition-delay:${0.2 + i * 0.1}s"><g><path d="M${x} ${y + 54}Q${x + (180 - x) * 0.2} ${y + 140} 180 560" stroke="#fff" stroke-width="2" fill="none" opacity=".75"/><path d="M${x} ${y + 46}l-8 13h16z" fill="${c}"/><ellipse cx="${x}" cy="${y}" rx="41" ry="50" fill="${c}"/><ellipse cx="${x - 15}" cy="${y - 20}" rx="8" ry="14" fill="#fff" opacity=".6" transform="rotate(24 ${x - 15} ${y - 20})"/></g></g>`;
  }).join('');
  var cf = bdConfettiHtml(46, 2.4, 1.5);
  var el = document.createElement('div');
  el.id = 'bdScene';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', '生日快樂');
  el.innerHTML = cf + `
<div class="bd-msg bd-pre"><b id="bdName"></b><b>有你的包裹</b></div>
<div class="bd-msg bd-post"><b>生日快樂</b><span>今天你最大</span></div>
<svg viewBox="0 0 360 740" aria-hidden="true"><path d="M-900 630H1260V900H-900z" fill="#e0405c"/><ellipse cx="180" cy="642" rx="150" ry="14" fill="#b92a45"/>${bal}
<g id="bdBox"><path d="M80 490h200v150H80z" fill="#ffd65c"/><path d="M224 490h56v150h-56z" fill="#f0b93a"/><path d="M162 490h36v150h-36z" fill="#fff"/>
<g id="bdLid"><path d="M66 448h228v46H66z" fill="#ffe28a"/><path d="M224 448h70v46h-70z" fill="#f5c64e"/><path d="M162 448h36v46h-36z" fill="#fff"/><path d="M180 448q-78-8-70-48 24-34 70 48zM180 448q78-8 70-48-24-34-70 48z" fill="#fff"/><path d="M180 448q-50-10-48-32 14-14 48 32zM180 448q50-10 48-32-14-14-48 32z" fill="#ffd3da"/><circle cx="180" cy="446" r="12" fill="#ffeef0"/></g></g></svg>
<button type="button">拆開</button>`;
  el.querySelector('#bdName').textContent = (log && (log.displayName || log.empName)) || '';
  var btn = el.querySelector('button'), stopSound = null;
  btn.onclick = function () {
    if (el.classList.contains('on')) { if (stopSound) stopSound(); el.remove(); bdBanner(log, null); return; }
    el.classList.add('on');
    stopSound = bdSound();
    btn.textContent = '謝謝，開始今天';
    if (!ref) return;
    try { localStorage.setItem('bdOpened', ref.id); localStorage.setItem('bdRainAt', String(Date.now())); } catch (e) {}
    ref.update({ openedAt: firebase.firestore.FieldValue.serverTimestamp() }).catch(function (e) { console.warn('[birthday] 記錄開啟失敗', e.message); });
  };
  document.body.appendChild(el);
  btn.focus({ preventScroll: true });
}

/** 角色預覽：看壽星當天的畫面，關掉後首頁也會有橫幅（重新整理就消失；不寫任何資料） */
function previewBirthday() {
  closeModal('rolePreviewModal');
  bdShow(null, { displayName: currentUser.displayName || currentUser.empName || '' });
}

/** 店長看本店、加盟主／admin 看全部：今天生日的人；有沒有打開只有 admin 看得到（不列自己，免得破梗） */
async function bdStaffPill() {
  var pill = document.getElementById('birthdayPill');
  if (!pill || !currentUser || ['manager', 'owner', 'admin'].indexOf(currentUser.permission) < 0) return;
  try {
    var q = window.db.collection('birthdayLog').where('date', '==', bdToday());
    if (currentUser.permission === 'manager') q = q.where('store', '==', currentUser.store || '');
    var snap = await q.get(), me = (firebase.auth().currentUser || {}).uid, by = {};
    snap.forEach(function (d) {
      var x = d.data();
      if (x.uid === me) return;
      var k = x.store + '|' + x.empName;   // 同一人可能有兩份登入資料 → 合併，任一份打開就算
      by[k] = { t: (x.displayName || x.empName) + '（' + x.store + '）', o: !!x.openedAt || !!(by[k] && by[k].o) };
    });
    var list = Object.values(by), showOpen = currentUser.permission === 'admin';   // 有沒有打開只給系統管理員看（2026-12-28 使用者決定）
    pill.style.display = list.length ? 'flex' : 'none';
    document.getElementById('birthdayPillText').textContent = '今天生日：' + list.map(function (x) { return x.t + (showOpen ? (x.o ? '已拆禮物' : '還沒打開') : ''); }).join('、');
  } catch (e) { console.warn('[birthday] 今日壽星', e.message); }
}
