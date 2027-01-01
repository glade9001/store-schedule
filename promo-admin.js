// 聖誕歡樂抽 後台（2026-11-29）——promo-admin.html 載入
// 寫入一律走雲端函式（functions/promo.js）。（「每日對帳」手動輸入 promo_daily 已於 2026-12-06 拿掉，規則仍保留）
// 店長查詢要加 where('storeName','==',本店)，規則才放行（加盟主／admin 不用）。
const PA = { user: null, owner: false, cid: '', camp: null, settings: {}, tab: 'home' };
const PA_STORE_NAME = { meide: '美德', lianxin: '聯鑫', jinhua: '錦花' };
const PA_LAYOUT_KEY = 'promoCardLayout';
const PA_LAYOUT_DEFAULT = { top: 1.0, left: 0.5, colW: 5.0, rowH: 2.3, cols: 4, rows: 12, dx: 0, dy: 0, qr: 1.9, grid: false };

const paEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const paFn = (name) => firebase.app().functions('asia-east1').httpsCallable(name);
const paNo = (n) => String(n).padStart(4, '0');
const paMs = (t) => (t && t.toMillis ? t.toMillis() : (typeof t === 'number' ? t : 0));
const paTpDate = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const paTpDT = (ms) => ms ? new Date(ms + 8 * 3600000).toISOString().slice(0, 16) : '';
const paShortDate = (ms) => { const d = new Date(ms + 8 * 3600000); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
function paToast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3200); }
function paErr(e) { return String((e && e.message) || e || '發生錯誤').replace(/^(FirebaseError|Error):\s*/, ''); }
async function paCall(name, data, okMsg) {
  try { const r = (await paFn(name)(data)).data; if (okMsg) paToast(okMsg); return r; }
  catch (e) { paToast('❌ ' + paErr(e)); throw e; }
}
function paQ(coll) {
  let q = window.db.collection(coll).where('campaignId', '==', PA.cid);
  if (!PA.owner) q = q.where('storeName', '==', PA.user.store);
  return q;
}
function paCopy(id) { const el = document.getElementById(id); el.select(); navigator.clipboard?.writeText(el.value).then(() => paToast('已複製'), () => { document.execCommand('copy'); paToast('已複製'); }); }
function paLoadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('元件載入失敗，請檢查網路')); document.head.appendChild(s); }); }

// ===== 進入點 =====
(async function () {
  const u = await requireAuth('index.html');
  PA.user = u;
  PA.owner = ['owner', 'admin'].includes(u.permission);
  const s = await window.db.collection('promo_settings').doc('current').get().catch(() => null);
  PA.settings = s && s.exists ? s.data() : {};
  PA.cid = PA.settings.campaignId || '';
  const qc = new URLSearchParams(location.search).get('cid');   // 測試活動用：promo-admin.html?cid=活動代號
  if (qc && /^[A-Za-z0-9_-]{1,40}$/.test(qc)) PA.cid = qc;
  if (PA.cid) {
    const c = await window.db.collection('promo_campaigns').doc(PA.cid).get().catch(() => null);
    PA.camp = c && c.exists ? c.data() : null;
  }
  if (!PA.owner && !(u.permission === 'manager' && PA.camp && PA.camp.storeName === u.store)) {
    document.getElementById('paBody').innerHTML = '<div class="state">這個頁面只有活動門市的店長、加盟主可以使用</div>'; return;
  }
  if (!PA.camp) PA.tab = 'settings';
  paTabs();
})();

function paTabs() {
  // 立即獎分頁 2026-12-05 隱藏：使用者改成櫃台線下抽、不經系統（程式保留在 paInstant）
  const tabs = [['home', '首頁'], ['settings', '活動設定', 1], ['cards', '摸彩券卡', 1], ['people', '參加者', 1], ['daily', '每日數字'], ['draw', '開獎']]
    .filter((t) => (PA.owner || !t[2]) && (PA.camp || t[0] === 'settings'));
  document.getElementById('paTabs').innerHTML = tabs.map(([k, l]) => `<button class="tab ${PA.tab === k ? 'active' : ''}" onclick="paGo('${k}')">${l}</button>`).join('');
  paGo(PA.tab);
}
async function paGo(k) {
  PA.tab = k;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.getAttribute('onclick') === `paGo('${k}')`));
  const body = document.getElementById('paBody');
  body.innerHTML = '<div class="state">載入中…</div>';
  try { await ({ home: paHome, instant: paInstant, settings: paSettings, cards: paCards, people: paPeople, daily: paDaily, draw: paDraw }[k])(body); }
  catch (e) { body.innerHTML = `<div class="alert">讀取失敗：${paEsc(paErr(e))}</div>`; }
}
async function paReloadCamp() {
  const c = await window.db.collection('promo_campaigns').doc(PA.cid).get();
  PA.camp = c.exists ? c.data() : null;
}
const PA_STATUS = { draft: '準備中（還沒開始）', active: '進行中', locked: '名單已鎖定', drawn: '已開獎' };

// ===== 首頁：數字＋異常提醒 =====
async function paHome(body) {
  const [us, ts] = await Promise.all([paQ('promo_users').get(), paQ('promo_tickets').get()]);
  const users = us.docs.map((d) => d.data());
  const tickets = ts.docs.map((d) => d.data()).filter((t) => t.valid !== false);
  const today = paTpDate(Date.now());
  const todayT = tickets.filter((t) => paTpDate(paMs(t.createdAt)) === today);
  const alerts = [];
  users.forEach((u) => Object.entries(u.daily || {}).forEach(([d, n]) => { if (n > 5) alerts.push(`${paEsc(u.displayName || '(沒有名稱)')}：${d} 一天登錄 ${n} 張`); }));
  // 同一批卡短時間大量使用：30 分鐘內同一批 ≥ 10 張
  const byBatch = {};
  tickets.forEach((t) => { (byBatch[t.batchId] = byBatch[t.batchId] || []).push(paMs(t.createdAt)); });
  Object.entries(byBatch).forEach(([b, arr]) => {
    arr.sort((a, c) => a - c);
    for (let i = 0, j = 0; j < arr.length; j++) { while (arr[j] - arr[i] > 30 * 60000) i++; if (j - i + 1 >= 10) { alerts.push(`批次 ${paEsc(b.split('_').pop())}：30 分鐘內被登錄 ${j - i + 1} 張（${paTpDT(arr[i]).replace('T', ' ')} 起）`); break; } }
  });
  const top = [...users].sort((a, b) => (b.ticketCount || 0) - (a.ticketCount || 0)).slice(0, 5);
  const c = PA.camp;
  body.innerHTML = `
    <div class="card"><h3>${paEsc(c.name)}・${paEsc(c.storeName)}　<span class="badge ${c.status === 'active' ? 'on' : ''}">${PA_STATUS[c.status] || c.status}</span></h3>
      <div class="note">登錄期間 ${paTpDT(paMs(c.startAt)).replace('T', ' ')} ～ ${paTpDT(paMs(c.endAt)).replace('T', ' ')}・${paEsc(c.drawDateText)} 開獎</div></div>
    <div class="stats">
      <div class="stat"><small>今天登錄</small><b>${todayT.length}</b> 張</div>
      <div class="stat"><small>今天參加人數</small><b>${new Set(todayT.map((t) => t.userId)).size}</b> 人</div>
      <div class="stat"><small>累計摸彩券</small><b>${tickets.length}</b> 張</div>
      <div class="stat"><small>累計參加人數</small><b>${users.filter((u) => !u.blacklisted).length}</b> 人</div>
    </div>
    <div class="card" style="margin-top:12px;"><h3>異常提醒</h3>${alerts.length ? alerts.map((a) => `<div class="alert">${a}</div>`).join('') : '<div class="ok">目前沒有異常</div>'}</div>
    <div class="card"><h3>累計張數前 5 名</h3><div class="note">開獎前看一下有沒有認識的員工或家屬</div>
      <table><tr><th>LINE 名稱</th><th class="num">張數</th><th></th></tr>${top.map((u) => `<tr><td>${paEsc(u.displayName)}</td><td class="num">${u.ticketCount || 0}</td><td>${u.blacklisted ? '<span class="badge off">黑名單</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="note">還沒有人登錄</td></tr>'}</table></div>`;
}

// ===== 活動設定 =====
async function paSettings(body) {
  const c = PA.camp || {};
  const locked = ['locked', 'drawn'].includes(c.status);
  const plan = (c.prizePlan && c.prizePlan.length) ? c.prizePlan : [{ name: '頭獎', count: 1 }, { name: '二獎', count: 3 }, { name: '三獎', count: 26 }];
  const dflt = (v, d) => (v ? paTpDT(paMs(v)) : d);
  body.innerHTML = `
    <div class="card"><h3>基本設定</h3>
      ${locked ? '<div class="alert">名單已鎖定，設定不能再修改</div>' : ''}
      <div class="row"><label>活動代號</label><input type="text" id="pCid" value="${paEsc(PA.cid || 'xmas2026')}" ${PA.camp ? 'disabled' : ''}></div>
      <div class="row"><label>活動名稱</label><input type="text" id="pName" value="${paEsc(c.name || '聖誕歡樂抽')}"></div>
      <div class="row"><label>門市</label><select id="pStore" ${PA.camp ? 'disabled' : ''}>${Object.entries(PA_STORE_NAME).map(([k, v]) => `<option value="${k}" ${(c.storeId || 'meide') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="row"><label>登錄開始</label><input type="datetime-local" id="pStart" value="${dflt(c.startAt, '')}"></div>
      <div class="row"><label>登錄截止</label><input type="datetime-local" id="pEnd" step="1" value="${c.endAt ? new Date(paMs(c.endAt) + 8 * 3600000).toISOString().slice(0, 19) : '2026-12-24T23:59:59'}"></div>
      <div class="row"><label>開獎日（顯示用）</label><input type="text" id="pDraw" value="${paEsc(c.drawDateText || '12/25')}"></div>
      <div class="row"><label>領獎期限</label><input type="datetime-local" id="pClaim" step="1" value="${c.claimDeadline ? new Date(paMs(c.claimDeadline) + 8 * 3600000).toISOString().slice(0, 19) : '2027-01-08T23:59:59'}"></div>
      <div class="row"><label>群組邀請連結</label><input type="text" id="pGroup" placeholder="https://line.me/R/ti/g/…" value="${paEsc(c.groupInviteUrl || '')}"></div>
      <div class="row"><label>LIFF ID</label><input type="text" id="pLiff" placeholder="2001234567-AbCdEfGh" value="${paEsc(PA.settings.liffId || '')}"></div>
      <div class="note">時間一律是台灣時間。LIFF ID 在 LINE Developers → 團購的 LINE Login channel → LIFF 分頁新增後複製。</div>
    </div>
    <div class="card"><h3>摸彩獎計畫（大獎在前，至少 30 份）</h3>
      <div class="note">鎖定名單前都可以增減、改名；客人頁會直接列出獎項名稱與數量（名稱寫成「N 號｜獎品」各 1 份時，同一種獎品會合併成一行，例如「4～10 號 獎品」）。</div>
      <table id="pPlan"><tr><th>獎項名稱</th><th class="num">數量</th><th></th></tr>
        ${plan.map((p, k) => paPlanRow(p, k, false)).join('')}</table>
      <div class="row"><button class="btn small" onclick="paAddPlanRow()" ${locked ? 'disabled' : ''}>＋ 加一項</button><span class="note" id="pPlanTotal"></span></div>
    </div>
    <div class="row">
      <button class="btn red" onclick="paSaveCamp(false)" ${locked ? 'disabled' : ''}>儲存</button>
      ${c.status === 'draft' || !PA.camp ? '<button class="btn green" onclick="paSaveCamp(true)">儲存並開始活動</button>' : ''}
    </div>
    ${PA.camp ? '<div class="card" style="margin-top:12px;"><details><summary>摸彩獎修改紀錄</summary><div id="pLogs" class="note">載入中…</div></details></div>' : ''}`;
  paPlanTotal();
  document.getElementById('pPlan').addEventListener('input', paPlanTotal);
  if (PA.camp) {
    const ls = await paQ('promo_plan_logs').get();
    const logs = ls.docs.map((d) => d.data()).sort((a, b) => paMs(b.changedAt) - paMs(a.changedAt));
    document.getElementById('pLogs').innerHTML = logs.map((l) => `<div>${paTpDT(paMs(l.changedAt)).replace('T', ' ')}　${paEsc(l.changedByName || '')}：${l.after.map((p) => paEsc(p.name) + '×' + p.count).join('、')}</div>`).join('') || '沒有紀錄';
  }
}
function paPlanRow(p, k, fixedName) {
  return `<tr><td><input type="text" class="pp-name" value="${paEsc(p.name)}" ${fixedName ? 'disabled' : ''} style="width:100%;padding:7px;border:1.5px solid var(--border);border-radius:8px;"></td>
    <td class="num"><input type="number" class="pp-count" min="${fixedName ? p.count : 1}" value="${p.count}" style="width:80px;padding:7px;border:1.5px solid var(--border);border-radius:8px;text-align:right;"></td>
    <td>${fixedName ? '' : '<button class="btn small" onclick="this.closest(\'tr\').remove();paPlanTotal()">刪除</button>'}</td></tr>`;
}
function paAddPlanRow() { document.getElementById('pPlan').insertAdjacentHTML('beforeend', paPlanRow({ name: '', count: 1 }, 99, false)); paPlanTotal(); }
function paReadPlan() { return [...document.querySelectorAll('#pPlan tr')].slice(1).map((tr) => ({ name: tr.querySelector('.pp-name').value.trim(), count: Number(tr.querySelector('.pp-count').value) })); }
function paPlanTotal() { const n = paReadPlan().reduce((s, p) => s + (p.count || 0), 0); const el = document.getElementById('pPlanTotal'); if (el) el.innerHTML = n >= 30 ? `共 ${n} 份` : `<span style="color:var(--red)">共 ${n} 份，至少要 30 份</span>`; }
async function paSaveCamp(start) {
  const v = (id) => document.getElementById(id).value.trim();
  const tp = (s) => s ? s + (s.length === 16 ? ':00' : '') + '+08:00' : '';
  if (start && !(await uiConfirm('開始活動後客人就能登錄摸彩券（卡片還要另外啟用）。確定開始？'))) return;
  const cid = PA.camp ? PA.cid : v('pCid');
  await paCall('promoSaveCampaign', {
    campaignId: cid, name: v('pName'), storeId: v('pStore'), startAt: tp(v('pStart')), endAt: tp(v('pEnd')), claimDeadline: tp(v('pClaim')),
    drawDateText: v('pDraw'), groupInviteUrl: v('pGroup'), liffId: v('pLiff'), prizePlan: paReadPlan(),
    status: start ? 'active' : undefined, makeCurrent: !PA.camp,
  }, start ? '✅ 活動已開始' : '✅ 已儲存');
  PA.cid = cid; PA.settings.liffId = v('pLiff'); PA.settings.campaignId = cid;
  await paReloadCamp();
  paTabs();
}

// ===== 摸彩券卡：批次、PDF、啟用、作廢 =====
async function paCards(body) {
  const [bs, cs] = await Promise.all([paQ('promo_batches').get(), paQ('promo_cards').get()]);
  const batches = bs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.seq - b.seq);
  const used = {};
  cs.docs.forEach((d) => { const x = d.data(); used[x.batchId] = used[x.batchId] || { used: 0, all: 0 }; used[x.batchId].all++; if (x.status === 'used') used[x.batchId].used++; });
  const L = paLayout();
  const locked = ['locked', 'drawn'].includes(PA.camp.status);
  const ST = { draft: '<span class="badge">還沒啟用</span>', active: '<span class="badge on">已啟用</span>', void: '<span class="badge off">已作廢</span>' };
  body.innerHTML = `
    <div class="card"><h3>產生新的一批</h3>
      <div class="row"><select id="cCount"><option value="48">48 張（1 張 A4）</option><option value="96" selected>96 張（2 張 A4）</option><option value="144">144 張（3 張 A4）</option></select>
        <button class="btn red" onclick="paNewBatch()" ${locked ? 'disabled' : ''}>產生</button></div>
      <div class="note">流程：產生 → 下載 PDF → 印 → <b>要發之前才按「啟用」</b>。還沒啟用的卡掃了無效；整疊遺失就按「作廢」，已經登錄的摸彩券不受影響。</div></div>
    <div class="card"><h3>批次</h3>
      <table><tr><th>批次</th><th>狀態</th><th class="num">已登錄／張數</th><th></th></tr>
      ${batches.map((b) => `<tr><td><b>B${String(b.seq).padStart(2, '0')}</b><div class="note">${paTpDT(paMs(b.createdAt)).replace('T', ' ')}</div></td><td>${ST[b.status]}</td>
        <td class="num">${(used[b.id] || {}).used || 0}／${b.count}</td>
        <td><div class="row" style="justify-content:flex-end;margin:0;">
          <button class="btn small" onclick="paPdf('${b.id}')">下載 PDF</button>
          ${b.status === 'draft' ? `<button class="btn small green" onclick="paBatch('${b.id}','activate')">啟用</button>` : ''}
          ${b.status !== 'void' ? `<button class="btn small" onclick="paBatch('${b.id}','void')">作廢</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="4" class="note">還沒有批次</td></tr>'}
      </table></div>
    <div class="card"><details ${localStorage.getItem(PA_LAYOUT_KEY) ? '' : 'open'}><summary>列印位置微調（7-11 價格卡紙，單位公分）</summary>
      <div class="note">先勾「印格線」用白紙試印，疊在價格卡紙上對光看，格線要落在撕線上。印表機進紙有誤差時調「整體偏移」，0.1 公分為單位。</div>
      ${[['top', '上邊界'], ['left', '左邊界'], ['colW', '每格寬'], ['rowH', '每格高'], ['dx', '整體往右偏移'], ['dy', '整體往下偏移'], ['qr', 'QR 邊長']].map(([k, l]) => `<div class="row"><label>${l}</label><input type="number" step="0.05" id="L_${k}" value="${L[k]}"></div>`).join('')}
      <div class="row"><label>欄 × 列</label><input type="number" id="L_cols" value="${L.cols}" style="max-width:80px"> × <input type="number" id="L_rows" value="${L.rows}" style="max-width:80px"></div>
      <div class="row"><label><input type="checkbox" id="L_grid" ${L.grid ? 'checked' : ''}> 印格線（試印對齊用）</label></div>
      <div class="row"><button class="btn small" onclick="paSaveLayout()">儲存位置</button><button class="btn small" onclick="localStorage.removeItem('${PA_LAYOUT_KEY}');paGo('cards')">回到預設值</button></div>
      <div class="note">預設：A4、4 欄 × 12 列、每格 5 × 2.3、上 1.0、左 0.5、QR 1.9。位置存在這台裝置。</div></details></div>`;
}
function paLayout() { try { return Object.assign({}, PA_LAYOUT_DEFAULT, JSON.parse(localStorage.getItem(PA_LAYOUT_KEY) || '{}')); } catch (e) { return { ...PA_LAYOUT_DEFAULT }; } }
function paSaveLayout() {
  const L = {};
  ['top', 'left', 'colW', 'rowH', 'dx', 'dy', 'qr', 'cols', 'rows'].forEach((k) => { L[k] = Number(document.getElementById('L_' + k).value); });
  L.grid = document.getElementById('L_grid').checked;
  if (L.qr > L.rowH - 0.3) { paToast('QR 太大，上下要各留至少 0.15 公分'); return; }
  localStorage.setItem(PA_LAYOUT_KEY, JSON.stringify(L)); paToast('已儲存');
}
async function paNewBatch() {
  const n = Number(document.getElementById('cCount').value);
  const r = await paCall('promoCreateBatch', { campaignId: PA.cid, count: n }, '✅ 已產生');
  paGo('cards');
  if (r && r.batchId && (await uiConfirm('要現在下載這一批的 PDF 嗎？', { ok: '下載 PDF', cancel: '先不用' }))) paPdf(r.batchId);
}
async function paBatch(id, action) {
  const label = action === 'activate' ? '啟用（啟用後客人就能掃）' : '作廢（還沒登錄的卡全部失效，不能復原）';
  if (!(await uiConfirm(`確定${label}？`))) return;
  await paCall('promoSetBatchStatus', { batchId: id, action }, '✅ 已更新');
  paGo('cards');
}

// 卡面中文字用 canvas 畫成圖（jsPDF 內建字型沒有中文），每張卡共用同一張圖
function paCardTextImage(storeName) {
  const W = 620, H = 380, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000'; g.textBaseline = 'top';
  const f = (px, w) => `${w} ${px}px "PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif`;
  g.font = f(92, 900); g.fillText('聖誕歡樂抽', 0, 6);
  g.font = f(62, 700); g.fillText('用LINE掃碼登錄', 0, 140);
  g.font = f(56, 500); g.fillText(`12/24前・${storeName}門市`, 0, 240);
  return cv.toDataURL('image/png');
}
async function paPdf(batchId) {
  if (!PA.settings.liffId) { paToast('請先在〔活動設定〕填 LIFF ID'); return; }
  paToast('產生 PDF 中…');
  await Promise.all([paLoadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'), paLoadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js')]);
  const cs = await window.db.collection('promo_cards').where('batchId', '==', batchId).get();
  const cards = cs.docs.map((d) => ({ code: d.id, ...d.data() })).sort((a, b) => a.shortCode.localeCompare(b.shortCode));
  const L = paLayout(), per = L.cols * L.rows;
  const pdf = new window.jspdf.jsPDF({ unit: 'cm', format: 'a4', orientation: 'portrait' });
  const txt = paCardTextImage(PA.camp.storeName || '美德');
  cards.forEach((c, idx) => {
    if (idx && idx % per === 0) pdf.addPage();
    const k = idx % per, col = k % L.cols, row = Math.floor(k / L.cols);
    const x = L.left + L.dx + col * L.colW, y = L.top + L.dy + row * L.rowH;
    if (L.grid) { pdf.setDrawColor(180); pdf.setLineWidth(0.01); pdf.rect(x, y, L.colW, L.rowH); }
    const url = `https://liff.line.me/${PA.settings.liffId}?k=${c.code}`;
    const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
    const n = qr.getModuleCount(), m = L.qr / n, qx = x + 0.2, qy = y + (L.rowH - L.qr) / 2;
    pdf.setFillColor(0, 0, 0);
    for (let r = 0; r < n; r++) for (let cc = 0; cc < n; cc++) if (qr.isDark(r, cc)) pdf.rect(qx + cc * m, qy + r * m, m + 0.001, m + 0.001, 'F');
    const tx = qx + L.qr + 0.15, tw = Math.max(1, L.colW - (tx - x) - 0.15);
    pdf.addImage(txt, 'PNG', tx, y + 0.3, tw, tw * 380 / 620, 'promoTxt', 'FAST');
    pdf.setFontSize(6.5); pdf.setTextColor(60);
    pdf.text(c.shortCode, x + L.colW - 0.18, y + L.rowH - 0.22, { align: 'right' });
  });
  pdf.save(`聖誕歡樂抽_${batchId.split('_').pop()}.pdf`);
}

// ===== 參加者：黑名單、摸彩券無效 =====
async function paPeople(body) {
  const us = await paQ('promo_users').get();
  PA._users = us.docs.map((d) => d.data()).sort((a, b) => (b.ticketCount || 0) - (a.ticketCount || 0));
  const locked = ['locked', 'drawn'].includes(PA.camp.status);
  body.innerHTML = `
    <div class="card"><h3>員工黑名單</h3>
      <div class="note">用 LINE 名稱找已參加的帳號。加入黑名單後，這個帳號的摸彩券全部無效、之後也不能再登錄；移除後恢復。</div>
      <div class="row"><input type="text" id="uQ" placeholder="搜尋 LINE 名稱" oninput="paPeopleList()"></div>
      <div id="uList"></div></div>
    <div class="card"><h3>把摸彩券標為無效</h3>
      ${locked ? '<div class="alert">名單已鎖定，不能再修改</div>' : ''}
      <div class="row"><label>券號</label><input type="text" id="tNos" placeholder="例：12, 13, 40"></div>
      <div class="row"><label>原因</label><input type="text" id="tWhy" placeholder="例：員工家屬"></div>
      <div class="row"><button class="btn red" onclick="paTickets(false)" ${locked ? 'disabled' : ''}>標為無效</button><button class="btn" onclick="paTickets(true)" ${locked ? 'disabled' : ''}>恢復有效</button></div></div>`;
  paPeopleList();
}
function paPeopleList() {
  const q = (document.getElementById('uQ').value || '').trim().toLowerCase();
  const list = PA._users.filter((u) => !q || String(u.displayName || '').toLowerCase().includes(q)).slice(0, 50);
  const locked = ['locked', 'drawn'].includes(PA.camp.status);
  document.getElementById('uList').innerHTML = `<table><tr><th>LINE 名稱</th><th class="num">張數</th><th>第一次登錄</th><th></th></tr>${list.map((u) => `<tr class="${u.blacklisted ? 'bad' : ''}"><td>${paEsc(u.displayName)}</td><td class="num">${u.ticketCount || 0}</td><td class="note">${paTpDT(paMs(u.firstSeenAt)).replace('T', ' ')}</td>
    <td><button class="btn small ${u.blacklisted ? '' : 'red'}" ${locked ? 'disabled' : ''} onclick="paBlack('${paEsc(u.userId)}',${!u.blacklisted})">${u.blacklisted ? '移出黑名單' : '加入黑名單'}</button></td></tr>`).join('') || '<tr><td colspan="4" class="note">找不到</td></tr>'}</table>`;
}
async function paBlack(uid, on) {
  const u = PA._users.find((x) => x.userId === uid);
  if (!(await uiConfirm(`${on ? '把' : '將'}「${u ? u.displayName : uid}」${on ? '加入黑名單？他的摸彩券會全部無效' : '移出黑名單？'}`))) return;
  await paCall('promoSetBlacklist', { campaignId: PA.cid, userId: uid, on }, '✅ 已更新');
  paGo('people');
}
async function paTickets(valid) {
  const nos = document.getElementById('tNos').value.split(/[^0-9]+/).filter(Boolean).map(Number);
  if (!nos.length) { paToast('請輸入券號'); return; }
  const r = await paCall('promoSetTicketValid', { campaignId: PA.cid, ticketNos: nos, valid, reason: document.getElementById('tWhy').value }, '');
  paToast(`✅ 已更新 ${r.changed} 張`);
}

// ===== 每日對帳與成效 =====
// 2026-12-06 使用者：不統計單筆滿 $200 筆數、不記籤數、不記發卡數 → 店員不用填，只看每日營業＋系統登錄張數
async function paDaily(body) {
  const c = PA.camp, store = c.storeName;
  const start = paTpDate(paMs(c.startAt)), end = paTpDate(Math.min(Date.now(), paMs(c.endAt)));
  const days = []; for (let d = start; d <= end; d = paAddDay(d, 1)) days.push(d);
  const [ts, sales] = await Promise.all([paQ('promo_tickets').get(), paSales(store, paAddDay(start, -28), end)]);
  const reg = {}; ts.docs.forEach((d) => { const t = d.data(); const k = paTpDate(paMs(t.createdAt)); reg[k] = (reg[k] || 0) + 1; });
  let total = 0;
  const rows = days.map((d) => {
    const s = sales[d] || {}; total += reg[d] || 0;
    return `<tr><td>${d.slice(5)}</td><td class="num">${s.sales != null ? Number(s.sales).toLocaleString() : '—'}</td><td class="num">${s.customers ?? '—'}</td><td class="num">${reg[d] || 0}</td></tr>`;
  }).reverse().join('');
  body.innerHTML = `
    <div class="card"><h3>每日數字</h3><div class="note">營業額、來客數用〔每日營業〕的數字；登錄＝客人用 LINE 登錄的摸彩券張數，目前共 ${total} 張。</div>
      <div style="overflow-x:auto"><table><tr><th>日期</th><th class="num">營業額</th><th class="num">來客</th><th class="num">登錄</th></tr>${rows}</table></div></div>
    <div class="card"><h3>成效（跟活動前 4 週比）</h3><div id="dEffect" class="note">計算中…</div></div>`;
  paEffect(start, end);
}
function paAddDay(d, n) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
async function paSales(store, from, to) {
  const s = await window.db.collection('stores').doc(store).collection('dailySales').where(firebase.firestore.FieldPath.documentId(), '>=', from).where(firebase.firestore.FieldPath.documentId(), '<=', to).get().catch(() => null);
  const out = {}; if (s) s.docs.forEach((d) => { out[d.id] = d.data(); }); return out;
}
async function paEffect(start, end) {
  const before0 = paAddDay(start, -28), before1 = paAddDay(start, -1);
  const stores = [PA.camp.storeName].concat(PA.camp.storeName === '聯鑫' ? [] : ['聯鑫']);   // 錦花沒有每日營業資料，對照組只放聯鑫
  const line = async (st) => {
    const s = await paSales(st, before0, end);
    const agg = (a, b) => { let sales = 0, cust = 0, n = 0; Object.entries(s).forEach(([d, x]) => { if (d >= a && d <= b && x.sales != null && +x.customers > 0) { sales += +x.sales; cust += +x.customers; n++; } }); return { sales, cust, n }; };
    const A = agg(before0, before1), B = agg(start, end);
    const tk = (x) => x.cust ? Math.round(x.sales / x.cust) : null, pd = (x, k) => x.n ? Math.round(x[k] / x.n) : null;
    const pct = (a, b) => (a && b ? ((b / a - 1) * 100).toFixed(1) + '%' : '—');
    return `<tr><td><b>${st}</b>${st === PA.camp.storeName ? '' : '（對照）'}</td><td class="num">${tk(A) ?? '—'} → ${tk(B) ?? '—'}</td><td class="num">${pct(tk(A), tk(B))}</td>
      <td class="num">${pd(A, 'cust') ?? '—'} → ${pd(B, 'cust') ?? '—'}</td><td class="num">${pct(pd(A, 'cust'), pd(B, 'cust'))}</td>
      <td class="num">${pd(A, 'sales') != null ? pd(A, 'sales').toLocaleString() : '—'} → ${pd(B, 'sales') != null ? pd(B, 'sales').toLocaleString() : '—'}</td><td class="num">${pct(pd(A, 'sales'), pd(B, 'sales'))}</td></tr>`;
  };
  const rowsHtml = (await Promise.all(stores.map(line))).join('');
  document.getElementById('dEffect').innerHTML = `<div style="overflow-x:auto"><table><tr><th>門市</th><th class="num">客單價</th><th class="num">變化</th><th class="num">每天來客</th><th class="num">變化</th><th class="num">每天營業額</th><th class="num">變化</th></tr>${rowsHtml}</table></div>
    <div style="margin-top:6px;">箭頭左邊＝活動前 4 週，右邊＝活動期間。年底本來就會變，${PA.camp.storeName}比聯鑫多變的部分才比較像活動的效果。</div>`;
}

// ===== 開獎 =====
async function paDraw(body) {
  await paReloadCamp();
  const c = PA.camp, ended = Date.now() > paMs(c.endAt);
  const dr = ['locked', 'drawn'].includes(c.status) ? (await window.db.collection('promo_draws').doc(PA.cid).get()).data() : null;
  let html = '';
  const step = (n, title, on) => `<div class="card" style="${on ? '' : 'opacity:.55'}"><h3>${n}. ${title}</h3>`;
  // 1 鎖定
  html += step(1, '鎖定名單', c.status === 'active' && ended);
  if (c.status === 'draft' || (c.status === 'active' && !ended)) html += `<div class="note">${paTpDT(paMs(c.endAt)).replace('T', ' ')} 登錄截止後才能鎖定。鎖定前先到〔參加者〕把確認作弊的摸彩券標為無效。</div>`;
  else if (c.status === 'active') html += `<div class="note">鎖定後不能再標記無效、不能再追加摸彩獎。</div>${PA.owner ? '<button class="btn red" onclick="paLock()">鎖定名單</button>' : ''}`;
  else html += `<div class="ok">已鎖定：${dr.totalTickets} 張摸彩券、${dr.participants} 人參加</div>`;
  html += '</div>';
  // 2 公告雜湊
  html += step(2, '活動網頁自動公告（不用貼群組）', !!dr);
  if (dr) {
    html += `<div class="ok">活動首頁已自動顯示「參加名單已封存」：${dr.totalTickets} 張摸彩券、封存編號 <b class="mono">${dr.listHash.slice(0, 8)}</b></div>
      <div class="row"><button class="btn small" onclick="paDownloadList()">下載公開名單（券號｜參加者代號）</button></div>
      <div class="note">完整編號（雜湊值）：<span class="mono">${dr.listHash}</span><br>公開名單沒有任何個資，有人質疑時可以貼出來讓他重算。</div>`;
  }
  html += '</div>';
  // 3 抽獎
  html += step(3, '抽獎', c.status === 'locked');
  if (c.status === 'locked' && PA.owner) html += `<div class="note">${c.drawDateText} 中午 12:00 那一期 BINGO BINGO 開出後，到台彩官網把<b>期別＋20 個號碼</b>由小到大輸入（例：BINGO 115071234 01 05 …）。只能按一次，不可以換別期。</div>
      <div class="row"><input type="text" id="seed" placeholder="BINGO 期別 20 個號碼…" style="flex:1;padding:9px;border:1.5px solid var(--border);border-radius:10px;"></div><button class="btn red" onclick="paRun()">開獎</button>`;
  else if (c.status === 'drawn') html += `<div class="ok">已開獎・種子：${paEsc(dr.seedText)}</div>${dr.undrawn ? `<div class="alert">摸彩券比獎項少，未開出 ${dr.undrawn} 份</div>` : ''}`;
  else if (c.status === 'locked') html += '<div class="note">等加盟主開獎</div>';
  html += '</div>';
  // 4 公告與名冊
  if (c.status === 'drawn') {
    const ws = (await paQ('promo_wins').get()).docs.map((d) => d.data()).sort((a, b) => a.i - b.i);
    PA._wins = ws; PA._draw = dr;
    const ann = paAnnouncement(c, dr, ws);
    html += `<div class="card"><h3>4. 公告得獎名單</h3><textarea id="tAnn" readonly>${paEsc(ann)}</textarea>
      <div class="row"><button class="btn red small" onclick="paShow()">🎬 播放開獎動畫</button><button class="btn small" onclick="paListImage()">🖼️ 得獎名單圖片</button><button class="btn small" onclick="paCopy('tAnn')">複製公告</button><button class="btn small" onclick="paVerify()">重算驗證</button></div>
      <div class="note">動畫只顯示遮罩名，可以重播（不會重抽）；要錄影就先開手機螢幕錄影再按。</div>
      <div class="note">貼到群組後，照下表的 LINE 名稱手動 @ 在群組裡的得獎者。群組有人打「查中獎」，機器人也會回這份名單。</div>
      <div class="row"><button class="btn small" onclick="paWinnerPhones()">📞 顯示中獎者電話</button><span class="note">只顯示自願留電話的中獎者，用來打電話通知領獎；請勿另外抄寫或外傳。</span></div>
      <table><tr><th>獎項</th><th class="num">券號</th><th>LINE 名稱（只有後台看得到）</th><th>公告名稱</th><th>電話</th><th>已通知</th></tr>${ws.map((w) => `<tr><td>${paEsc(w.prizeName)}</td><td class="num">${paNo(w.ticketNo)}</td><td><b>${paEsc(w.displayName || '（已刪除）')}</b></td><td>${paEsc(w.masked || '（已刪除）')}</td><td class="pa-phone" data-i="${w.i}"></td><td style="white-space:nowrap;"><label style="display:inline-flex;align-items:center;gap:4px;min-height:36px;"><input type="checkbox" style="width:22px;height:22px;" ${w.notifiedAt ? 'checked' : ''} onchange="paNotified(${w.i}, this)"><span class="note pa-ntf" data-i="${w.i}">${paNtfText(w)}</span></label></td></tr>`).join('')}</table>
      <div class="note" id="paNtfCount">已通知 ${ws.filter((w) => w.notifiedAt).length} / ${ws.length} 位</div></div>
    <div class="card"><h3>5. 列印</h3><div class="row">
      <button class="btn" onclick="paPrint(false)">店內公告名單（遮罩）</button>
      <button class="btn" onclick="paPrint(true)">店員核對名冊（完整名稱＋打勾欄）</button>
      <button class="btn" onclick="paResultQr()">查詢中獎 QR</button>
      <button class="btn" onclick="paCsv()">得獎名單 CSV</button></div>
      <div class="note">店員核對名冊有完整 LINE 名稱，放櫃台內、不要貼出來；${paShortDate(paMs(c.claimDeadline))} 領獎截止後 30 天碎掉。</div></div>
    <div class="card"><h3>6. 未領提醒（開獎一週後）</h3><div class="note">照店員核對名冊，把已經打勾的券號刪掉再貼到群組。</div>
      <textarea id="tRemind" readonly style="min-height:100px">${paEsc(`【${c.storeName}門市 ${c.name}】\n還有得獎者未領獎（券號 ${ws.map((w) => paNo(w.ticketNo)).join('、')}），\n請於 ${paShortDate(paMs(c.claimDeadline))} 前到${c.storeName}門市報 LINE 名稱領獎，逾期視同放棄。`)}</textarea>
      <div class="row"><button class="btn small" onclick="paCopy('tRemind')">複製</button></div></div>`;
  }
  body.innerHTML = html;
}
function paAnnouncement(c, dr, ws) {
  const link = PA.settings.liffId ? `\n查詢是否中獎：https://liff.line.me/${PA.settings.liffId}?p=result` : '';
  return `【${c.storeName}門市 ${c.name} 摸彩獎得獎名單】\n本次共 ${dr.totalTickets} 張摸彩券參加（名單封存編號 ${dr.listHash.slice(0, 8)}）\n開獎種子：${dr.seedText}\n` +
    ws.map((w) => `${w.prizeName}｜券號 ${paNo(w.ticketNo)}｜${w.masked || '（已刪除）'}`).join('\n') +
    `\n請於 ${paShortDate(paMs(c.claimDeadline))} 前到${c.storeName}門市報 LINE 名稱領獎${link}`;
}
async function paLock() {
  if (!(await uiConfirm('鎖定後不能再標記無效、不能追加摸彩獎。確定鎖定名單？'))) return;
  const r = await paCall('promoLockDraw', { campaignId: PA.cid }, '✅ 已鎖定');
  if (r) paGo('draw');
}
async function paRun() {
  const seed = document.getElementById('seed').value.trim();
  if (!seed) { paToast('請輸入開獎號碼'); return; }
  if (!(await uiConfirm(`用這組號碼開獎？只能按一次。\n\n${seed}`))) return;
  const r = await paCall('promoRunDraw', { campaignId: PA.cid, seedText: seed }, '🎉 開獎完成');
  if (r) { await paGo('draw'); if (PA._wins && PA._wins.length) paShow(); }
}
// ===== 開獎動畫（12/24 使用者：要螢幕錄影；名字一律用遮罩名，不出現完整 LINE 名稱）=====
// 1 號→最後一號依序：券號滾動 → 停在得主券號＋遮罩名 → 名單累加。可重播，不會重抽。
function paShow() {
  const ws = PA._wins || [], dr = PA._draw || {}, c = PA.camp || {};
  if (!ws.length) { paToast('還沒有得獎名單'); return; }
  const old = document.getElementById('paShow'); if (old) old.remove();
  const total = dr.totalTickets || 0;
  const el = document.createElement('div');
  el.id = 'paShow';
  el.style.cssText = 'position:fixed;inset:0;z-index:200;background:radial-gradient(circle at 50% 20%,#b91c1c,#450a0a);color:#fff;display:flex;flex-direction:column;align-items:center;padding:18px 14px;overflow:hidden;box-sizing:border-box;';
  el.innerHTML = `<button id="psX" style="position:absolute;top:10px;right:12px;background:rgba(255,255,255,.15);color:#fff;border:0;border-radius:99px;padding:6px 12px;font-size:14px;">✕ 關閉</button>
    <div style="font-size:15px;opacity:.85;margin-top:4px;">🎄 ${paEsc(c.storeName || '')}門市 ${paEsc(c.name || '')}</div>
    <div style="font-size:24px;font-weight:900;margin:4px 0 2px;">摸彩獎開獎</div>
    <div style="font-size:12px;opacity:.75;text-align:center;max-width:520px;word-break:break-all;">共 ${total} 張摸彩券・封存編號 ${paEsc(String(dr.listHash || '').slice(0, 8))}<br>開獎號碼：${paEsc(dr.seedText || '')}</div>
    <div style="box-sizing:border-box;margin:16px 0 10px;width:100%;max-width:520px;background:rgba(255,255,255,.1);border:2px solid #fbbf24;border-radius:18px;padding:16px 12px;text-align:center;min-height:150px;">
      <div id="psPrize" style="font-size:20px;font-weight:800;color:#fde68a;">準備開獎…</div>
      <div id="psNo" style="font-size:54px;font-weight:900;font-family:monospace;letter-spacing:4px;margin-top:6px;">----</div>
      <div id="psName" style="font-size:24px;font-weight:800;min-height:32px;"></div>
    </div>
    <div id="psList" style="width:100%;max-width:520px;flex:1;overflow-y:auto;font-size:14px;line-height:1.8;"></div>`;
  document.body.appendChild(el);
  let stop = false;
  el.querySelector('#psX').onclick = () => { stop = true; el.remove(); };
  const $ = (id) => el.querySelector('#' + id);
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  (async () => {
    await wait(1000);
    // 12/24 使用者：同樣的禮物一次抽出多個號碼 → 連續、名稱相同（去掉「N 號｜」）的獎合成一輪
    const gift = (w) => String(w.prizeName || '').replace(/^\s*\d+\s*號\s*[｜|]\s*/, '');
    const groups = [];
    ws.forEach((w) => { const g = groups[groups.length - 1]; if (g && gift(g[0]) === gift(w)) g.push(w); else groups.push([w]); });
    const no = (w) => String(w.prizeName || '').match(/^\s*(\d+)/);
    for (let k = 0; k < groups.length && !stop; k++) {
      const grp = groups[k], n = grp.length;
      const a = no(grp[0]), b = no(grp[n - 1]);
      $('psPrize').textContent = '🎁 ' + (n > 1 && a && b ? `${a[1]}～${b[1]} 號｜${gift(grp[0])}（${n} 份）` : grp[0].prizeName);
      $('psName').textContent = '';
      const fs = n === 1 ? 54 : n <= 2 ? 40 : n <= 4 ? 32 : 26;
      const cols = n === 1 ? 1 : n <= 4 ? 2 : 3;
      $('psNo').innerHTML = `<div style="display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:6px 10px;">` +
        grp.map((_, j) => `<div><div class="psN" style="font-size:${fs}px;">----</div><div class="psM" style="font-size:${n === 1 ? 24 : 15}px;font-family:inherit;letter-spacing:0;min-height:20px;"></div></div>`).join('') + '</div>';
      const ns = [...$('psNo').querySelectorAll('.psN')], ms = [...$('psNo').querySelectorAll('.psM')];
      $('psNo').style.color = '#fff';
      const t0 = Date.now(), dur = k < 3 ? 1600 : 1000;
      while (Date.now() - t0 < dur && !stop) { ns.forEach((x) => { x.textContent = paNo(1 + Math.floor(Math.random() * Math.max(total, 1))); }); await wait(50 + (Date.now() - t0) / dur * 90); }
      if (stop) return;
      $('psNo').style.color = '#fde68a';
      grp.forEach((w, j) => { ns[j].textContent = paNo(w.ticketNo); ms[j].textContent = w.masked || ''; });
      grp.slice().reverse().forEach((w) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;flex-wrap:wrap;justify-content:space-between;column-gap:8px;border-bottom:1px dashed rgba(255,255,255,.25);';
        row.innerHTML = `<span>${paEsc(w.prizeName)}</span><span style="white-space:nowrap;">券號 ${paNo(w.ticketNo)}｜${paEsc(w.masked || '')}</span>`;
        $('psList').prepend(row);
      });
      await wait(k < 3 ? 1800 : 1400 + n * 150);
    }
    if (!stop) { $('psPrize').textContent = '🎉 全部開獎完成'; $('psNo').textContent = '恭喜'; $('psName').textContent = '請於領獎期限內到門市報 LINE 名稱領獎'; const b = document.createElement('button'); b.textContent = '🖼️ 得獎名單圖片'; b.style.cssText = 'margin-top:10px;background:#fbbf24;color:#450a0a;border:0;border-radius:99px;padding:10px 20px;font-size:16px;font-weight:800;'; b.onclick = paListImage; $('psName').after(b); }
  })();
}

function paDownloadList() {
  window.db.collection('promo_draws').doc(PA.cid).get().then((s) => {
    const d = s.data();
    const blob = new Blob([`# ${PA.camp.storeName}門市 ${PA.camp.name} 公開名單：券號|參加者代號（同一人同一個代號）\n# SHA256（不含這兩行註解）= ${d.listHash}\n` + d.listText], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${PA.cid}-名單.txt`; a.click();
  });
}
// 瀏覽器重算：跟 functions/promo-draw.js 同一套演算法，結果要一模一樣
async function paSha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
async function paVerify() {
  const d = PA._draw;
  if (await paSha(d.listText) !== d.listHash) { paToast('❌ 名單雜湊值對不上'); return; }
  const entries = d.listText.split('\n').filter(Boolean).map((l) => { const [n, p] = l.split('|'); return { n: +n, p }; });
  const seed = d.seedText.normalize('NFKC').trim().replace(/\s+/g, ' ');
  const used = new Set(), won = {}, out = []; let i = 0;
  for (const prize of d.prizePlan) for (let k = 0; k < prize.count; k++) {
    let pool = entries.filter((e) => !used.has(e.n) && (won[e.p] || 0) < (d.perUserWinLimit || 1));
    if (!pool.length) pool = entries.filter((e) => !used.has(e.n));
    if (!pool.length) continue;
    const h = await paSha(seed + ':' + i);
    const e = pool[Number(BigInt('0x' + h) % BigInt(pool.length))];
    out.push(e.n); used.add(e.n); won[e.p] = (won[e.p] || 0) + 1; i++;
  }
  const same = out.length === PA._wins.length && out.every((n, k) => n === PA._wins[k].ticketNo);
  paToast(same ? '✅ 重算結果與開獎結果完全相同' : '❌ 重算結果不同，請聯絡開發者');
}
function paPrint(staff) {
  const c = PA.camp, ws = PA._wins;
  const w = window.open('', '_blank');
  const rows = ws.map((x) => staff
    ? `<tr><td>${paEsc(x.prizeName)}</td><td>${paNo(x.ticketNo)}</td><td>${paEsc(x.displayName || '（已刪除）')}</td><td style="width:22mm"></td><td style="width:30mm"></td></tr>`
    : `<tr><td>${paEsc(x.prizeName)}</td><td>${paNo(x.ticketNo)}</td><td>${paEsc(x.masked || '（已刪除）')}</td></tr>`).join('');
  w.document.write(`<!doctype html><html lang="zh-TW"><head><meta charset="utf-8"><title>${staff ? '店員核對名冊' : '得獎名單'}</title><style>
    @page{size:A4 portrait;margin:14mm;}body{font-family:"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif;color:#000;}
    h1{font-size:${staff ? 20 : 30}px;text-align:center;margin:0 0 6px;}p{text-align:center;font-size:${staff ? 13 : 18}px;margin:4px 0 12px;}
    table{width:100%;border-collapse:collapse;font-size:${staff ? 14 : (ws.length > 40 ? 15 : 19)}px;}th,td{border:1px solid #444;padding:${staff ? 5 : 6}px 8px;}th{background:#eee;}
  </style></head><body>
    <h1>${staff ? '🔒 店員核對名冊（勿張貼）' : `🎄 ${paEsc(c.storeName)}門市 ${paEsc(c.name)} 得獎名單`}</h1>
    <p>${staff ? `客人報 LINE 名稱 → 對名冊 → 請客人打開 LINE「主頁→自己的頭像」核對 → 給獎並打勾。${paShortDate(paMs(c.claimDeadline))} 截止，截止後 30 天碎掉。` : `請於 <b>${paShortDate(paMs(c.claimDeadline))}</b> 前到${paEsc(c.storeName)}門市，跟店員說你的 LINE 名稱領獎`}</p>
    <table><tr>${staff ? '<th>獎項</th><th>券號</th><th>LINE 名稱</th><th>已領 ✓</th><th>領獎日期</th>' : '<th>獎項</th><th>券號</th><th>得獎者</th>'}</tr>${rows}</table>
    <script>window.onload=function(){window.print();}<\/script></body></html>`);
  w.document.close();
}
// 得獎名單圖片（12/24 使用者：手機直接產圖、下載列印）。A4 直式 1240×1754，只用遮罩名
function paListImage() {
  const c = PA.camp, ws = PA._wins || [], dr = PA._draw || {};
  if (!ws.length) { paToast('還沒有得獎名單'); return; }
  const W = 1240, H = 1754, M = 70, F = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#b91c1c'; g.fillRect(0, 0, W, 190);
  g.fillStyle = '#fff'; g.textAlign = 'center';
  g.font = `900 58px ${F}`; g.fillText(`🎄 ${c.storeName}門市 ${c.name}`, W / 2, 95);
  g.font = `800 40px ${F}`; g.fillText('摸彩獎得獎名單', W / 2, 160);
  g.fillStyle = '#111'; g.font = `700 28px ${F}`;
  g.fillText(`請於 ${paShortDate(paMs(c.claimDeadline))} 前到${c.storeName}門市，跟店員說你的 LINE 名稱領獎`, W / 2, 245);
  g.fillStyle = '#555'; g.font = `400 20px ${F}`;
  g.fillText(`共 ${dr.totalTickets || 0} 張摸彩券・封存編號 ${String(dr.listHash || '').slice(0, 8)}`, W / 2, 285);
  g.fillText(`開獎號碼 ${String(dr.seedText || '').slice(0, 100)}`, W / 2, 315);
  const top = 345, rowH = Math.min(46, Math.floor((H - top - 60) / (ws.length + 1)));
  const col = [M, M + 640, M + 820, W - M];
  const fs = Math.round(rowH * 0.55);
  for (let k = 0; k <= ws.length; k++) {
    const y = top + k * rowH;
    if (k === 0) { g.fillStyle = '#fde68a'; g.fillRect(M, y, W - 2 * M, rowH); }
    else if (k % 2 === 0) { g.fillStyle = '#f8fafc'; g.fillRect(M, y, W - 2 * M, rowH); }
    g.strokeStyle = '#94a3b8'; g.lineWidth = 1; g.strokeRect(M, y, W - 2 * M, rowH);
    const cells = k === 0 ? ['獎項', '券號', '得獎者'] : [ws[k - 1].prizeName, paNo(ws[k - 1].ticketNo), ws[k - 1].masked || '（已刪除）'];
    g.fillStyle = '#111'; g.font = `${k === 0 ? 800 : 500} ${fs}px ${F}`; g.textAlign = 'left';
    cells.forEach((t, j) => {
      let s2 = String(t); const maxW = col[j + 1] - col[j] - 24;
      while (g.measureText(s2).width > maxW && s2.length > 1) s2 = s2.slice(0, -1);
      if (s2 !== String(t)) s2 = s2.slice(0, -1) + '…';
      g.fillText(s2, col[j] + 12, y + rowH * 0.68);
    });
  }
  const url = cv.toDataURL('image/png');
  const name = `${c.storeName}${c.name}-得獎名單.png`;
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:210;background:rgba(15,23,42,.92);display:flex;flex-direction:column;align-items:center;gap:10px;padding:14px;overflow:auto;box-sizing:border-box;';
  box.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
      <a class="btn red" href="${url}" download="${paEsc(name)}">⬇️ 下載圖片</a>
      <button class="btn" id="liX">✕ 關閉</button></div>
    <div style="color:#e2e8f0;font-size:13px;">iPhone：長按圖片 →「加入照片」，再從照片列印</div>
    <img src="${url}" alt="得獎名單" style="width:100%;max-width:620px;background:#fff;border-radius:6px;">`;
  document.body.appendChild(box);
  box.querySelector('#liX').onclick = () => box.remove();
}
async function paResultQr() {
  if (!PA.settings.liffId) { paToast('請先在〔活動設定〕填 LIFF ID'); return; }
  await paLoadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js');
  const url = `https://liff.line.me/${PA.settings.liffId}?p=result`;
  const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
  const n = qr.getModuleCount(), cell = 16, pad = 4 * cell, size = n * cell + pad * 2;
  const cv = document.createElement('canvas'); cv.width = size; cv.height = size + 120;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect(pad + c * cell, pad + r * cell, cell, cell);
  g.font = '900 54px "PingFang TC","Noto Sans TC",sans-serif'; g.textAlign = 'center'; g.fillText('🎄 用 LINE 掃，查詢是否中獎', size / 2, size + 60);
  const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = '查詢中獎QR.png'; a.click();
}
// 中獎者電話（2026-12-06）：按了才向後端拿（promoWinnerPhones，開獎後、只給中獎者），不存在頁面以外的地方
async function paWinnerPhones() {
  const r = await paCall('promoWinnerPhones', { campaignId: PA.cid }, '');
  const byI = {}; (r.phones || []).forEach((x) => { byI[x.i] = x.phone; });
  document.querySelectorAll('.pa-phone').forEach((td) => { const p = byI[td.dataset.i]; td.innerHTML = p ? `<a href="tel:${paEsc(p)}">${paEsc(p)}</a>` : '<span class="note">沒留</span>'; });
  paToast(`${(r.phones || []).length} 位中獎者有留電話`);
}
// 電話通知打勾（12/24）：存在 promo_wins.notifiedAt／notifiedByName（promoMarkNotified）
function paNtfText(w) {
  if (!w.notifiedAt) return '';
  const t = paMs(w.notifiedAt) || Date.now(), d = new Date(t + 8 * 3600000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}${w.notifiedByName ? ' ' + paEsc(w.notifiedByName) : ''}`;
}
async function paNotified(i, box) {
  const done = box.checked;
  box.disabled = true;
  let r = null;
  try { r = await paCall('promoMarkNotified', { campaignId: PA.cid, i, done }, done ? '✅ 已記錄通知' : '已取消'); } catch (e) { r = null; }
  box.disabled = false;
  if (!r) { box.checked = !done; return; }
  const w = (PA._wins || []).find((x) => x.i === i);
  if (w) { if (done) { w.notifiedAt = Date.now(); w.notifiedByName = '剛剛'; } else { delete w.notifiedAt; delete w.notifiedByName; } }
  const sp = document.querySelector(`.pa-ntf[data-i="${i}"]`); if (sp && w) sp.innerHTML = done ? '剛剛' : '';
  const c = document.getElementById('paNtfCount'); if (c) c.textContent = `已通知 ${(PA._wins || []).filter((x) => x.notifiedAt).length} / ${(PA._wins || []).length} 位`;
}
function paCsv() {
  const lines = [['獎項', '券號', 'LINE名稱', '公告名稱']].concat(PA._wins.map((w) => [w.prizeName, paNo(w.ticketNo), w.displayName || '（已刪除）', w.masked || '（已刪除）']));
  const csv = '﻿' + lines.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `${PA.cid}-得獎名單.csv`; a.click();
}

// ===== 立即獎（櫃台固定 QR，籤池制；functions/promo.js promoInstant*）=====
async function paInstant(body) {
  await paFn('promoInstantRelease')({ campaignId: PA.cid }).catch(() => {});   // 逾時沒確認的先放回籤池
  await paReloadCamp();
  const inst = PA.camp.instant || { enabled: false, levels: [{ name: '一獎', count: 5 }, { name: '二獎', count: 20 }, { name: '三獎', count: 200 }], left: [], claimMinutes: 10, cooldownMinutes: 0 };
  const ds = (await paQ('promo_instant_draws').get()).docs.map((d) => d.data());
  const today = paTpDate(Date.now()), now = Date.now();
  const st = (x) => (x.status === 'pending' && paMs(x.expiresAt) < now ? 'expired' : x.status);
  const byLv = inst.levels.map(() => ({ claimed: 0, pending: 0 }));
  ds.forEach((x) => { const k = st(x); if (byLv[x.level] && k !== 'expired') byLv[x.level][k]++; });
  const days = {};
  ds.forEach((x) => { const d = days[x.date] = days[x.date] || { all: 0, claimed: 0, expired: 0 }; d.all++; if (st(x) === 'claimed') d.claimed++; if (st(x) === 'expired') d.expired++; });
  const t = days[today] || { all: 0, claimed: 0, expired: 0 };
  const totalLeft = (inst.left || []).reduce((a, b) => a + b, 0);
  const recent = ds.filter((x) => x.date === today).sort((a, b) => paMs(b.createdAt) - paMs(a.createdAt)).slice(0, 30);
  const SL = { claimed: '<span class="badge on">已領獎</span>', pending: '<span class="badge">還沒滑領獎</span>', expired: '<span class="badge off">過期放回</span>' };
  body.innerHTML = `
    <div class="stats">
      <div class="stat"><small>今天抽了</small><b>${t.all}</b> 次</div>
      <div class="stat"><small>今天已領獎</small><b>${t.claimed}</b> 份</div>
      <div class="stat"><small>今天過期放回</small><b>${t.expired}</b> 次</div>
      <div class="stat"><small>籤池還剩</small><b>${inst.left && inst.left.length ? totalLeft : '—'}</b> 份</div>
    </div>
    <div class="card" style="margin-top:12px;"><h3>各等級</h3>
      <table><tr><th>等級</th><th class="num">總份數</th><th class="num">已領獎</th><th class="num">還沒滑</th><th class="num">還剩</th></tr>
      ${inst.levels.map((l, k) => `<tr><td>${paEsc(l.name)}</td><td class="num">${l.count}</td><td class="num">${byLv[k].claimed}</td><td class="num">${byLv[k].pending}</td><td class="num">${inst.left && inst.left.length ? inst.left[k] : l.count}</td></tr>`).join('')}</table>
      <div class="note">機率跟抽獎箱一樣：某一等剩越多，越容易抽到；全部抽完，客人掃碼會看到「立即獎已經送完了」。</div></div>
    <div class="card"><h3>今天的抽獎紀錄</h3>
      <table><tr><th>時間</th><th>LINE 名稱</th><th>抽中</th><th>狀態</th></tr>${recent.map((x) => `<tr><td>${paTpDT(paMs(x.createdAt)).slice(11)}</td><td>${paEsc(x.displayName)}</td><td>${paEsc(x.prizeName)}</td><td>${SL[st(x)]}</td></tr>`).join('') || '<tr><td colspan="4" class="note">今天還沒有人抽</td></tr>'}</table></div>
    <div class="card"><h3>每天</h3><div class="note">「已領獎」應該跟滿 $200 筆數差不多；過期放回很多次＝可能有人在店外掃。</div>
      <table><tr><th>日期</th><th class="num">抽</th><th class="num">已領獎</th><th class="num">過期放回</th></tr>${Object.keys(days).sort().reverse().map((d) => `<tr><td>${d.slice(5)}</td><td class="num">${days[d].all}</td><td class="num">${days[d].claimed}</td><td class="num">${days[d].expired}</td></tr>`).join('') || '<tr><td colspan="4" class="note">還沒有紀錄</td></tr>'}</table></div>
    ${PA.owner ? `<div class="card"><h3>設定</h3>
      <div class="row"><label><input type="checkbox" id="iOn" ${inst.enabled ? 'checked' : ''}> 開放立即抽</label></div>
      <table id="iLv"><tr><th>等級名稱</th><th class="num">份數</th><th></th></tr>${inst.levels.map((l) => paInstRow(l)).join('')}</table>
      <div class="row"><button class="btn small" onclick="document.getElementById('iLv').insertAdjacentHTML('beforeend',paInstRow({name:'',count:1}))">＋ 加一個等級</button></div>
      <div class="row"><label>抽中後幾分鐘內要領獎</label><input type="number" id="iClaim" min="1" max="120" value="${inst.claimMinutes || 10}"></div>
      <div class="row"><label>同一帳號幾分鐘抽一次</label><input type="number" id="iCool" min="0" max="120" value="${inst.cooldownMinutes || 0}"><span class="note">0＝不限制（有沒領的要先領完才能再抽）</span></div>
      <div class="row"><button class="btn red" onclick="paSaveInstant()">儲存</button></div>
      <div class="note">已經抽出去的份數不能減；某一等抽出過就不能改名或刪除，只能改份數。</div></div>` : ''}
    <div class="card"><h3>櫃台 QR</h3><div class="note">印出來貼在櫃台。網址固定不變；拍回家掃也沒用，抽中要在 ${inst.claimMinutes || 10} 分鐘內滑動領獎，沒領就放回籤池。</div>
      <button class="btn" onclick="paInstantQr()">下載櫃台 QR</button></div>`;
}
function paInstRow(l) {
  return `<tr><td><input type="text" class="il-name" value="${paEsc(l.name)}" style="width:100%;padding:7px;border:1.5px solid var(--border);border-radius:8px;"></td>
    <td class="num"><input type="number" class="il-count" min="0" value="${l.count}" style="width:90px;padding:7px;border:1.5px solid var(--border);border-radius:8px;text-align:right;"></td>
    <td><button class="btn small" onclick="this.closest('tr').remove()">刪除</button></td></tr>`;
}
async function paSaveInstant() {
  const levels = [...document.querySelectorAll('#iLv tr')].slice(1).map((tr) => ({ name: tr.querySelector('.il-name').value.trim(), count: Number(tr.querySelector('.il-count').value) }));
  await paCall('promoSaveInstant', { campaignId: PA.cid, enabled: document.getElementById('iOn').checked, levels,
    claimMinutes: Number(document.getElementById('iClaim').value), cooldownMinutes: Number(document.getElementById('iCool').value) }, '✅ 已儲存');
  paGo('instant');
}
async function paInstantQr() {
  if (!PA.settings.liffId) { paToast('請先在〔活動設定〕填 LIFF ID'); return; }
  await paLoadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js');
  const url = `https://liff.line.me/${PA.settings.liffId}?p=draw` + (PA.cid !== PA.settings.campaignId ? `&cid=${PA.cid}` : '');
  const qr = window.qrcode(0, 'M'); qr.addData(url); qr.make();
  const n = qr.getModuleCount(), cell = 18, pad = 4 * cell, size = n * cell + pad * 2;
  const cv = document.createElement('canvas'); cv.width = size; cv.height = size + 230;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
  g.fillStyle = '#b91c1c'; g.textAlign = 'center'; g.font = '900 64px "PingFang TC","Noto Sans TC",sans-serif'; g.fillText('🎄 結帳滿 $200 立即抽', size / 2, 90);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect(pad + c * cell, 120 + pad + r * cell, cell, cell);
  g.font = '700 44px "PingFang TC","Noto Sans TC",sans-serif'; g.fillText('用 LINE 掃，在店員面前抽', size / 2, size + 190);
  const a = document.createElement('a'); a.href = cv.toDataURL('image/png'); a.download = '立即抽櫃台QR' + (PA.cid !== PA.settings.campaignId ? '_' + PA.cid : '') + '.png'; a.click();
}
