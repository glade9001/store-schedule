// 聖誕歡樂抽 活動首頁（2026-11-29 使用者：群組貼網址點進來要知道這是什麼，加可以互動的聖誕樹）
// 網址不帶參數（https://liff.line.me/<LIFF_ID>）時顯示；promo-liff.js 的 window.onload 呼叫 pmHome()。
// 內容：點亮聖誕樹（8 顆燈全亮→星星發光＋下雪）、距離開獎幾天、怎麼參加（立即抽／摸彩）、摸彩獎項、我有幾張摸彩券。
// 2026-12-05 使用者：立即獎改線下（櫃台現場抽，不經系統）；摸彩獎直接列名稱與數量（讀 promoMyStatus 的 campaign.prizes）。
var PH_DRAW_AT = Date.parse('2026-12-25T12:00:00+08:00');   // 用 12/25 12:00 那一期 BINGO BINGO 開獎（12/24 改：原本今彩539 晚上才開）
var PH_LIGHTS = [[100, 70], [78, 104], [122, 112], [62, 150], [104, 146], [140, 156], [50, 196], [150, 198]];
var PH_COLORS = ['#ef4444', '#f59e0b', '#3b82f6', '#ec4899', '#22c55e', '#a855f7', '#f97316', '#06b6d4'];

function phTreeSvg() {
  var dots = PH_LIGHTS.map(function (p, k) {
    return '<circle class="ph-bulb" data-k="' + k + '" cx="' + p[0] + '" cy="' + p[1] + '" r="9" fill="#e5e7eb" stroke="#fff" stroke-width="2"/>';
  }).join('');
  return '<svg viewBox="0 0 200 250" class="ph-tree" role="img" aria-label="聖誕樹">' +
    '<polygon id="phStar" points="100,8 107,26 126,26 111,37 117,55 100,44 83,55 89,37 74,26 93,26" fill="#d1d5db"/>' +
    '<polygon points="100,40 40,120 160,120" fill="#15803d"/>' +
    '<polygon points="100,80 30,175 170,175" fill="#166534"/>' +
    '<polygon points="100,125 18,225 182,225" fill="#14532d"/>' +
    '<rect x="88" y="225" width="24" height="20" rx="3" fill="#92400e"/>' + dots + '</svg>';
}

async function pmHome() {
  var now = Date.now();
  var days = Math.ceil((PH_DRAW_AT - now) / 86400000);
  var count = days > 1 ? '距離 12/25 開獎還有 <b>' + days + '</b> 天' : (now < PH_DRAW_AT ? '<b>' + (new Date(now).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) === new Date(PH_DRAW_AT).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) ? '今天' : '明天') + '中午 12:00</b> 開獎！' : '摸彩獎已經開獎了');
  pmShow(
    '<div class="card" style="padding-bottom:14px;">' +
      '<div class="title" id="phTitle">點亮你的聖誕樹 🎄</div>' +
      '<div class="sub" id="phSub">點一下燈泡，把 8 顆燈都點亮</div>' +
      '<div class="ph-wrap" id="phWrap">' + phTreeSvg() + '<div class="ph-snow" id="phSnow"></div></div>' +
      '<div class="num" style="margin-top:4px;">' + count + '</div>' +
    '</div>' +
    '<div class="card" style="text-align:left;">' +
      '<div class="ph-how"><div class="ph-ic">🎁</div><div><b>立即抽</b><div class="sub">單筆結帳滿 $200，在櫃台現場抽 1 次</div></div></div>' +
      '<div class="ph-how"><div class="ph-ic">🎟️</div><div><b>摸彩</b><div class="sub">每滿 $200 送 1 張摸彩券卡，回家用 LINE 掃，12/25 開獎</div></div></div>' +
    '</div>' +
    '<div class="card" id="phPrizes" style="text-align:left;display:none;"></div>' +
    '<div class="card" id="phMine"><div class="sub">讀取你的摸彩券…</div></div>');
  document.querySelectorAll('.ph-bulb').forEach(function (b) { b.addEventListener('click', phLight); });
  try {
    var r = (await pmTimeout(pmFn('promoMyStatus')({ idToken: PM.token, campaignId: PM.campaignId }), 20000)).data;
    if (r.campaign) PM.camp = r.campaign;
    phRenderPrizes(r.campaign && r.campaign.prizes);
    pmRefreshRules();
    var box = document.getElementById('phMine'); if (!box) return;
    if (!r.campaign) { box.innerHTML = '<div class="sub">目前沒有進行中的活動</div>'; return; }
    var n = (r.tickets || []).filter(function (t) { return t.valid; }).length;
    var drawn = r.campaign.status === 'drawn';
    phRenderSeal(r);
    box.innerHTML = '<div class="num" style="margin-top:0;">你目前有 <b>' + n + '</b> 張摸彩券</div>' +
      (drawn ? '<button type="button" class="btn red" onclick="pmResult()">查看中獎結果</button>' : '<button type="button" class="btn plain" onclick="pmMine()">看我的摸彩券</button>');
  } catch (e) {
    var b2 = document.getElementById('phMine'); if (b2) b2.innerHTML = '<button type="button" class="btn plain" onclick="pmMine()">看我的摸彩券</button>';
  }
}

// 鎖定名單後的公告（12/24：不貼群組，改在活動首頁顯示）。封存編號＝名單雜湊值前 8 碼
function phRenderSeal(r) {
  var c = r.campaign || {};
  if (!r.sealCode || (c.status !== 'locked' && c.status !== 'drawn')) return;
  var card = document.createElement('div');
  card.className = 'card'; card.style.textAlign = 'left';
  card.innerHTML = '<div class="title" style="font-size:18px;margin-bottom:6px;">📦 參加名單已封存</div>' +
    '<div class="sub">登錄已截止，共 <b>' + (r.totalTickets || 0) + '</b> 張摸彩券參加。</div>' +
    (c.status === 'drawn'
      ? '<div class="sub" style="margin-top:6px;">已用台灣彩券 BINGO BINGO 開出的號碼開獎：<br><span style="word-break:break-all;">' + pmEsc(r.seedText) + '</span></div>'
      : '<div class="sub" style="margin-top:6px;">12/25 中午 12:00 用那一期台灣彩券 BINGO BINGO 開出的號碼決定得主，台彩官網查得到。</div>') +
    '<div class="sub" style="margin-top:6px;">封存編號 <b style="font-family:monospace;letter-spacing:1px;">' + pmEsc(r.sealCode) + '</b>：名單只要改一張，這組編號就會變，證明開獎前名單沒有動過。</div>';
  var mine = document.getElementById('phMine');
  if (mine && mine.parentNode) mine.parentNode.insertBefore(card, mine);
}

// 摸彩獎項清單（名稱＋份數）；活動辦法（promo-liff.js pmRules）也讀同一份 PM.camp.prizes
function phRenderPrizes(list) {
  var box = document.getElementById('phPrizes');
  if (!box || !list || !list.length) return;
  var total = list.reduce(function (t, p) { return t + (+p.count || 0); }, 0);
  box.innerHTML = '<div class="title" style="font-size:18px;margin-bottom:6px;">🎁 摸彩獎項（共 ' + total + ' 份）</div>' +
    (pmPrizeGroups(list) ? pmPrizeGroups(list).map(function (r) { return '<div class="ph-prize"><b class="no">' + r.nos + '</b><span>' + pmEsc(r.item) + '</span></div>'; }).join('') +
        '<div class="sub" style="text-align:left;margin-top:6px;">12/25 依序抽出每個號碼的得主，到店拿對應號碼的禮物</div>'
      : list.map(function (p) { return '<div class="ph-prize"><span>' + pmEsc(p.name) + '</span><b>' + (+p.count || 0) + ' 份</b></div>'; }).join(''));
  box.style.display = '';
}

function phLight(e) {
  var b = e.currentTarget, k = +b.getAttribute('data-k');
  if (b.classList.contains('on')) return;
  b.classList.add('on');
  b.setAttribute('fill', PH_COLORS[k]);
  b.style.setProperty('--glow', PH_COLORS[k]);
  var lit = document.querySelectorAll('.ph-bulb.on').length;
  var sub = document.getElementById('phSub');
  if (lit < PH_LIGHTS.length) { sub.textContent = '還有 ' + (PH_LIGHTS.length - lit) + ' 顆'; return; }
  document.getElementById('phStar').setAttribute('fill', '#facc15');
  document.getElementById('phStar').classList.add('on');
  document.getElementById('phTitle').textContent = '🎄 聖誕快樂！';
  sub.textContent = '你的聖誕樹點亮了，祝你抽到大獎';
  var snow = document.getElementById('phSnow'), html = '';
  for (var i = 0; i < 24; i++) {
    html += '<i style="left:' + Math.round(Math.random() * 100) + '%;animation-delay:' + (Math.random() * 3).toFixed(2) + 's;animation-duration:' + (3 + Math.random() * 3).toFixed(2) + 's;font-size:' + (10 + Math.round(Math.random() * 10)) + 'px">❄</i>';
  }
  snow.innerHTML = html;
}
