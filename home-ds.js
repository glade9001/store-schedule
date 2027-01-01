// ===== 首頁「門市經營看板」（2026-10-11 使用者：每日營業做成儀表板樣子、有圖像化；放在常用功能上方）=====
// 店長：本店這個月有輸入每日營業才出現（沒填就整張不出現）；三行＝剩下每天要做到（達標／比去年）、最新一天比去年同星期、工時燈號。
// 加盟主／admin：固定列三店，沒輸入的店整行留白。
// 只顯示店長本來就看得到的數字（業績、達標、工時），不露經營報酬與目標利潤率。
// 口徑同每日營業頁與儀表板：扣大單多出的金額（lbBigDays）、去年同期＝364 天前（同星期幾）、達標＝lbEvaluate.targetPds。
// 讀取量：工時上限要讀損益、人事、薪資、半年每日營業（約 200 筆／店）→ 結果在本機快取 30 分鐘；
// 每日營業頁存檔時會清掉該店快取（daily-sales-page.js），輸入完回首頁馬上看到新數字。
// 比照 shift-utils.js：只有 function 與 var（前綴 hd），掛在首頁不會撞名。
var HD_TTL = 30 * 60 * 1000;
var HD_KEY = 'hdc7:';   // 快取鍵（資料格式改版就換名字，舊快取自然失效）
var hdBusy = false;

function hdUser() { try { return currentUser; } catch (e) { return null; } }
function hdEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function hdMoney(v) { return Math.round(v).toLocaleString('en-US'); }
function hdMd(d) { return (+d.slice(5, 7)) + '/' + (+d.slice(8)); }
function hdYm() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
function hdStores(u) {
  if (!u) return [];
  if (['owner', 'admin'].indexOf(u.permission) >= 0) {
    var all = []; try { all = (appConfig.stores || []).filter(function (s) { return s && s !== '人力支援'; }); } catch (e) {}
    return all.length ? all : ['美德', '聯鑫', '錦花'];
  }
  return u.permission === 'manager' && u.store ? [u.store] : [];
}
function hdCacheGet(store, ym) {
  try { var c = JSON.parse(localStorage.getItem(HD_KEY + store) || 'null'); if (c && c.ym === ym && Date.now() - c.at < HD_TTL) return c.v; } catch (e) {}
  return undefined;
}
function hdCacheSet(store, ym, v) { try { localStorage.setItem(HD_KEY + store, JSON.stringify({ at: Date.now(), ym: ym, v: v })); } catch (e) {} }

// 一家店的摘要；這個月沒有每日營業回 null
/** 前 3 個完整月的日均營業額（扣大單）；資料不完整回 null */
function hdRecentAvg(daily, ym, bigOn) {
  var sum = 0, cnt = 0;
  for (var k = 1; k <= 3; k++) {
    var m = lbAddMonth(ym, -k), n = lbDaysIn(m), win = {};
    Object.keys(daily).forEach(function (d) { if (d.slice(0, 7) === m && daily[d] && daily[d].sales != null) win[d] = daily[d]; });
    var ds = Object.keys(win); if (ds.length < n) return null;
    var big = lbBigDays(win, bigOn).big;
    ds.forEach(function (d) { sum += +win[d].sales - (big[d] ? big[d].excess : 0); }); cnt += n;
  }
  return sum / cnt;
}

async function hdCompute(store, ym) {
  var db = window.db, ref = db.collection('stores').doc(store), FP = firebase.firestore.FieldPath.documentId();
  var n = lbDaysIn(ym), first = ym + '-01', lastDay = ym + '-' + String(n).padStart(2, '0');
  // 先用便宜的查詢確認這個月有沒有輸入，沒有就不讀其他東西
  var cur = await ref.collection('dailySales').where(FP, '>=', first).where(FP, '<=', lastDay).get().catch(function () { return null; });
  var days = {}; if (cur) cur.forEach(function (d) { if (d.data().sales != null) days[d.id] = d.data(); });
  var ds = Object.keys(days).sort(); if (!ds.length) return null;
  // 工時上限（同排班頁）：班表週次＝這個月每一天所在的週
  var winFrom = shiftDateAdd(ds[ds.length - 1], -55); // 本週提醒：近 8 週星期幾人力
  var weeks = {}; for (var dt = winFrom < first ? winFrom : first; dt <= lastDay; dt = shiftDateAdd(dt, 1)) weeks[shiftWeekStr(dt)] = 1;
  weeks = Object.keys(weeks);
  var res = await Promise.all([
    lbLoadStore(db, store),
    ref.collection('dailySales').where(FP, '>=', shiftDateAdd(first, -364 - 7)).where(FP, '<=', shiftDateAdd(lastDay, -364)).get().catch(function () { return null; }),
  ].concat(weeks.map(function (w) { return ref.collection('weeks').doc(w).get().catch(function () { return null; }); })));
  var lb = res[0], ly = {}, ly7 = {};   // ly＝本月對應的去年；ly7 另含近 7 日跨到上個月的部分
  if (res[1]) res[1].forEach(function (d) { ly7[d.id] = d.data(); if (d.id >= shiftDateAdd(first, -364)) ly[d.id] = d.data(); });
  var recs = []; res.slice(2).forEach(function (sn, i) { if (sn && sn.exists) (sn.data().records || []).forEach(function (r) { recs.push(Object.assign({}, r, { week: weeks[i] })); }); });
  var ev = lbEvaluate(lb, recs, ym);
  // 業績：扣大單多出的金額（基準＝上月＋本月）
  var pm = lbAddMonth(ym, -1), win = {};
  Object.keys(lb.daily || {}).forEach(function (d) { if (d.slice(0, 7) === pm) win[d] = lb.daily[d]; });
  Object.keys(days).forEach(function (d) { win[d] = days[d]; });
  var bigOn = !(lb.pds && lb.pds.bigOn === false); // 大單有進損益表的店（聯鑫）不扣
  var big = lbBigDays(win, bigOn).big, lyBig = lbBigDays(ly, bigOn).big;
  var adj = function (x, b) { return +x.sales - (b ? b.excess : 0); };
  var cum = 0; ds.forEach(function (d) { cum += adj(days[d], big[d]); });
  var lastD = ds[ds.length - 1], rem = n - (+lastD.slice(8));
  var tgt = ev && ev.targetPds;
  var lyAll = 0, lyOk = true;
  for (var i = 1; i <= n; i++) { var k = shiftDateAdd(ym + '-' + String(i).padStart(2, '0'), -364), l = ly[k]; if (!l || l.sales == null) { lyOk = false; break; } lyAll += adj(l, lyBig[k]); }
  var s1 = 0, s0 = 0, pk = 0;
  ds.forEach(function (d) { var k2 = shiftDateAdd(d, -364), l2 = ly[k2]; if (l2 && l2.sales != null) { s1 += adj(days[d], big[d]); s0 += adj(l2, lyBig[k2]); pk++; } });
  var lyLast = ly[shiftDateAdd(lastD, -364)];
  var lt = ev && ev.light;
  // 看板用：本月營業額（照實際輸入）、來客、客單、近 7 日（含去年同星期）、月底推估
  var raw = 0, cust = 0, cn = 0, cs = 0;
  ds.forEach(function (d) { raw += +days[d].sales; if (+days[d].customers > 0) { cust += +days[d].customers; cn++; cs += +days[d].sales; } });
  var lcust = 0, lcn = 0, curPair = 0;
  ds.forEach(function (d) { var l3 = ly[shiftDateAdd(d, -364)]; if (l3 && +l3.customers > 0 && +days[d].customers > 0) { lcust += +l3.customers; curPair += +days[d].customers; lcn++; } });
  var chart = [];
  for (var j = 6; j >= 0; j--) {
    var cd = shiftDateAdd(lastD, -j), cx = days[cd] || (lb.daily || {})[cd], cl = ly7[shiftDateAdd(cd, -364)];
    chart.push({ d: cd, v: cx && cx.sales != null ? +cx.sales : null, p: cl && cl.sales != null ? +cl.sales : null,
      c: cx && +cx.customers > 0 ? +cx.customers : null, pc: cl && +cl.customers > 0 ? +cl.customers : null });   // c／pc：來客（2026-10-16 走勢可切換）
  }
  var proj = cum, early = rem > 0 && ds.length < HD_JUDGE_DAYS;
  if (early) { var base = hdRecentAvg(lb.daily || {}, ym, bigOn); proj = base != null ? cum + base * rem : null; }
  else if (rem > 0) {
    if (lyOk && pk >= 5) { var lr = 0; for (var q = +lastD.slice(8) + 1; q <= n; q++) { var kq = shiftDateAdd(ym + '-' + String(q).padStart(2, '0'), -364); lr += adj(ly[kq], lyBig[kq]); } proj = cum + lr * (s1 / s0); }
    else proj = cum / ds.length * n;
  }
  return {
    lastD: lastD, days: ds.length, raw: raw, rem: rem,
    cust: cn ? cust / cn : null, ticket: cust ? cs / cust : null, custYoy: lcn >= 5 ? curPair / lcust - 1 : null,
    yoy: pk >= 5 && s0 > 0 ? s1 / s0 - 1 : null, yoyNow: s1, yoyLast: s0,   // 同樣有填的天數、都扣掉大單多出的金額
    needTgt: rem > 0 && tgt != null ? (tgt * n - cum) / rem : null,
    needLy: rem > 0 && lyOk ? (lyAll - cum) / rem : null,
    proj: proj, early: early, tgtMonth: tgt != null ? tgt * n : null, beMonth: ev && ev.beSchedPds != null ? ev.beSchedPds * n : null,
    light: lt ? { level: lt.level, hours: ev.sched.hours, capP: lt.capP, lastDate: ev.sched.lastDate } : null,
    tip: hdTip(lt, ev, days, lb.daily || {}, ly7, recs, lastD, winFrom),
    chart: chart,
  };
}

// 本週提醒（2026-10-11 使用者選）：一次只挑一件最值得做的事
//   ① 排班超過上限 → 要調班　② 來客連續 5 天以上低於去年同星期 → 留意流失　③ 近 8 週每排 1 小時接客最少的星期 → 排班可優先減
var HD_OFF = ['排休', '指休', '特休', '補休', '清空', ''];
function hdTip(lt, ev, days, daily, ly, recs, lastD, from) {
  if (lt && lt.level === 'red') return '排班已超過上限 ' + hdMoney(ev.sched.hours - lt.capP) + ' 小時，請調整班表';
  var all = Object.assign({}, daily, days), streak = 0;
  for (var d = lastD; ; d = shiftDateAdd(d, -1)) {
    var c = all[d], l = ly[shiftDateAdd(d, -364)];
    if (!c || !l || !(+c.customers > 0) || !(+l.customers > 0) || +c.customers >= +l.customers) break;
    streak++;
  }
  if (streak >= 5) return '來客已連續 ' + streak + ' 天低於去年同星期，留意客人是否流失';
  // 營業日＝晚班、大夜算到隔天（同每日營業頁 DS_DAY_CUT）
  var hrs = {};
  recs.forEach(function (r) {
    if (!r || r.name === '門市備註' || HD_OFF.indexOf(String(r.shift || '').trim()) >= 0) return;
    if (r.location && r.location !== '本店') return;
    var dt = lbRecDate(r.week, r.day), h = parseFloat(r.actualHours || 0), sp = shiftSpan(r.shift);
    if (!dt || !(h > 0) || !sp) return;
    var biz = sp.startH >= 14 ? shiftDateAdd(dt, 1) : dt;
    hrs[biz] = (hrs[biz] || 0) + h;
  });
  var by = {}, n = 0, WD = ['日', '一', '二', '三', '四', '五', '六'];
  for (var e = from; e <= lastD; e = shiftDateAdd(e, 1)) {
    var x = all[e]; if (!x || !(+x.customers > 0) || !(hrs[e] > 0)) continue;
    var w = new Date(e + 'T00:00:00').getDay(), b = by[w] = by[w] || { c: 0, h: 0 };
    b.c += +x.customers; b.h += hrs[e]; n++;
  }
  if (n < 14) return '';
  var ws = Object.keys(by), lo = ws.reduce(function (a, k) { return by[k].c / by[k].h < by[a].c / by[a].h ? k : a; }, ws[0]);
  var avg = ws.reduce(function (t, k) { return t + by[k].c; }, 0) / ws.reduce(function (t, k) { return t + by[k].h; }, 0);
  return '近 8 週週' + WD[lo] + '每排 1 小時只接 ' + (by[lo].c / by[lo].h).toFixed(1) + ' 位客人（平均 ' + avg.toFixed(1) + '），排班可優先減這天';
}

var HD_PICK_KEY = 'hdPick';
var hdOpen = false, hdFold = null;   // 看板每次進首頁一律收合，展開只在當下有效（2026-12-30 使用者）；hdFold＝離開首頁時收回去
// 月初天數太少：1 號週日×30 天會差很多（2026-11-01 回測 13 個月，第 1 天日均法 美德 17%／聯鑫 32%，累計＋近 3 月日均 3.5%／4.8%）
// → 不滿 10 天改用後者推估，而且誤差比兩平到達標的距離還大，只顯示金額、不判斷達標或虧錢。
var HD_JUDGE_DAYS = 10;

async function hdLoad() {
  var card = document.getElementById('dsHomeCard'); if (!card) return;
  var u = hdUser(), stores = hdStores(u);
  if (!stores.length || typeof lbLoadStore !== 'function') { card.style.display = 'none'; return; }
  if (hdBusy) return; hdBusy = true;
  var ym = hdYm(), out = {};
  try {
    await Promise.all(stores.map(async function (s) {
      var c = hdCacheGet(s, ym);
      if (c !== undefined) { out[s] = c; return; }
      try { out[s] = await Promise.race([hdCompute(s, ym), new Promise(function (r) { setTimeout(function () { r(undefined); }, 15000); })]); } // Firestore 沒有逾時
      catch (e) { console.warn('[home-ds]', s, e); out[s] = undefined; }
      if (out[s] !== undefined) hdCacheSet(s, ym, out[s]);
    }));
  } finally { hdBusy = false; }
  hdRender(card, u, stores, ym, out);
}

// ── 看板畫面（2027-01-01 改版，使用者選 A2 淺藍）：收合就看得到重點數字；顏色只留藍，紅黃綠只代表好壞 ──
//   單店＝會不會達標最大、工時／來客、提醒、近 7 日走勢；兩家以上＝一家一列的表格
function hdW1(v) { return (Math.round(v / 1000) / 10).toFixed(1); }
var HD_LT = { green: 'up', yellow: 'warn', red: 'down' };

// 一家店的 4 個數字：{k, name, v, u, sub, tone}；v＝null 顯示「—」
function hdMetrics(x) {
  var m = [];
  // 💰 月底會不會達標（使用者 2026-10-11：要看了能行動）＝月底推估 ÷ 達標；算不出達標才退回本月營業額
  var yo = x.yoy == null ? '' : '・比去年 ' + (x.yoy >= 0 ? '+' : '−') + Math.abs(x.yoy * 100).toFixed(1) + '%';
  // 三段色（使用者 2026-10-11）：綠＝推估 ≥ 達標（賺到目標利潤率）、黃＝兩平～達標（有賺但不到目標）、紅＝推估 < 兩平（照現在排班會虧）
  if (x.early && x.proj != null) m.push({ k: 'money', name: '月底推估', v: hdW1(x.proj), u: '萬', tone: '', sub: '滿 ' + HD_JUDGE_DAYS + ' 天才判斷達標' });
  else if (x.tgtMonth && x.proj != null) {
    var lv = x.proj >= x.tgtMonth ? 'up' : x.beMonth != null && x.proj >= x.beMonth ? 'warn' : 'down';
    m.push({ k: 'money', name: x.rem > 0 ? '月底會不會達標' : '本月達標率', v: (x.proj / x.tgtMonth * 100).toFixed(0), u: '%', tone: lv, valTone: lv,
      sub: lv === 'up' ? '累計 ' + hdW1(x.raw) + ' 萬' + yo : lv === 'warn' ? '有賺，未到目標利潤' : '照現在排班會虧錢' });
  }
  else m.push({ k: 'money', name: '本月營業額', v: hdW1(x.raw), u: '萬', tone: x.yoy == null ? '' : x.yoy >= 0 ? 'up' : 'down', sub: '已填 ' + x.days + ' 天' + yo });
  if (x.rem > 0 && x.needTgt != null) m.push({ k: 'target', name: '每天要做到', v: x.needTgt <= 0 ? '已達標' : hdMoney(x.needTgt), u: x.needTgt <= 0 ? '' : '元', tone: x.needTgt <= 0 ? 'up' : '', sub: '達標・剩 ' + x.rem + ' 天' });
  else m.push({ k: 'target', name: '本月營業額', v: hdW1(x.raw), u: '萬', sub: '整月已結束' + yo });
  m.push(x.light ? { k: 'clock', name: '本月工時', v: hdMoney(x.light.hours), u: 'h', tone: HD_LT[x.light.level] || '', sub: '排到 ' + hdMd(x.light.lastDate) + '・上限 ' + hdMoney(x.light.capP) + 'h' }
    : { k: 'clock', name: '本月工時', v: null, sub: '還沒排班' });
  // 👥 每天來客（使用者 2026-10-11：來客流失是最要處理的訊號，客單放小字）
  m.push({ k: 'people', name: '每天來客', v: x.cust ? hdMoney(x.cust) : null, u: '人', tone: x.custYoy == null ? '' : x.custYoy >= 0 ? 'up' : 'down',
    sub: !x.cust ? '沒有來客資料' : x.custYoy == null ? '去年沒有資料' : (x.custYoy >= 0 ? '▲ ' : '▼ ') + Math.abs(x.custYoy * 100).toFixed(1) + '% 較去年' }); // 客單價放到走勢下方那行（卡片太窄）
  return m;
}
function hdVal(m) { return m.v == null ? '—' : hdEsc(m.v) + (m.u ? '<small>' + hdEsc(m.u) + '</small>' : ''); }
function hdBar(v, max, tone) { return '<div class="hbTrack ' + (tone || '') + '"><i style="width:' + Math.max(0, Math.min(100, v / max * 100)).toFixed(1) + '%"></i></div>'; }
/** 月底達標那一格的判斷句 */
function hdState(x, m) { return m.valTone === 'up' ? (x.rem > 0 ? '照現在走會達標' : '本月達標') : m.sub; }
/** 比去年同期（364 天前同星期，2026-10-11 起的口徑）：{t 文字, c 顏色}；資料不到 5 天回 null */
function hdYoy(x) {
  if (x.yoy == null) return null;
  var p = Math.abs(x.yoy * 100).toFixed(1), up = x.yoy >= 0;
  return p === '0.0' ? { word: '持平', arrow: '', p: p, c: '' } : { word: up ? '成長' : '衰退', arrow: up ? '▲ ' : '▼ ', p: p, c: up ? 'up' : 'down' };
}
/** 收合時就看得到的三個數字（2027-01-01 使用者：比去年成長／衰退比達標率直覺） */
function hdBrief(x) {
  var m = hdMetrics(x), L = x.light, y = hdYoy(x);
  return '<div class="hbSum"><div>' + (y ? '比去年同期<b class="' + y.c + '">' + y.arrow + y.p + '<small>%</small></b>' : hdEsc(m[0].name === '月底會不會達標' ? '月底達標' : m[0].name) + '<b class="' + (m[0].valTone || '') + '">' + hdVal(m[0]) + '</b>') + '</div>' +
    '<div>' + hdEsc(m[1].name) + '<b class="' + (m[1].tone || '') + '">' + hdEsc(m[1].v) + (m[1].u === '萬' ? '<small>萬</small>' : '') + '</b></div>' +
    '<div>工時／上限<b class="' + (L ? HD_LT[L.level] || '' : '') + '">' + (L ? hdMoney(L.hours) + '<small>/ ' + hdMoney(L.capP) + '</small>' : '—') + '</b></div></div>';
}
/** 單店展開：比去年成長／衰退放最大，達標縮在下面一行（成長也可能虧錢，不能拿掉） */
function hdDetail(x) {
  var m = hdMetrics(x), L = x.light, y = hdYoy(x), judged = !x.early && x.tgtMonth && x.proj != null, h;
  var need = x.rem > 0 && x.needTgt != null ? '<div class="hbLine"><span>剩 ' + x.rem + ' 天，每天要做到</span><b class="' + (m[1].tone || '') + '">' + hdVal(m[1]) + '</b></div>' : '';
  if (y) {
    var mx = Math.max(x.yoyNow, x.yoyLast) || 1, bar = function (n, v, c) { return '<div class="hbCmp"><span>' + n + '</span><i class="' + c + '" style="width:' + (v / mx * 100).toFixed(1) + '%"></i><b>' + hdW1(v) + ' 萬</b></div>'; };
    h = '<div class="hbLine"><span>營業額比去年同期</span></div><b class="hbBig ' + y.c + '">' + y.arrow + y.word + (y.c ? ' ' + y.p + '<small>%</small>' : '') + '</b>' + bar('今年', x.yoyNow, 'now') + bar('去年', x.yoyLast, '') +
      '<div class="hbSub2"><div class="hbLine"><span class="' + (m[0].valTone || '') + '">' + (judged ? (x.rem > 0 ? '月底達標 ' : '本月達標 ') + m[0].v + '%・' + hdEsc(hdState(x, m[0]).replace(/^照現在走/, '')) : hdEsc(m[0].name) + ' ' + hdEsc(m[0].v) + ' ' + hdEsc(m[0].u || '')) + '</span></div>' + need + '</div>';
  } else {
    h = '<div class="hbLine"><span>' + hdEsc(m[0].name) + '</span><span class="' + (m[0].valTone || '') + '">' + hdEsc(hdState(x, m[0])) + '</span></div><b class="hbBig ' + (m[0].valTone || '') + '">' + hdVal(m[0]) + '</b>' + (need ? '<div class="hbSub2">' + need + '</div>' : '');
  }
  return '<div class="hbHero">' + h + '</div>' +
    '<div class="hbTwo"><div class="hbTile">' + (L ? '工時（排到 ' + hdMd(L.lastDate) + '）<b>' + hdMoney(L.hours) + '<small>/ ' + hdMoney(L.capP) + 'h</small></b>' + hdBar(L.hours, L.capP, HD_LT[L.level]) : '工時<b>—</b>還沒排班') + '</div>' +
    '<div class="hbTile">每天來客<b>' + hdVal(m[3]) + '</b><span class="' + (m[3].tone || '') + '">' + hdEsc(m[3].sub) + '</span></div></div>';
}
/** 兩家以上：一家一列直接比；走勢圖點單店才看 */
function hdTable(stores, out, sameDay) {
  return '<table class="hbTable"><thead><tr><th>門市</th><th>比去年</th><th>每天要</th><th>工時／上限</th><th>來客</th></tr></thead><tbody>' + stores.map(function (s) {
    var x = out[s], m = hdMetrics(x), L = x.light, c = x.custYoy, y = hdYoy(x);
    return '<tr data-st="' + hdEsc(s) + '"><th>' + hdEsc(s) + (sameDay ? '' : '<small>填到 ' + hdMd(x.lastD) + '</small>') + '</th>' +
      (y ? '<td class="' + y.c + '">' + y.arrow + y.p + '%<small class="nl ' + (m[0].valTone || '') + '">' + (x.early || !x.tgtMonth ? '' : '達標 ') + hdEsc(m[0].v) + hdEsc(m[0].u || '') + (x.early ? ' 推估' : '') + '</small></td>'
        : '<td class="' + (m[0].valTone || '') + '">' + hdVal(m[0]) + '<small class="nl">' + (x.early ? '月底推估' : x.tgtMonth ? '月底達標' : '營業額') + '</small></td>') +
      '<td class="' + (x.needTgt != null && x.needTgt <= 0 ? 'up' : '') + '">' + (x.rem > 0 && x.needTgt != null ? (x.needTgt <= 0 ? '已達標' : hdMoney(x.needTgt)) : '—') + '</td>' +
      '<td class="' + (L ? HD_LT[L.level] || '' : '') + '">' + (L ? hdMoney(L.hours) + '<small class="nl">/ ' + hdMoney(L.capP) + '</small>' : '—') + '</td>' +
      '<td>' + (x.cust ? hdMoney(x.cust) : '—') + (c == null ? '' : '<small class="nl ' + (c >= 0 ? 'up' : 'down') + '">' + (c >= 0 ? '▲ ' : '▼ ') + Math.abs(c * 100).toFixed(1) + '%</small>') + '</td></tr>';
  }).join('') + '</tbody></table>';
}

// 近 7 日走勢（2026-10-16 使用者：營業額跟來客不拆開、同一張圖）
//   長條＝今年營業額（左軸，萬）；長條上的短橫線＝去年同星期營業額；曲線＝來客（右軸，人）
//   2027-01-01 起只畫單店（多店改成表格比較）。照實際寬度畫（手機字不縮小）
function hdChart(x, name, W) {
  var rows = x.chart, H = 190, L = 34, R = 34, base = H - 34, top = 22, step = (W - L - R) / 7;
  var vals = [], cs = [];
  rows.forEach(function (r) { if (r.v != null) vals.push(r.v); if (r.p != null) vals.push(r.p); if (r.c != null) cs.push(r.c); });
  if (!vals.length && !cs.length) return '<p class="hbEmpty">近 7 天還沒有營業資料</p>';
  // 刻度：營業額每格 2 萬的倍數、來客每格 50 人的倍數，三格（兩軸共用同一組格線）
  var stepV = Math.max(20000, Math.ceil(Math.max.apply(null, vals.concat([0])) / 3 / 20000) * 20000), k = (base - top) / (stepV * 3);
  var stepC = Math.max(50, Math.ceil(Math.max.apply(null, cs.concat([0])) / 3 / 50) * 50), kc = (base - top) / (stepC * 3);
  var y = function (v) { return (base - v * k).toFixed(1); };
  var yc = function (c) { return (base - c * kc).toFixed(1); };
  var s = ['<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" class="hbChart" role="img" aria-label="近 7 日營業額長條與來客曲線">'];
  for (var g = 0; g <= 3; g++) {
    var yy = base - g * stepV * k;
    s.push('<line x1="' + L + '" x2="' + (W - R) + '" y1="' + yy + '" y2="' + yy + '" class="hbGrid"/><text x="' + (L - 5) + '" y="' + (yy + 3.5) + '" text-anchor="end" class="hbAx">' + (g ? (g * stepV / 10000) + '萬' : '0') + '</text>');
    if (cs.length) s.push('<text x="' + (W - R + 5) + '" y="' + (yy + 3.5) + '" class="hbAx c">' + (g ? hdMoney(g * stepC) : '0') + '</text>');
  }
  var bw = Math.min(28, step * 0.56), pts = [];
  var WD = ['日', '一', '二', '三', '四', '五', '六'];
  rows.forEach(function (r, i) {
    var cx = L + step * i + step / 2, last = i === rows.length - 1, v = r.v;
    pts.push(r.c != null ? [cx.toFixed(1), yc(r.c), r] : null);
    if (v != null) {
      s.push('<rect x="' + (cx - bw / 2).toFixed(1) + '" y="' + y(v) + '" width="' + bw.toFixed(1) + '" height="' + (v * k).toFixed(1) + '" rx="3" class="hbBar' + (last ? ' now' : '') + '"><title>' + hdMd(r.d) + ' ' + hdEsc(name) + ' 營業額 ' + hdMoney(v) + '</title></rect>');
      s.push('<text x="' + cx.toFixed(1) + '" y="' + (Math.min(base - v * k, r.p == null ? Infinity : base - r.p * k) - 5).toFixed(1) + '" text-anchor="middle" class="hbNum">' + hdW1(v) + '</text>');
    }
    // 去年同星期：長條上一條比長條寬一點的短橫線（沒有今年的長條也照畫，看得出去年那天多少）
    if (r.p != null) s.push('<line x1="' + (cx - bw / 2 - 4).toFixed(1) + '" x2="' + (cx + bw / 2 + 4).toFixed(1) + '" y1="' + y(r.p) + '" y2="' + y(r.p) + '" class="hbLy"><title>' + hdMd(r.d) + ' 去年同星期 ' + hdMoney(r.p) + '</title></line>');
    if (v == null) s.push('<text x="' + cx.toFixed(1) + '" y="' + (base - 6) + '" text-anchor="middle" class="hbAx">未填</text>');
    var dw = WD[new Date(r.d + 'T00:00:00').getDay()];
    s.push('<text x="' + cx.toFixed(1) + '" y="' + (base + 15) + '" text-anchor="middle" class="hbAx' + (last ? ' now' : '') + '">' + hdMd(r.d) + '</text><text x="' + cx.toFixed(1) + '" y="' + (base + 28) + '" text-anchor="middle" class="hbAx' + (last ? ' now' : '') + '">(' + dw + ')</text>');
  });
  // 來客曲線畫在最上層（中間沒填的日子斷開，不硬連）
  for (var p = 1; p < pts.length; p++) if (pts[p - 1] && pts[p]) s.push('<line x1="' + pts[p - 1][0] + '" y1="' + pts[p - 1][1] + '" x2="' + pts[p][0] + '" y2="' + pts[p][1] + '" class="hbLine2"/>');
  pts.forEach(function (q) { if (q) s.push('<circle cx="' + q[0] + '" cy="' + q[1] + '" r="3.5" class="hbDot"><title>' + hdMd(q[2].d) + ' ' + hdEsc(name) + ' 來客 ' + hdMoney(q[2].c) + ' 人</title></circle>'); });
  return s.join('') + '</svg>';
}

// 單看哪家門市只是這支手機的偏好，存不了就照預設（全部）
function hdPrefGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
function hdPrefSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

function hdRender(card, u, stores, ym, out) {
  var mo = +ym.slice(5);
  var allShown = stores.filter(function (s) { return out[s]; });
  if (!allShown.length) { card.style.display = 'none'; return; }   // 店長沒填 → 不出現；加盟主三店都沒填也不出現
  // 加盟主以上可單看一家：只列有資料的店；記住的店這次沒資料就回到全部，不要安靜換成別家
  var pick = hdPrefGet(HD_PICK_KEY); if (allShown.indexOf(pick) < 0) pick = '';
  var shown = pick ? [pick] : allShown;
  var open = hdOpen;
  hdFold = function () { hdOpen = false; hdRender(card, u, stores, ym, out); };
  // 店長、加盟主同一種版面，只差在幾家店有資料（使用者 2026-10-11）：一家＝單店版；兩家以上＝每張卡每店一行，只列有資料的店
  var multi = shown.length > 1;
  var xs = shown.map(function (s) { return out[s]; });
  var sameDay = xs.every(function (x) { return x.lastD === xs[0].lastD; });
  var chev = '<svg class="hbChev' + (open ? ' open' : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  var title = '<div class="hbTitle" role="button" tabindex="0" aria-expanded="' + open + '" aria-label="門市經營看板　' + hdEsc(multi ? '全部門市' : shown[0]) + '"><h2>' + hdEsc(multi ? '門市經營' : shown[0]) + '</h2><span>' + mo + ' 月' + (sameDay ? '・填到 ' + hdMd(xs[0].lastD) : '') + '</span>' + chev + '</div>';
  var chips = allShown.length > 1 ? '<div class="hbPick" role="group" aria-label="選擇門市">' + [''].concat(allShown).map(function (s) {
    return '<button type="button" data-pick="' + hdEsc(s) + '" aria-pressed="' + (s === pick) + '"' + (s === pick ? ' class="on"' : '') + '>' + hdEsc(s || '全部') + '</button>';
  }).join('') + '</div>' : '';
  var tips = xs.map(function (x, j) { return x.tip ? '<div class="hbTip">' + (multi ? '<b>' + hdEsc(shown[j]) + '</b>　' : '') + hdEsc(x.tip) + '</div>' : ''; }).join('');
  var body;
  if (!open) body = multi ? '<div class="hbSum">' + shown.map(function (s, j) { var m = hdMetrics(xs[j])[0], y = hdYoy(xs[j]); return '<div>' + hdEsc(s) + (y ? ' 比去年' : xs[j].early ? ' 推估' : xs[j].tgtMonth ? ' 達標' : ' 營業額') + '<b class="' + (y ? y.c : m.valTone || '') + '">' + (y ? y.arrow + y.p + '<small>%</small>' : hdVal(m)) + '</b></div>'; }).join('') + '</div>' : hdBrief(xs[0]);
  else if (multi) body = chips + hdTable(shown, out, sameDay) + tips;
  else {
    var x0 = xs[0], foot = [];
    if (x0.rem > 0 && x0.needLy != null) foot.push('<span>要贏去年，每天 <b>' + (x0.needLy <= 0 ? '已超過' : hdMoney(x0.needLy)) + '</b></span>');
    if (x0.ticket) foot.push('<span>客單 <b>' + hdMoney(x0.ticket) + ' 元</b></span>');
    body = chips + hdDetail(x0) + tips + '<div class="hbTrend"><div class="hbTrendH"><h3>近 7 日</h3><span class="hbLeg"><span><i class="bar"></i>營業額</span><span><i class="ly"></i>去年</span><span><i class="line"></i>來客</span></span></div><div class="hbSvg"></div></div>' +
      (foot.length ? '<div class="hbFoot">' + foot.join('') + '</div>' : '') +
      '<button type="button" class="hbMore">看完整分析<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>';
  }
  card.className = 'hBoard';
  card.innerHTML = title + body;
  card.style.display = '';
  var toggle = function () { hdOpen = !open; hdRender(card, u, stores, ym, out); };
  card.querySelector('.hbTitle').onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
  card.onclick = function (e) {
    if (!open || e.target.closest('.hbTitle')) { toggle(); return; }   // 收合時點整張都能展開
    var pk = e.target.closest('[data-pick]');
    if (pk) { hdPrefSet(HD_PICK_KEY, pk.getAttribute('data-pick')); hdRender(card, u, stores, ym, out); return; }
    if (multi && !e.target.closest('[data-st]')) return;   // 多店：點哪一列就看哪一家
    var r = e.target.closest('[data-st]'), st = r ? r.getAttribute('data-st') : shown[0]; if (r && !out[st]) return; location.href = 'daily-sales.html?store=' + encodeURIComponent(st);
  };
  if (!open || multi) return;
  // 走勢照實際寬度畫：首頁剛顯示時寬度可能是 0 → 等下一個畫面再量
  var el = card.querySelector('.hbSvg'), tries = 0;
  function fill() {
    var w = Math.round(el.clientWidth);
    if (!w && tries++ < 30) { requestAnimationFrame(fill); return; }
    el.innerHTML = hdChart(xs[0], shown[0], Math.max(280, Math.min(900, w || 340)));
  }
  fill();
}

// 從別頁按返回時瀏覽器可能直接還原原畫面（不重新載入）→ 離開前就先收合
window.addEventListener('pagehide', function () { if (hdOpen && hdFold) hdFold(); });

(function () {
  var css = document.createElement('style');
  css.textContent =
    '.hBoard{--tx:#12305c;--mu:#4a6183;--ln:#cfdff4;--up:#137333;--warn:#a04a00;--down:#c5221f;background:#e6effb;border:1.5px solid #7d9fd0;border-radius:18px;padding:14px;display:grid;gap:12px;color:var(--tx);margin-bottom:14px;cursor:pointer}' +
    '.hBoard .up{color:var(--up)}.hBoard .warn{color:var(--warn)}.hBoard .down{color:var(--down)}' +
    '.hBoard b small{font-size:12px;font-weight:600;color:var(--mu);margin-left:3px}' +
    '.hbTitle{display:flex;align-items:center;gap:8px;min-height:28px}.hbTitle h2{margin:0;font-size:16px;font-weight:900}' +
    '.hbTitle span{margin-left:auto;font-size:12px;color:var(--mu)}.hbTitle svg{width:20px;height:20px;color:var(--mu);flex:none;transition:transform .15s}.hbTitle .open{transform:rotate(180deg)}' +
    '.hbSum{display:flex;justify-content:space-between;gap:10px}.hbSum div{font-size:12px;color:var(--mu);white-space:nowrap}' +
    '.hbSum b{display:block;font-size:19px;font-weight:900;color:var(--tx);margin-top:2px;font-variant-numeric:tabular-nums}' +
    '.hbPick{display:flex;gap:6px;overflow-x:auto}.hbPick button{font:inherit;font-size:13px;font-weight:700;color:var(--tx);background:#fff;border:1px solid var(--ln);border-radius:999px;min-height:40px;padding:0 14px;white-space:nowrap;cursor:pointer}' +
    '.hbPick button.on{color:#fff;background:#1a5fc4;border-color:#1a5fc4}' +
    '.hbHero,.hbTile{background:#fff;border-radius:14px;padding:14px}.hbTile{padding:12px;font-size:12px;color:var(--mu);min-width:0}.hbTile span{font-weight:700}' +
    '.hbLine{display:flex;justify-content:space-between;gap:10px;font-size:13px;font-weight:700;color:var(--mu)}.hbLine.sm{font-size:12px;margin-top:6px}' +
    '.hbBig{font-size:38px;font-weight:900;line-height:1.2;font-variant-numeric:tabular-nums}.hBoard .hbBig small{font-size:18px;color:inherit}' +
    '.hbBig{display:block}.hbSub2{border-top:1px solid #e3ecf8;margin-top:12px;padding-top:10px;display:grid;gap:4px}.hbLine b{color:var(--tx);font-size:15px;font-weight:900}.hbLine b.up{color:var(--up)}' +
    '.hbCmp{display:grid;grid-template-columns:30px 1fr 64px;gap:8px;align-items:center;font-size:12px;font-weight:700;color:var(--mu);margin-top:6px}.hbCmp i{display:block;height:10px;border-radius:6px;background:#9db9e3}.hbCmp i.now{background:#1a73e8}.hbCmp b{text-align:right;color:var(--tx)}' +
    '.hbTrack{height:8px;border-radius:8px;background:#d6e3f5;overflow:hidden;margin-top:8px;color:#1a73e8}.hbTrack i{display:block;height:100%;border-radius:8px;background:currentColor}' +
    '.hbTwo{display:grid;grid-template-columns:1fr 1fr;gap:10px}.hbTile b{display:block;font-size:22px;font-weight:900;color:var(--tx);margin:2px 0;font-variant-numeric:tabular-nums}' +
    '.hbTip{background:#fff;border-left:4px solid var(--warn);border-radius:10px;padding:10px 12px;font-size:13px;font-weight:600;line-height:1.6}' +
    '.hbTable{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden}.hbTable th,.hbTable td{padding:10px 4px;text-align:right;vertical-align:top}' +
    '.hbTable thead th{font-size:12px;font-weight:700;color:var(--mu);white-space:nowrap;padding-bottom:4px}.hbTable tr>:first-child{text-align:left;padding-left:12px}.hbTable tr>:last-child{padding-right:12px}' +
    '.hbTable tbody tr>*{border-top:1px solid #e3ecf8}.hbTable tbody th{font-size:14px;font-weight:800}.hbTable td{font-size:16px;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.hbTable small{font-size:12px;font-weight:600}.hbTable small:not(.up):not(.down):not(.warn){color:var(--mu)}.hbTable th small,.hbTable small.nl{display:block;font-size:11px}' +
    '.hbTrendH{display:flex;align-items:center;gap:10px;margin-bottom:4px}.hbTrendH h3{margin:0;font-size:14px;font-weight:800}' +
    '.hbLeg{margin-left:auto;display:flex;gap:12px;font-size:12px;color:var(--mu)}.hbLeg span{display:flex;align-items:center;gap:5px}' +
    '.hbLeg i{display:inline-block;width:10px;height:10px;border-radius:2px;background:#9db9e3}.hbLeg i.line{width:14px;height:3px;background:var(--warn)}.hbLeg i.ly{width:14px;height:3px;background:var(--tx)}' +
    '.hbChart{display:block;max-width:100%}.hbGrid{stroke:var(--ln);stroke-width:1}.hbAx{font-size:11px;fill:var(--mu)}.hbAx.now{fill:var(--tx);font-weight:700}.hbAx.c{fill:var(--warn)}' +
    '.hbNum{font-size:11px;fill:var(--tx)}.hbBar{fill:#9db9e3}.hbBar.now{fill:#1a73e8}' +
    '.hbLine2{stroke:var(--warn);stroke-width:2}.hbDot{fill:#e6effb;stroke:var(--warn);stroke-width:2}.hbLy{stroke:var(--tx);stroke-width:2.5;stroke-linecap:round;opacity:.85}' +
    '.hbFoot{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 14px;font-size:12px;color:var(--mu)}.hbFoot b{color:var(--tx)}' +
    '.hbEmpty{margin:0;font-size:13px;color:var(--mu)}' +
    '.hbMore{font:inherit;font-size:14.5px;font-weight:800;color:#1a5fc4;background:#fff;border:1.5px solid #1a5fc4;border-radius:14px;min-height:44px;display:flex;align-items:center;justify-content:center;gap:8px;cursor:pointer}.hbMore svg{width:16px;height:16px}' +
    '@media (min-width:700px){.hBoard{padding:18px 20px}.hbSum{justify-content:flex-start;gap:48px}}';
  document.head.appendChild(css);
})();
