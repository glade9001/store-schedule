// 開運福袋 後台（2026-12-25）——luckybag-admin.html 載入。讀寫一律走雲端函式 promoBagAdmin（functions/promo-bag.js）
const LB = { user: null, owner: false, lead: false, d: null, tab: 'todo', q: '', cid: '', busy: false };
const lbEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lbMoney = (n) => '$' + Number(n || 0).toLocaleString('en-US');
const lbTime = (ms) => { if (!ms) return ''; const d = new Date(ms + 8 * 3600000); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const lbErr = (e) => String((e && e.message) || e || '發生錯誤').replace(/^(FirebaseError|Error):\s*/, '');
const LB_ST = { reserved: '已預訂', waitlist: '候補', paid: '已結帳', cancelled: '已取消', released: '已釋出', forfeited: '已放棄', unavailable: '缺貨取消' };
const LB_CAMP = { open: '開放預訂', closed: '停止預訂', released: '已釋出' };
function lbToast(m) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), 3200); }
async function lbApi(action, data) { return (await firebase.app().functions('asia-east1').httpsCallable('promoBagAdmin')({ action, ...(LB.cid ? { campaignId: LB.cid } : {}), ...data })).data; }

(async function () {
  LB.user = await requireAuth('index.html');
  LB.owner = ['owner', 'admin'].includes(LB.user.permission);
  LB.lead = LB.owner || LB.user.permission === 'manager';
  const c = new URLSearchParams(location.search).get('cid'); if (c && /^[A-Za-z0-9_-]{1,40}$/.test(c)) LB.cid = c;
  await lbLoad();
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !LB.busy && !document.querySelector('.mask') && !['set', 'print'].includes(LB.tab)) lbLoad(); });
})();
async function lbLoad() {
  try { LB.d = await lbApi('data'); }
  catch (e) {
    if (!LB.owner || !/找不到/.test(lbErr(e))) { document.getElementById('paBody').innerHTML = `<div class="alert">${lbEsc(lbErr(e))}</div>`; return; }
    LB.d = { campaign: null };
  }
  if (!LB.d.campaign) { if (!LB.owner) { document.getElementById('paBody').innerHTML = '<div class="state">活動還沒開始</div>'; return; } LB.tab = 'set'; }
  lbRender();
}
const lbO = (f) => LB.d.orders.filter(f);
const lbArr = (sku) => !!(LB.d.items.find((i) => i.sku === sku) || {}).arrived;
// 已到貨的排前面（現在就能去留貨）
const lbTag = () => lbO((o) => o.status === 'reserved' && !(o.tagged && o.labeled)).sort((a, b) => lbArr(b.sku) - lbArr(a.sku) || a.createdAt - b.createdAt);
const lbUntag = () => lbO((o) => o.needUntag).sort((a, b) => a.endedAt - b.endedAt);
const lbNotify = () => lbO((o) => o.notify).sort((a, b) => (a.promotedAt || a.endedAt) - (b.promotedAt || b.endedAt));
function lbRender() {
  const has = !!LB.d.campaign, n = has ? { todo: lbTag().length + lbUntag().length, call: lbNotify().length } : {};
  const tabs = [['todo', '留貨・貼標', has], ['call', '群組 @', has], ['print', '印標籤', has], ['people', '客人結帳', has], ['items', '品項', has], ['set', '設定', LB.lead]].filter((t) => t[2]);
  document.getElementById('paTabs').innerHTML = tabs.map(([k, l]) => `<button class="tab ${LB.tab === k ? 'active' : ''}" onclick="lbGo('${k}')">${l}${n[k] ? `<i>${n[k]}</i>` : ''}</button>`).join('');
  document.getElementById('paBody').innerHTML = ({ todo: lbTodo, call: lbCall, print: lbPrint, people: lbPeople, items: lbItems, set: lbSet }[LB.tab])();
  if (LB.tab === 'print') lbCount();
}
function lbGo(t) { LB.tab = t; lbRender(); }
// 執行動作 → 重新讀取。回傳結果；失敗回 null（畫面也重讀，避免停在舊狀態）
async function lbDo(action, data, ok) {
  if (LB.busy) return null; LB.busy = true;
  let r = null;
  try { r = await lbApi(action, data || {}); if (ok) lbToast(ok); } catch (e) { lbToast('❌ ' + lbErr(e)); }
  LB.busy = false; await lbLoad(); return r;
}
function lbAsk(text, okLabel, field) {
  return new Promise((res) => {
    const m = document.createElement('div'); m.className = 'mask';
    m.innerHTML = `<div class="box"><p>${lbEsc(text)}</p>${field ? `<input class="find" id="lbField" type="${field.type || 'text'}" ${field.type === 'number' ? 'min="0" inputmode="numeric"' : ''} value="${lbEsc(field.value ?? '')}" placeholder="${lbEsc(field.ph || '')}">` : ''}<div class="row"><button class="btn" data-v="0">取消</button><button class="btn red" data-v="1">${lbEsc(okLabel)}</button></div></div>`;
    m.addEventListener('click', (e) => { const v = e.target.getAttribute('data-v'); if (v == null) return; const val = field ? m.querySelector('#lbField').value.trim() : true; m.remove(); res(v === '1' ? val : null); });
    document.body.appendChild(m);
  });
}
const lbWho = (o) => `${lbEsc(o.name)}${o.who ? ` <span class="note">${lbEsc(o.who)}</span>` : ' <span class="badge">手動</span>'}`;

// ===== 留貨・貼標（兩件事各自打勾）：留貨＝客人看到「已保留」；貼標只給店裡看。取消的要撕標、放回架上 =====
function lbTodo() {
  const a = lbTag(), b = lbUntag();
  const chk = (o, act, on, label) => `<label class="ck ${on ? 'on' : ''}"><input type="checkbox" ${on ? 'checked' : ''} onchange="this.disabled=true;lbDo('${act}',{orderId:'${o.id}',on:this.checked},'已更新')">${label}</label>`;
  const was = (o) => [o.wasLabeled ? '撕標籤' : '', o.wasTagged || o.wasLabeled ? '放回架上' : '當時還沒留貨'].filter(Boolean).join('、');
  return `<div class="card"><h3>📦 要處理（${a.length}）</h3>${a.map((o) => `<div class="li"><div><b>${lbEsc(o.itemName)}</b><small>${lbWho(o)}・${o.promotedAt ? '候補遞補' : '預訂'} ${lbTime(o.promotedAt || o.createdAt)}・${lbEsc(o.sku)}・${lbArr(o.sku) ? '<span class="badge on">已到貨</span>' : '<span class="badge">還沒到貨</span>'}</small><div class="row">${chk(o, 'tag', o.tagged, '有留貨')}${chk(o, 'label', o.labeled, '已貼標')}</div></div></div>`).join('') || '<div class="note">都處理好了</div>'}</div>
    <div class="card"><h3>✂️ 取消後要收回（${b.length}）</h3>${b.map((o) => `<label class="li"><input type="checkbox" onchange="this.disabled=true;lbDo('untag',{orderId:'${o.id}'},'已確認')"><div><b>${lbEsc(o.itemName)}</b><small>${lbWho(o)}・${LB_ST[o.status]} ${lbTime(o.endedAt)}・${lbEsc(o.sku)}・${was(o)}</small></div></label>`).join('') || '<div class="note">沒有要處理的</div>'}</div>`;
}
// ===== 群組 @ =====
function lbCall() {
  const l = lbNotify();
  return `<div class="card"><h3>📣 要在群組 @ 的人（${l.length}）</h3>${l.map((o) => `<div class="li"><div><b>${lbWho(o)}</b><small>${o.notify === 'promoted' ? '候補遞補' : '缺貨取消'}・${lbEsc(o.itemName)}${o.notifiedAt ? `・已 @ ${lbTime(o.notifiedAt)}` : ''}</small>
    <div class="row">${o.notifiedAt ? `<button class="btn small green" onclick="lbDo('responded',{orderId:'${o.id}'},'已移出清單')">客人有回應</button><button class="btn small" onclick="lbForfeit('${o.id}')">放棄，給下一位</button>`
    : `<button class="btn small" onclick="lbCopy('${o.id}')">複製文字</button><button class="btn small green" onclick="lbDo('notified',{orderId:'${o.id}'},'已記錄')">已 @</button>${o.notify === 'promoted' ? `<button class="btn small" onclick="lbForfeit('${o.id}')">@ 不到</button>` : ''}`}</div></div></div>`).join('') || '<div class="note">目前沒有</div>'}</div>`;
}
const lbFind = (id) => LB.d.orders.find((o) => o.id === id);
function lbCopy(id) {
  const o = lbFind(id), c = LB.d.campaign, day = c.saleDate.slice(5).split('-').map(Number).join('/');
  const t = o.notify === 'promoted' ? `@${o.name} 你候補的「${o.itemName}」輪到你了，${c.status === 'released' ? '' : day + ' '}請到${c.storeName}結帳，看到請回覆一下` : `@${o.name} 你預訂的「${o.itemName}」已經沒有貨，這筆預訂取消了，不好意思`;
  navigator.clipboard.writeText(t).then(() => lbToast('已複製'), () => lbAsk(t, '關閉'));
}
async function lbForfeit(id) { const o = lbFind(id); if (await lbAsk(`${o.name} 的「${o.itemName}」要放棄，名額給下一位候補？`, '放棄')) lbDo('forfeit', { orderId: id }, '已處理'); }

// ===== 印標籤：貼在福袋上（姓名＋品項）。用摸彩券同一種 4×12 價格卡紙，位置沿用聖誕歡樂抽〔摸彩券卡〕調好的設定（存在同一台裝置） =====
const LB_LAYOUT = { top: 1.0, left: 0.5, colW: 5.0, rowH: 2.3, cols: 4, rows: 12, dx: 0, dy: 0, grid: false };
// 2×2 格合併成一張標籤（2026-12-25 使用者：一格太小）→ 10 × 4.6 公分，一張 A4 12 張
function lbLayout() {
  let L; try { L = Object.assign({}, LB_LAYOUT, JSON.parse(localStorage.getItem('promoCardLayout') || '{}')); } catch (e) { L = { ...LB_LAYOUT }; }
  return { ...L, colW: L.colW * 2, rowH: L.rowH * 2, cols: Math.max(1, Math.floor(L.cols / 2)), rows: Math.max(1, Math.floor(L.rows / 2)) };
}
function lbPrint() {
  const l = lbO((o) => ['reserved', 'paid'].includes(o.status)).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || a.createdAt - b.createdAt), L = lbLayout();
  // 預設勾還沒貼標的
  return `<div class="card"><div class="row"><button class="btn small" onclick="lbPick(true)">全選</button><button class="btn small" onclick="lbPick(false)">全不選</button><label style="min-width:0">從第</label><input type="number" id="lbFrom" value="1" min="1" max="${L.cols * L.rows}" inputmode="numeric" style="flex:none;min-width:0;width:70px"><label style="min-width:0">張的位置開始</label></div>
    <div class="row"><button class="btn red" id="lbPdfBtn" onclick="lbPdf()"></button></div></div>
    <div class="card">${l.map((o) => `<label class="li"><input type="checkbox" class="lbP" value="${o.id}" ${o.status === 'reserved' && !o.labeled ? 'checked' : ''} onchange="lbCount()"><div><b>${lbEsc(o.itemName)}</b><small>${lbWho(o)}・${o.labeled ? '已貼標' : '還沒貼標'}</small></div></label>`).join('') || '<div class="note">還沒有預訂</div>'}</div>`;
}
const lbPicked = () => [...document.querySelectorAll('.lbP:checked')].map((c) => lbFind(c.value)).filter(Boolean);
function lbCount() { const b = document.getElementById('lbPdfBtn'); if (!b) return; const n = lbPicked().length; b.textContent = `下載 PDF（${n} 張）`; b.disabled = !n; }
function lbPick(on) { document.querySelectorAll('.lbP').forEach((c) => { c.checked = on; }); lbCount(); }
function lbScript(src) { return new Promise((res, rej) => { if (window.jspdf) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('元件載入失敗，請檢查網路')); document.head.appendChild(s); }); }
// 一格畫成一張圖（jsPDF 內建字型沒有中文）：名字最大，太長自動縮小；品名最多兩行
function lbLabelImg(o, L) {
  const W = 640, H = Math.round(W * L.rowH / L.colW), pad = 34, cv = document.createElement('canvas'); cv.width = W * 2; cv.height = H * 2;
  const g = cv.getContext('2d'), fam = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif', max = W - pad * 2;
  g.scale(2, 2);   // 標籤 10 公分寬，用兩倍解析度才清楚
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000'; g.textBaseline = 'top';
  let px = 84; g.font = `900 ${px}px ${fam}`;
  while (px > 40 && g.measureText(o.name).width > max) { px -= 4; g.font = `900 ${px}px ${fam}`; }
  let nm = o.name; if (g.measureText(nm).width > max) { const cs = [...nm]; while (cs.length && g.measureText(cs.join('') + '…').width > max) cs.pop(); nm = cs.join('') + '…'; }
  g.fillText(nm, pad, 26);
  g.font = `700 42px ${fam}`; const lines = ['']; [...o.itemName.replace(/福袋$/, '')].forEach((ch) => { if (g.measureText(lines[lines.length - 1] + ch).width > max) lines.push(''); lines[lines.length - 1] += ch; });
  lines.slice(0, 2).forEach((t, k) => g.fillText(t, pad, 126 + k * 50));
  g.font = `500 32px ${fam}`; g.fillText(`${lbMoney(o.price)}　${o.sku}${o.who ? '　' + o.who : ''}`, pad, H - 58);
  return cv.toDataURL('image/png');
}
async function lbPdf() {
  const l = lbPicked(), L = lbLayout(), per = L.cols * L.rows, from = Math.min(per, Math.max(1, parseInt(document.getElementById('lbFrom').value, 10) || 1)) - 1;
  if (!l.length) return;
  try { await lbScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'); } catch (e) { lbToast('❌ ' + lbErr(e)); return; }
  const pdf = new window.jspdf.jsPDF({ unit: 'cm', format: 'a4', orientation: 'portrait' });
  l.forEach((o, i) => {
    const k = (i + from) % per; if (i && k === 0) pdf.addPage();
    const x = L.left + L.dx + (k % L.cols) * L.colW, y = L.top + L.dy + Math.floor(k / L.cols) * L.rowH;
    pdf.addImage(lbLabelImg(o, L), 'PNG', x, y, L.colW, L.rowH, 'lb' + i, 'FAST');
    if (L.grid) { pdf.setDrawColor(180); pdf.setLineWidth(0.01); pdf.rect(x, y, L.colW, L.rowH); }
  });
  pdf.save('福袋標籤.pdf'); lbToast('列印時選 100%（實際大小）');
}

// ===== 客人結帳 =====
function lbPeople() {
  return `<input class="find" placeholder="🔍 客人名字" value="${lbEsc(LB.q)}" oninput="LB.q=this.value;document.getElementById('lbPl').innerHTML=lbPeopleList()"><div class="row"><button class="btn" onclick="lbManual()">＋ 手動登記</button></div><div id="lbPl">${lbPeopleList()}</div>`;
}
function lbPeopleList() {
  const g = {}; lbO((o) => ['reserved', 'paid', 'waitlist'].includes(o.status)).forEach((o) => { (g[o.key] = g[o.key] || []).push(o); });
  const q = LB.q.trim().toLowerCase();
  return Object.values(g).filter((l) => !q || l.some((o) => o.name.toLowerCase().includes(q))).sort((a, b) => a[0].name.localeCompare(b[0].name, 'zh-Hant')).map((l) => {
    const due = l.filter((o) => o.status === 'reserved'), sum = due.reduce((t, o) => t + o.price, 0);
    return `<div class="card"><h3>${lbWho(l[0])}</h3>${l.map((o) => `<div class="li"><div>${lbEsc(o.itemName)}<small>${lbMoney(o.price)}・${LB_ST[o.status]}${o.status === 'reserved' ? (o.tagged ? '・有留貨' : '・還沒留貨') + (o.labeled ? '・已貼標' : '') : ''}</small></div>${o.status === 'reserved' ? `<button class="btn small green" onclick="lbDo('pay',{orderId:'${o.id}'},'已結帳')">結帳</button>` : o.status === 'paid' ? `<button class="btn small" onclick="lbDo('unpay',{orderId:'${o.id}'},'已還原')">還原</button>` : ''}${o.status !== 'paid' ? `<button class="btn small" onclick="lbCancel('${o.id}')">取消</button>` : ''}</div>`).join('')}
      ${sum ? `<div class="row" style="justify-content:space-between"><b>未結帳 ${lbMoney(sum)}</b>${due.length > 1 ? `<button class="btn green" onclick="lbPayAll('${lbEsc(due.map((o) => o.id).join(','))}')">全部結帳</button>` : ''}</div>` : ''}</div>`;
  }).join('') || '<div class="state">沒有符合的客人</div>';
}
async function lbPayAll(ids) {
  if (LB.busy) return; LB.busy = true; let n = 0; const l = ids.split(',');
  try { for (const id of l) { await lbApi('pay', { orderId: id }); n++; } lbToast(`已結帳 ${n} 個`); } catch (e) { lbToast(`❌ 完成 ${n}/${l.length}：${lbErr(e)}`); }
  LB.busy = false; lbLoad();
}
async function lbCancel(id) { const o = lbFind(id); if (await lbAsk(`取消 ${o.name} 的「${o.itemName}」？`, '取消這筆')) lbDo('cancel', { orderId: id }, '已取消'); }
async function lbManual(sku) {
  const m = document.createElement('div'); m.className = 'mask';
  m.innerHTML = `<div class="box"><h3>手動登記</h3><input class="find" id="lbN" placeholder="客人名字" style="margin-top:10px"><select class="find" id="lbS">${LB.d.items.map((i) => { const left = i.stock - i.reservedCount; return `<option value="${lbEsc(i.sku)}" ${i.stock <= 0 ? 'disabled' : ''}>${lbEsc(i.name)}（${left > 0 ? '剩 ' + left : i.stock <= 0 ? '售完' : '排候補'}）</option>`; }).join('')}</select><div class="row"><button class="btn" id="lbX">取消</button><button class="btn red" id="lbY">登記</button></div></div>`;
  document.body.appendChild(m);
  m.querySelector('#lbX').onclick = () => m.remove();
  m.querySelector('#lbY').onclick = async () => { const name = m.querySelector('#lbN').value.trim(), s = m.querySelector('#lbS').value; if (!name) { lbToast('請輸入客人名字'); return; } m.remove(); const r = await lbDo('manual', { name, sku: s }); if (r) lbToast(r.result === 'waitlist' ? '已排候補' : '已預訂'); };
}

// ===== 品項 =====
function lbItems() {
  const cats = [...new Set(LB.d.items.map((i) => i.category))];
  const got = LB.d.items.filter((i) => i.arrived).length;
  return (LB.d.items.length ? `<div class="card"><h3>🚚 已到貨 ${got}／${LB.d.items.length} 項</h3></div>` : '') + cats.map((c) => `<div class="card"><h3>${lbEsc(c)}</h3>${LB.d.items.filter((i) => i.category === c).map((i) => {
    const l = lbO((o) => o.sku === i.sku && ['reserved', 'paid', 'waitlist'].includes(o.status)).sort((a, b) => a.seq - b.seq);
    return `<div class="li" style="align-items:flex-start"><input type="checkbox" aria-label="${lbEsc(i.name)} 已到貨" ${i.arrived ? 'checked' : ''} onchange="this.disabled=true;lbDo('setArrived',{sku:'${lbEsc(i.sku)}',arrived:this.checked},this.checked?'已到貨':'改回還沒到貨')"><details style="flex:1;min-width:0"><summary>${lbEsc(i.name)}<small>${i.active === false ? '<span class="badge off">客人看不到</span> ' : ''}${i.arrived ? '<span class="badge on">已到貨</span> ' : ''}${lbMoney(i.price)}・剩 ${i.stock - i.reservedCount}／${i.stock}${l.some((o) => o.status === 'paid') ? `・已結帳 ${l.filter((o) => o.status === 'paid').length}` : ''}${i.waitlistCount ? `・候補 ${i.waitlistCount}` : ''}${i.onsiteSold ? `・現場售出 ${i.onsiteSold}` : ''}</small></summary>
      ${l.map((o) => `<div class="note">${o.status === 'waitlist' ? '候補' : LB_ST[o.status]}　${lbWho(o)}　${lbTime(o.createdAt)}</div>`).join('')}
      <div class="row">${i.stock > 0 ? `<button class="btn small red" onclick="lbSold('${lbEsc(i.sku)}')">現場售出 1 個</button>` : ''}${LB.lead ? `<button class="btn small" onclick="lbStock('${lbEsc(i.sku)}')">實際到貨數</button>` : ''}</div></details></div>`;
  }).join('')}</div>`).join('') || '<div class="state">還沒有匯入品項</div>';
}
const lbItem = (sku) => LB.d.items.find((i) => i.sku === sku);
async function lbSold(sku) {
  const i = lbItem(sku), l = lbO((o) => o.sku === sku && o.status === 'reserved' && !o.tagged && !o.labeled).sort((a, b) => b.seq - a.seq);
  const hit = i.reservedCount >= i.stock && l[0];
  if (!(await lbAsk(`「${i.name}」現場售出 1 個？${hit ? `\n\n${l[0].name} 的預訂還沒留貨，會改成缺貨取消，並放進「群組 @」` : ''}`, '售出'))) return;
  const r = await lbDo('soldOnsite', { sku }); if (r) lbToast(r.lost ? `已記錄，記得 @ ${r.lost}` : '已記錄');
}
async function lbStock(sku) {
  const i = lbItem(sku), v = await lbAsk(`「${i.name}」實際到貨幾個？\n扣掉現場已售出的`, '下一步', { type: 'number', value: i.stock });
  if (v == null || !/^\d+$/.test(v)) return; const n = +v;
  const lost = lbO((o) => o.sku === sku && o.status === 'reserved').sort((a, b) => b.seq - a.seq).slice(0, Math.max(0, i.reservedCount - n));
  if (lost.length && !(await lbAsk(`數量不夠，會取消：${lost.map((o) => o.name).join('、')}`, '確定'))) return;
  lbDo('setStock', { sku, stock: n }, '已更新');
}

// ===== 設定 =====
const lbInput = (ms) => (ms ? new Date(ms + 8 * 3600000).toISOString().slice(0, 16) : '');
function lbSet() {
  const c = LB.d.campaign, d = c || { name: '美德開運福袋', storeId: 'meide', saleDate: '2027-01-06', bookUntil: Date.parse('2027-01-06T23:59:00+08:00') };
  const n = c ? lbO((o) => o.status === 'reserved').length : 0;
  return `${c ? `<div class="card"><h3>${lbEsc(c.name)}　<span class="badge ${c.status === 'open' ? 'on' : ''}">${LB_CAMP[c.status]}</span></h3>
      ${c.status !== 'released' ? `<div class="row">${c.status === 'open' ? '<button class="btn" onclick="lbStatus(\'closed\')">停止預訂</button>' : '<button class="btn green" onclick="lbStatus(\'open\')">開放預訂</button>'}</div>` : ''}
      <div class="row"><button class="btn small" onclick="lbCsv()">匯出 CSV</button></div></div>` : ''}
    ${LB.owner ? `<div class="card"><h3>活動設定</h3>
      <div class="row"><label>活動代號</label><input type="text" id="sId" value="${lbEsc(c ? c.id : LB.cid || 'meide-2027-kaiyun')}" ${c ? 'disabled' : ''}></div>
      <div class="row"><label>活動名稱</label><input type="text" id="sName" value="${lbEsc(d.name)}"></div>
      <div class="row"><label>門市</label><select id="sStore" ${c ? 'disabled' : ''}>${[['meide', '美德'], ['lianxin', '聯鑫'], ['jinhua', '錦花']].map(([k, v]) => `<option value="${k}" ${d.storeId === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="row"><label>開賣日</label><input type="date" id="sDay" value="${lbEsc(d.saleDate)}"></div>
      <div class="row"><label>預訂到</label><input type="datetime-local" id="sUntil" value="${lbInput(d.bookUntil)}"></div>
      <div class="row"><label>群組邀請連結</label><input type="text" id="sUrl" value="${lbEsc(d.groupInviteUrl || '')}" placeholder="https://line.me/R/ti/g/…"></div>
      <details><summary>滿額優惠</summary><textarea id="sPromo">${lbEsc(JSON.stringify({ promos: d.promos || [], promoNote: d.promoNote || '' }, null, 1))}</textarea></details>
      <div class="row"><button class="btn red" onclick="lbSave()">儲存</button></div></div>
      ${c ? `<div class="card"><details><summary>匯入品項（目前 ${LB.d.items.length} 項）</summary><textarea id="sItems" placeholder="貼上品項 JSON"></textarea><div class="row"><button class="btn" onclick="lbImport()">匯入</button></div></details></div>` : ''}` : ''}
    ${c && c.status !== 'released' ? `<div class="card"><h3>釋出未結帳</h3><div class="note">目前 ${n} 個未結帳</div><div class="row"><button class="btn red" onclick="lbRelease()">釋出</button></div></div>` : ''}`;
}
const lbStatus = (status) => lbDo('setStatus', { status }, LB_CAMP[status]);
async function lbSave() {
  const v = (id) => document.getElementById(id).value.trim(); let p;
  try { p = JSON.parse(v('sPromo') || '{}'); } catch (e) { lbToast('滿額優惠格式不正確'); return; }
  LB.cid = LB.cid || '';
  try { await lbApi('saveCamp', { campaignId: v('sId'), name: v('sName'), storeId: v('sStore'), saleDate: v('sDay'), bookUntil: v('sUntil') + ':59+08:00', groupInviteUrl: v('sUrl'), promos: p.promos, promoNote: p.promoNote, current: !LB.cid }); lbToast('已儲存'); lbLoad(); }
  catch (e) { lbToast('❌ ' + lbErr(e)); }   // 失敗不重畫，保留填好的內容
}
async function lbImport() {
  let a; try { a = JSON.parse(document.getElementById('sItems').value); } catch (e) { lbToast('JSON 格式不正確'); return; }
  const r = await lbDo('importItems', { items: a }); if (r) lbToast(`新增 ${r.added} 項、更新 ${r.updated} 項，共 ${r.total} 個`);
}
async function lbRelease() {
  await lbLoad();
  const l = lbO((o) => o.status === 'reserved'); let up = 0;
  LB.d.items.forEach((i) => { up += Math.min(i.waitlistCount, l.filter((o) => o.sku === i.sku).length); });
  if (!(await lbAsk(`釋出 ${l.length} 個未結帳的預訂，其中 ${up} 個會給候補。\n釋出後不能復原。`, '釋出'))) return;
  const r = await lbDo('release'); if (r) { lbToast(`已釋出 ${r.released} 個，遞補 ${r.promoted} 人`); LB.tab = 'call'; lbRender(); }
}
function lbCsv() {
  // 開頭是 = + - @ 的名字前面加單引號，避免 Excel 當成公式執行
  const q = (s) => '"' + String(s == null ? '' : s).replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""') + '"';
  const rows = [['客人', '品號', '品名', '價格', '狀態', '下單時間']].concat(LB.d.orders.slice().sort((a, b) => a.createdAt - b.createdAt).map((o) => [o.name, o.sku, o.itemName, o.price, LB_ST[o.status], lbTime(o.createdAt)]));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' })); a.download = '福袋預訂名單.csv'; a.click();
}
