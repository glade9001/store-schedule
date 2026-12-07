// ===== 門市經營 → 類別毛利（2026-12-07）=====
// 顯示總部兩張表＋每月分析（由 admin 抄錄、驗算後寫入，app 不能改）：
//   stores/{店}/opsReview/{年月}   每月分析（title, points[], todo[], basis）
//   stores/{店}/pmaDaily/{年月}    PMA 月平銷檢視表：本店 vs 台中區平均，每日平均銷售額（去年同月 vs 今年）
//   stores/{店}/catGp/{年月}       類別進貨毛利分析表 II（進貨口徑、未稅）
// 店長可「上傳本月報表照片」→ stores/{店}/reportUploads（只能新增）；admin 用私人工具下載抄錄。
// 誰看得到：本店店長、加盟主／admin（firestore.rules opsReader）。名稱一律 cg 開頭。

let cgUser = null, cgConfig = {}, cgStoreName = '', cgMonth = '';
let cgData = { review: {}, pma: {}, gp: {} };

function cgToast(m) { const t = document.getElementById('toast'); t.textContent = m; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2600); }
function cgLoading(m) { document.getElementById('loadingText').textContent = m || '載入中…'; document.getElementById('loadingOverlay').classList.remove('hidden'); }
function cgLoaded() { document.getElementById('loadingOverlay').classList.add('hidden'); }
function cgBack() { const ref = new URLSearchParams(location.search).get('ref'); if (ref) location.href = ref; else if (history.length > 1) history.back(); else location.href = 'home.html'; }
function cgEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const cgMoney = v => v == null || !isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US');
const cgPct = (v, d = 1) => v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) + '%';
const cgYmLabel = ym => `${ym.slice(0, 4)} 年 ${+ym.slice(5)} 月`;
const cgIsOwner = () => ['owner', 'admin'].includes(cgUser?.permission);

window.onload = async () => {
  const saved = localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser');
  if (!saved) { location.replace('home.html'); return; }
  try { cgUser = JSON.parse(saved); } catch (e) { location.replace('home.html'); return; }
  const fb = await new Promise(r => { const u = firebase.auth().onAuthStateChanged(x => { u(); r(x); }); });
  if (!fb) { location.replace('home.html'); return; }
  if (!['manager', 'owner', 'admin'].includes(cgUser.permission)) { location.replace('home.html'); return; }
  try { const s = await window.db.collection('settings').doc('globalConfig').get(); if (s.exists) cgConfig = s.data(); } catch (e) {}
  const all = (cgConfig.stores || []).filter(s => s && s !== '人力支援');
  const stores = cgIsOwner() ? all : (cgUser.store ? [cgUser.store] : []);
  const qs = new URLSearchParams(location.search).get('store');
  cgStoreName = stores.includes(qs) ? qs : stores.includes(cgUser.store) ? cgUser.store : stores[0];
  const sel = document.getElementById('cgStore');
  if (stores.length > 1) {
    sel.innerHTML = stores.map(s => `<option value="${cgEsc(s)}"${s === cgStoreName ? ' selected' : ''}>${cgEsc(s)}</option>`).join('');
    sel.style.display = '';
  }
  await cgOnStore(true);
};

async function cgOnStore(first) {
  if (!first) cgStoreName = document.getElementById('cgStore').value;
  cgLoading();
  const ref = window.db.collection('stores').doc(cgStoreName);
  const grab = async sub => { const o = {}; const s = await ref.collection(sub).get().catch(() => null); if (s) s.forEach(d => { o[d.id] = d.data(); }); return o; };
  const [review, pma, gp] = await Promise.all([grab('opsReview'), grab('pmaDaily'), grab('catGp')]);
  cgData = { review, pma, gp };
  const months = [...new Set([...Object.keys(review), ...Object.keys(pma), ...Object.keys(gp)])].sort().reverse();
  cgMonth = months[0] || '';
  cgLoaded();
  cgRenderMonthBar(months);
  cgRender();
  cgRenderUpload();
}

function cgRenderMonthBar(months) {
  const el = document.getElementById('cgMonthBar');
  if (!months.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="cg-month"><select onchange="cgMonth=this.value;cgRender()">${months.map(m => `<option value="${m}"${m === cgMonth ? ' selected' : ''}>${cgYmLabel(m)}</option>`).join('')}</select></div>`;
}

function cgRender() {
  const el = document.getElementById('cgMain');
  if (!cgMonth) { el.innerHTML = `<div class="card empty">${cgEsc(cgStoreName)}還沒有報表資料。拍下總部的類別毛利表、PMA 月平銷表上傳，整理好會顯示在這裡。</div>`; return; }
  el.innerHTML = cgReviewCard(cgData.review[cgMonth]) + cgPmaCard(cgData.pma[cgMonth]) + cgGpCard(cgData.gp[cgMonth], cgData.gp[cgPrevMonth(cgMonth)]);
}
function cgPrevMonth(ym) { const d = new Date(+ym.slice(0, 4), +ym.slice(5) - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }

// ① 每月分析
function cgReviewCard(r) {
  if (!r) return `<div class="card"><div class="card-title">📝 ${+cgMonth.slice(5)} 月重點</div><div class="small-note">這個月還沒有分析。</div></div>`;
  return `<div class="card"><div class="card-title">📝 ${cgEsc(r.title || (+cgMonth.slice(5) + ' 月重點'))}</div>
    <ul class="cg-points">${(r.points || []).map(p => `<li>${cgEsc(p)}</li>`).join('')}</ul>
    ${(r.todo || []).length ? `<div class="cg-todo"><b>要做的事</b>${r.todo.map(t => '・' + cgEsc(t)).join('<br>')}</div>` : ''}
    ${r.basis ? `<div class="cg-basis">依據：${cgEsc(r.basis)}</div>` : ''}</div>`;
}

// ② PMA 月平銷：本店 vs 台中區（每日平均銷售額）
// 「比照區成長少賣」＝本店今年 −（本店去年 × 區今年 ÷ 區去年）：如果本店跟區一樣成長，應該多（少）賣多少
function cgPmaCard(p) {
  if (!p) return '';
  const t = p.total || {}, g = (a, b) => (a ? (b / a - 1) * 100 : null);
  const rows = (p.rows || []).map(r0 => {
    const r = { ...r0, areaLy: +r0.areaLy || 0, areaTy: +r0.areaTy || 0, storeLy: +r0.storeLy || 0, storeTy: +r0.storeTy || 0 };
    const gap = r.areaLy ? r.storeTy - r.storeLy * r.areaTy / r.areaLy : null;
    return { ...r, sg: g(r.storeLy, r.storeTy), ag: g(r.areaLy, r.areaTy), gap };
  });
  const worst = rows.filter(r => r.gap != null && r.storeLy > 0).sort((a, b) => a.gap - b.gap);
  // 整體用表頭「合計」算（表上沒列出全部類別，類別加總會跟整體漲跌對不上：聯鑫 11 月整體比區好、類別加總卻是少賣）
  const lost = t.areaLy ? (+t.storeTy || 0) - (+t.storeLy || 0) * t.areaTy / t.areaLy : 0;
  const row = r => `<tr><td>${cgEsc(r.cat)}</td><td>${cgMoney(r.storeLy)} → ${cgMoney(r.storeTy)}</td>
    <td class="${r.sg < 0 ? 'lo' : 'hi'}">${cgPct(r.sg, 0)}</td><td>${cgPct(r.ag, 0)}</td><td class="${r.gap < 0 ? 'lo' : 'hi'}">${r.gap == null ? '—' : (r.gap >= 0 ? '+' : '−') + cgMoney(Math.abs(r.gap))}</td></tr>`;
  const head = '<tr><th>類別</th><th>本店 去年→今年</th><th>本店</th><th>區</th><th>比照區</th></tr>';
  return `<div class="card"><div class="card-title">📊 跟台中區平均比（每天平均銷售額）</div>
    <div class="cg-big">本店每天 <b>${cgMoney(t.storeTy)}</b> 元，去年同月 ${cgMoney(t.storeLy)}（${cgPct(g(t.storeLy, t.storeTy))}）；台中區 ${cgPct(g(t.areaLy, t.areaTy))}。</div>
    <div class="cg-big">照區的成長算，每天${lost < 0 ? '少' : '多'}賣約 <b>${cgMoney(Math.abs(lost))}</b> 元。${worst.length && worst[0].gap < 0 ? '比區差最多的：' : ''}</div>
    <div class="cg-scroll"><table class="cg-tbl"><thead>${head}</thead><tbody>${worst.slice(0, 6).map(row).join('')}</tbody></table></div>
    <details class="fold sub-fold"><summary>看全部 ${rows.length} 類</summary>
      <div class="cg-scroll"><table class="cg-tbl"><thead>${head}</thead><tbody>${rows.map(row).join('')}</tbody></table></div></details>
    <div class="cg-basis">「比照區」＝如果本店跟區一樣成長，每天會多（少）賣多少元。${cgEsc(p.source || '')}</div></div>`;
}

// ③ 類別進貨毛利
function cgGpCard(d, prev) {
  if (!d) return '';
  const rows = (d.rows || []).filter(r => r.retail || r.cost), T = d.total || {};
  const amt = r => (r.retail || 0) - (r.cost || 0);
  const special = rows.filter(r => ['96', '97', '88'].includes(r.code));
  const normal = rows.filter(r => !['96', '97', '88'].includes(r.code) && amt(r) > 0).sort((a, b) => amt(b) - amt(a));
  const prevAmt = {}; ((prev && prev.rows) || []).forEach(r => { prevAmt[r.code] = amt(r); });
  const tAmt = amt(T), pT = prev ? amt(prev.total || {}) : null;
  const row = r => { const pv = prevAmt[r.code], ch = pv == null ? null : amt(r) - pv;
    return `<tr><td>${cgEsc(r.name)}</td><td>${(+r.share || 0).toFixed(1)}%</td><td>${(+r.gp || 0).toFixed(1)}%</td><td>${cgMoney(amt(r))}</td>
      <td class="${ch == null ? '' : ch < 0 ? 'lo' : 'hi'}">${ch == null ? '—' : (ch >= 0 ? '+' : '−') + cgMoney(Math.abs(ch))}</td></tr>`; };
  const head = `<tr><th>類別</th><th>占比</th><th>毛利率</th><th>毛利額</th><th>比上月</th></tr>`;
  return `<div class="card"><div class="card-title">💰 類別毛利（進貨）</div>
    <div class="cg-big">毛利額 <b>${cgMoney(tAmt)}</b> 元，毛利率 ${(+T.gp || 0).toFixed(2)}%${pT != null ? `；比上月 ${tAmt - pT >= 0 ? '+' : '−'}${cgMoney(Math.abs(tAmt - pT))}` : ''}${T.yoyGp ? `；毛利率比去年同月 ${T.yoyGp >= 0 ? '+' : '−'}${Math.abs(T.yoyGp).toFixed(2)} 點` : ''}。</div>
    ${special.length ? `<div class="small-note">${special.map(r => `${cgEsc(r.name)} ${amt(r) < 0 ? '−' : '+'}${cgMoney(Math.abs(amt(r)))}`).join('、')}（已算在毛利額裡）</div>` : ''}
    <div class="cg-scroll"><table class="cg-tbl"><thead>${head}</thead><tbody>${normal.slice(0, 6).map(row).join('')}</tbody></table></div>
    <details class="fold sub-fold"><summary>看全部 ${normal.length} 類</summary>
      <div class="cg-scroll"><table class="cg-tbl"><thead>${head}</thead><tbody>${normal.map(row).join('')}</tbody></table></div></details>
    <div class="cg-basis">這張是「進貨」算的，叫貨多或少都會影響單月數字；跟損益表的毛利率算法不同，不能直接比。</div></div>`;
}

// ④ 上傳本月報表照片
function cgRenderUpload() {
  const now = new Date(), last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const yms = [0, 1, 2].map(k => { const d = new Date(last.getFullYear(), last.getMonth() - k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  document.getElementById('cgUpload').innerHTML = `<div class="card"><div class="card-title">📷 上傳${cgEsc(cgStoreName)}報表照片</div>
    <div class="cg-up-row"><select id="cgUpYm">${yms.map(m => `<option value="${m}">${cgYmLabel(m)}</option>`).join('')}</select>
      <select id="cgUpKind"><option value="catGp">類別毛利表</option><option value="pma">PMA 月平銷表</option><option value="other">其他報表</option></select></div>
    <div class="cg-up-row"><input type="text" id="cgUpNote" maxlength="100" placeholder="備註（可不填）"></div>
    <input type="file" id="cgUpFiles" class="cg-files" accept="image/*" multiple onchange="cgUpload(this.files)">
    <button class="cg-up-btn" id="cgUpBtn" onclick="document.getElementById('cgUpFiles').click()">📷 拍照或選照片</button>
    <details class="fold sub-fold" ontoggle="if(this.open)cgLoadUploads()"><summary>看已上傳的照片</summary><div class="cg-ups" id="cgUps">讀取中…</div></details></div>`;
}

// 壓縮到資料庫一份文件放得下（規則上限 950,000 字；長邊 2000px 報表數字仍清楚）
async function cgCompress(file) {
  const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('讀不到照片')); i.src = URL.createObjectURL(file); });
  let side = 2000, q = 0.82, url = '';
  for (let k = 0; k < 8; k++) {
    const s = Math.min(1, side / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    url = c.toDataURL('image/jpeg', q);
    if (url.length <= 900000) break;
    if (q > 0.6) q -= 0.1; else side = Math.round(side * 0.85);
  }
  URL.revokeObjectURL(img.src);
  if (url.length > 900000) throw new Error('照片太大，請靠近一點、只拍表格');
  return url;
}

async function cgUpload(files) {
  if (!files || !files.length) return;
  const btn = document.getElementById('cgUpBtn'), ym = document.getElementById('cgUpYm').value, kind = document.getElementById('cgUpKind').value;
  const note = document.getElementById('cgUpNote').value.trim().slice(0, 100);
  const uid = firebase.auth().currentUser?.uid;
  btn.disabled = true; let ok = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      btn.textContent = `上傳中 ${i + 1}/${files.length}…`;
      const image = await cgCompress(files[i]);
      await window.db.collection('stores').doc(cgStoreName).collection('reportUploads').add({
        ym, kind, note, image, by: uid, byName: cgUser.displayName || cgUser.empName || '', at: new Date().toISOString(), status: 'new' });
      ok++;
    }
    cgToast(`✅ 已上傳 ${ok} 張，整理好會顯示在上面`);
    document.getElementById('cgUpNote').value = '';
  } catch (e) { cgToast(`❌ ${ok ? `上傳了 ${ok} 張，` : ''}第 ${ok + 1} 張失敗：${e.message}`); }
  btn.disabled = false; btn.textContent = '📷 拍照或選照片';
  document.getElementById('cgUpFiles').value = '';
}

const CG_KIND = { catGp: '類別毛利表', pma: 'PMA 月平銷表', other: '其他報表' };
async function cgLoadUploads() {
  const el = document.getElementById('cgUps'), ym = document.getElementById('cgUpYm').value;
  el.textContent = '讀取中…';
  const s = await window.db.collection('stores').doc(cgStoreName).collection('reportUploads').where('ym', '==', ym).limit(20).get().catch(() => null);
  if (!s) { el.textContent = '讀不到，請稍後再試。'; return; }
  const list = []; s.forEach(d => list.push(d.data()));
  // 上傳者名字用帳號查（不信任上傳時自己填的 byName，Codex 2026-12-07）
  const names = {};
  await Promise.all([...new Set(list.map(u => u.by).filter(Boolean))].map(uid => window.db.collection('users').doc(uid).get()
    .then(d => { if (d.exists) names[uid] = d.data().displayName || d.data().empName || ''; }).catch(() => {})));
  list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  el.innerHTML = list.length ? list.map(u => `<div><span class="cg-tag ${u.status === 'done' ? 'done' : 'new'}">${u.status === 'done' ? '已整理' : '等整理'}</span>
      ${cgEsc(CG_KIND[u.kind] || u.kind)}・${cgEsc(names[u.by] || '—')}・${new Date(u.at).toLocaleDateString('zh-TW')}${u.note ? '・' + cgEsc(u.note) : ''}</div>
      ${/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(u.image || '') ? `<img src="${u.image}" alt="">` : ''}`).join('')
    : `${cgYmLabel(ym)}還沒有上傳照片。`;
}
