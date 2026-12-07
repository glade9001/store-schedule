// ===== 門市經營：每日營業（daily-sales.html）＋每月損益（performance.html）＋類別毛利（category-gp.html）共用的頁首分頁 =====
// 2026-12-07 選單整併：兩頁合成一個入口「門市經營」，各自的程式不動，只在標題列下方加切換。
// 只有店長以上看得到切換；作帳人員只用每日營業的輸入畫面，看不到損益。
(function () {
  function user() { try { return JSON.parse(localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser') || 'null'); } catch (e) { return null; } }
  function draw() {
    var u = user();
    if (!u || ['manager', 'owner', 'admin'].indexOf(u.permission) < 0) return;
    var header = document.querySelector('.header');
    if (!header || document.getElementById('soTabs')) return;
    var here = /performance\.html/.test(location.pathname) ? 'pnl' : /category-gp\.html/.test(location.pathname) ? 'gp' : 'daily';
    var ref = new URLSearchParams(location.search).get('ref');
    var q = ref ? '?ref=' + encodeURIComponent(ref) : '';
    var on = here === 'pnl' ? '#e67e22' : '#1a73e8';   // 跟各頁標題列同色
    var css = document.createElement('style');
    css.textContent = '#soTabs{display:flex;gap:6px;padding:8px 12px;background:#fff;border-bottom:1px solid #e5e7eb;}' +
      '#soTabs a{flex:1;text-align:center;font-weight:800;font-size:13px;padding:9px 0;white-space:nowrap;border-radius:10px;border:1.5px solid #d1d5db;color:#374151;text-decoration:none;background:#fff;}' +
      '#soTabs a.on{background:' + on + ';border-color:' + on + ';color:#fff;}';
    document.head.appendChild(css);
    var bar = document.createElement('nav');
    bar.id = 'soTabs';
    bar.innerHTML = '<a href="daily-sales.html' + q + '" class="' + (here === 'daily' ? 'on' : '') + '">🧾 每日營業</a>' +
      '<a href="performance.html' + q + '" class="' + (here === 'pnl' ? 'on' : '') + '">📊 每月損益</a>' +
      '<a href="category-gp.html' + q + '" class="' + (here === 'gp' ? 'on' : '') + '">💰 類別毛利</a>';
    header.insertAdjacentElement('afterend', bar);
    var t = header.querySelector('.header-title');
    if (t) t.textContent = '🏪 門市經營';
    document.title = '🏪 門市經營';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', draw); else draw();
})();
