// ===== 莉學商行 Service Worker =====
// 策略：HTML 永遠走網路，靜態資源才快取

const CACHE_NAME = 'lixue-static-v21';   // v21（2027-01-01）：ui-dialog.js 自己的確認視窗

// 快取靜態資源（相對於 sw.js 位置，故 web.app 與 github.io 皆適用）
const STATIC_ASSETS = [
  'icon-192.svg',
  'icon-512.svg',
  'icon-192.png',   // 推播通知圖示；離線時也要有
  'manifest.json',
  'firebase-init.js',
  'auth.js',
  'utils.js',
  'shift-utils.js',
  'salary-calc.js',
  'pnl-loss.js',
  'attendance-discipline.js',
  // ⚠️ clock-page.js 是唯一被預快取的「單頁」JS：打卡支援離線送出（clockPunchOffline），
  //    但外部化後，若使用者第一次開打卡頁就沒網路，這支還沒進過快取 → 整頁死掉。
  //    預快取只是保底：.js 走上面的 network-first 分支，每次成功抓取都會覆寫，不會卡舊版。
  'clock-page.js',
  'ui-dialog.js',   // 打卡頁補登的確認視窗
  'fix-request.js', // 打卡頁的補登表單（2026-09-28 從 clock-page.js 抽出；離線開打卡頁時補登按鈕才不會壞）
];

// ===== 安裝 =====
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(STATIC_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting()) // 立即接管，不等舊 SW 結束
  );
});

// ===== 啟動：清除舊快取 =====
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim()) // 立即接管所有分頁
  );
});

// ===== 攔截請求 =====
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // 非 http/https 請求（例如 chrome-extension://）：完全不攔截
  if(!event.request.url.startsWith('http')) return;

  // 別的網域、非 GET：完全不攔截（2026-11-11）
  // ⚠️ 原本只排除網址含 firebase/google 的，雲端函式網址 *.cloudfunctions.net 不在其中 →
  //    分享頁的 getScheduleShare?t=… 掉進最下面的 Cache First，第一次的回應被永久存著，
  //    用 Safari/Chrome 開過 App 的裝置看分享連結永遠停在第一次打開那週（使用者回報「卡在上週」）。
  if(url.origin !== self.location.origin || event.request.method !== 'GET') return;

  // Firebase / Google 請求：完全不攔截
  if(url.hostname.includes('firebase') ||
     url.hostname.includes('firestore') ||
     url.hostname.includes('google') ||
     url.hostname.includes('gstatic')) {
    return;
  }

  // HTML 頁面：永遠走網路（確保拿到最新版本）
  // 離線時才用快取
  if(event.request.destination === 'document' ||
     event.request.url.endsWith('.html')) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }) // 強制不用瀏覽器快取
        .catch(() => caches.match(event.request)) // 離線時用快取
    );
    return;
  }

  // 自家 JS：Network First（永遠先拿最新，離線才回快取）
  // ⚠️ 為什麼不能用 Cache First（2026-08-17 踩到）：
  //    HTML 每次都走網路拿最新，JS 卻鎖在快取裡 → 會出現「新版 HTML 配舊版 JS」，
  //    新頁面呼叫舊檔還沒有的函式就直接炸（實例：attendance.html 叫 shiftDateAdd()，
  //    但使用者快取裡的 shift-utils.js 是加這支函式之前的版本 → Can't find variable）。
  //    靠「改檔就記得進 CACHE_NAME 版號」是不可靠的紀律，改成由架構保證。
  // ⚠️ `.css` 必須跟 `.js` 走同一條（2026-09-05 把行內 CSS 外部化時加）：
  //    若讓它掉到最下面的 Cache First，就會變成「每次都拿最新 HTML 配鎖在快取裡的舊樣式」，
  //    正是 2026-08-17 在 JS 上踩過的那個坑（版面錯亂比 JS 報錯更難聯想到是快取）。
  if(url.pathname.endsWith('.js') || url.pathname.endsWith('.css')) {
    event.respondWith(
      // ⚠️ 一定要帶 cache:'no-cache'（2026-08-28 加）：
      //    GitHub Pages 對 .js 回 Cache-Control: max-age=600，預設 fetch 會直接吃瀏覽器快取、
      //    連請求都不發 → 改了 JS 最多要 10 分鐘才會到已載過的人手上。
      //    2026-08-28 把六個巨檔的行內 JS 外部化後，等於整個網站的邏輯都受這個延遲影響
      //    （以前 HTML 走 no-cache，push 後約 1 分鐘就生效）。
      //    no-cache ≠ no-store：仍會帶 ETag 去問，沒變就回 304 空回應。
      //    真正的省是「不用傳 200KB 本體」而不是「不發請求」，所以幾乎不損失頻寬。
      fetch(event.request, { cache: 'no-cache' }).then(response => {
        if(response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => caches.match(event.request))   // 離線：回上次成功抓到的版本
    );
    return;
  }

  // 其餘靜態資源（圖示、manifest）：Cache First
  event.respondWith(
    caches.match(event.request).then(cached => {
      if(cached) return cached;
      return fetch(event.request).then(response => {
        if(response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
    })
  );
});

// ===== PWA 推播（2026-09-15，標準 Web Push；送出端見 functions/index.js sendPushToUids）=====
// payload：{ title, body, url, tag, badge }；badge 是數字時同步 App 圖示紅點
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch(e) { d = { body: event.data ? event.data.text() : '' }; }
  const jobs = [
    self.registration.showNotification(d.title || '莉學商行', {
      body: d.body || '',
      icon: 'icon-192.png',   // 不設 badge：Android 狀態列小圖示要單色透明圖，彩色方圖會變成白方塊
      tag: d.tag || undefined,
      data: { url: d.url || 'home.html' },
    }),
  ];
  if(typeof d.badge === 'number' && self.navigator && 'setAppBadge' in self.navigator) {
    jobs.push((d.badge > 0 ? self.navigator.setAppBadge(d.badge) : self.navigator.clearAppBadge()).catch(() => {}));
  }
  event.waitUntil(Promise.all(jobs));
});

// 點通知：已經開著的視窗就切過去並導到指定頁，沒有就開新視窗
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || 'home.html', self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for(const c of list) {
        if(c.url.startsWith(self.registration.scope) && 'focus' in c) {
          return c.focus().then(w => (w && 'navigate' in w && w.url !== target) ? w.navigate(target) : w);
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

// ===== 接收訊息 =====
self.addEventListener('message', event => {
  if(event.data === 'SKIP_WAITING') self.skipWaiting();
});
