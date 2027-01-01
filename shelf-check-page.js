// 即期品檢查頁（2026-12-28；先限美德）。規則在 shelf-check-core.js。
// 打勾、取消都走交易：兩個人同時勾同一架不會記兩次；沒網路會直接說沒存到（不可以畫面打勾、資料沒進去）。
let shUser = null, shStore = '', shCfg = null, shBusy = false, shDraft = null;
let shTab = 'map', shSel = ''; // 店內圖／清單；圖上選到哪一架（空＝自動選下一架）
const shEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shMd = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const shLead = () => ['manager', 'owner', 'admin'].includes(shUser?.permission);
const shMe = () => shUser.displayName || shUser.empName || '';
const shTimeout = (p, ms = 15000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('連線逾時')), ms))]); // Firestore 沒有逾時
let _shT;
function shToast(m) { const e = document.getElementById('shToast'); e.textContent = m; e.classList.add('show'); clearTimeout(_shT); _shT = setTimeout(() => e.classList.remove('show'), 2600); }

const shSeen = r => r.last ? `上次 ${shMd(r.last.date)} ${shEsc(r.last.by)}` : '還沒看過';
const shDoneTxt = r => `${shSeen(r)}・已挑到 ${+r.last.thru.slice(5)} 月底，${+r.last.thru.slice(5)} 月再看`;
const shTickBtn = r => `<button type="button" class="sh-tick" aria-label="${shEsc(r.name)} 已挑完並清潔" onclick="shTick('${r.id}', this)">✓</button>`;
const shUndoBtn = r => r.last.date === shToday() || shLead() ? `<button type="button" class="sh-btn" onclick="shUndo('${r.id}')">取消</button>` : '';
const shRow = r => `<div class="sh-row ${r.st}"><div class="sh-t" ${shTab === 'list' && shOnMap(r.id) ? `role="button" onclick="shPick('${r.id}', true)"` : ''}><b>${shEsc(r.name)}</b>${r.st === 'ok' ? `<small>${shDoneTxt(r)}</small>` : `<span>挑 ${shMonths(r.from, r.to)}到期＋清潔</span><small>${shSeen(r)}${shTab === 'list' && shOnMap(r.id) ? '・看位置 ›' : ''}</small>`}</div>
  ${r.st === 'ok' ? shUndoBtn(r) : shTickBtn(r)}</div>`;
const shOnMap = id => shMap().some(z => z.b.some(b => b[0] === id));

function shDraw() {
  const { todo, done } = shRows(shCfg, shToday()), all = todo.length + done.length;
  document.getElementById('shMain').innerHTML = `
    <div class="sh-sum">${todo.length ? `還有 ${todo.length} 架沒挑` : '✅ 這一輪都挑完了'}
      <div class="sh-bar"><i style="width:${all ? Math.round(done.length / all * 100) : 0}%"></i></div></div>
    <div class="sh-tabs">${[['map', '店內圖'], ['list', '清單']].map(([k, t]) => `<button type="button" class="${shTab === k ? 'on' : ''}" aria-pressed="${shTab === k}" onclick="shSetTab('${k}')">${t}</button>`).join('')}</div>
    ${shTab === 'map' ? shMapHtml(todo, done) : `${todo.map(shRow).join('')}
      ${done.length ? `<details ${todo.length ? '' : 'open'}><summary>已挑過 ${done.length} 架</summary>${done.map(shRow).join('')}</details>` : ''}`}`;
}
function shSetTab(k) { shTab = k; shDraw(); }
function shPick(id, jump) {
  shSel = id; if (jump) shTab = 'map';
  shDraw();
  if (jump) { const g = document.querySelector('.sh-on'); if (g && g.scrollIntoView) g.scrollIntoView({ block: 'center' }); }
}
/** 店內圖：位置照配置圖，名稱用現在的貨架名稱；停用的不畫，圖上沒有的（後來新增的）列在下面 */
function shMapHtml(todo, done) {
  const by = {}; todo.concat(done).forEach(r => { by[r.id] = r; });
  const next = todo.find(r => shOnMap(r.id)), sel = by[shSel] || next || null;
  const box = ([id, name, x, y, w, h, v]) => {
    const r = by[id]; if (id && !r) return '';
    const txt = (r ? r.name : name).replace(/（.*?）/g, '');
    // 太長就拆兩行；直書一字一行
    const lines = v ? [...txt] : /＋/.test(txt) ? [txt.slice(0, txt.indexOf('＋') + 1), txt.slice(txt.indexOf('＋') + 1)] : txt.length * 13 - (/[0-9]$/.test(txt) ? 5 : 0) > w - 6 && txt.length > 3 ? [txt.slice(0, Math.ceil(txt.length / 2)), txt.slice(Math.ceil(txt.length / 2))] : [txt];
    const lh = v ? 13 : 15, y0 = y + h / 2 - (lines.length - 1) * lh / 2 + 4.5;
    const t = lines.map((l, i) => `<text x="${x + w / 2}" y="${y0 + i * lh}">${shEsc(l)}</text>`).join('');
    return r ? `<g class="sh-b ${r.st}${sel && sel.id === id ? ' sh-on' : ''}" role="button" aria-label="${shEsc(r.name)}" onclick="shPick('${id}')"><rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="4"/>${t}</g>`
      : `<g class="sh-b no"><rect x="${x + 1}" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="4"/>${t}</g>`;
  };
  const extra = todo.filter(r => !shOnMap(r.id));
  return `<div class="sh-now">${sel ? `<div class="sh-lab">${!by[shSel] ? '下一架' : '選到的貨架'}</div>${shRow(sel)}` : ''}
      <div class="sh-key"><i class="late"></i>該看了<i class="due"></i>這個月要挑<i class="ok"></i>挑過了<i class="no"></i>不用挑</div></div>
    ${shMap().map(z => `<div class="sh-zone"><b>${z.t}</b><svg viewBox="-3 -3 436 ${z.h + 6}">${z.b.map(box).join('')}</svg></div>`).join('')}
    ${extra.length ? `<div class="sh-lab">圖上沒有的貨架</div>${extra.map(shRow).join('')}` : ''}`;
}
async function shLoad() {
  try { const s = await shTimeout(shRef(shStore).get()); shCfg = shUse(s.exists ? s.data() : null); shDraw(); }
  catch (e) { console.warn('[即期品]', e); document.getElementById('shMain').innerHTML = '<div class="sh-empty">讀取失敗<br><button type="button" class="sh-btn" onclick="shLoad()">再試一次</button></div>'; }
}
/** 在交易裡改 last.{id}；fn(這架目前的紀錄) 回傳 { last, add, del }，丟錯＝不改 */
async function shChange(id, fn) {
  const ref = shRef(shStore), col = window.db.collection('stores').doc(shStore).collection('shelfChecks');
  await shTimeout(window.db.runTransaction(async t => {
    const s = await t.get(ref), c = shUse(s.exists ? s.data() : null);
    const last = { ...(c.last || {}) }, r = fn(last[id] || null, col);
    if (r.last) last[id] = r.last; else delete last[id];
    if (r.add) t.set(col.doc(r.last.ev), r.add);
    if (r.del) t.delete(col.doc(r.del));
    const same = s.exists && s.data().layout === c.layout;
    if (same) t.update(ref, { last }); else t.set(ref, { layout: c.layout, shelves: c.shelves, last }); // 還沒存過、或存的是舊配置 → 整份換新
    shCfg = { ...c, last };
  }));
}
async function shTick(id, btn) {
  if (shBusy) return; shBusy = true; if (btn) btn.disabled = true;
  const name = (shCfg.shelves.find(s => s.id === id) || {}).name || '', today = shToday();
  try {
    await shChange(id, (cur, col) => {
      const st = shState(cur, today);
      if (st.st === 'ok') throw Object.assign(new Error('done'), { by: cur.by });
      const ev = col.doc().id, prev = cur ? { ...cur } : null; if (prev) delete prev.prev; // 只留一層，文件才不會越長越大
      const rec = { date: today, from: st.from, thru: st.to, by: shMe() };
      return { last: { ...rec, ev, prev }, add: { ...rec, shelfId: id, name, empName: shUser.empName || '', at: new Date().toISOString() } };
    });
    shToast(`✅ ${name} 挑完了`); shSel = ''; shDraw(); // 回到自動：圖上框出下一架
  } catch (e) {
    if (e.by !== undefined) { shToast(`${name} ${e.by} 已經勾了`); await shLoad(); }
    else { console.warn('[即期品] 打勾失敗', e); shToast('❌ 沒存到，請檢查網路再勾一次'); await shLoad(); }
  }
  shBusy = false;
}
async function shUndo(id) {
  const s = shCfg.shelves.find(x => x.id === id), l = shCfg.last[id];
  if (shBusy || !l || !(await uiConfirm(`取消「${s.name}」${shMd(l.date)} ${l.by} 的勾？`))) return;
  shBusy = true;
  try {
    await shChange(id, cur => { if (!cur || cur.ev !== l.ev) throw new Error('changed'); return { last: cur.prev || null, del: cur.ev }; });
    shToast('已取消'); shDraw();
  } catch (e) { console.warn('[即期品] 取消失敗', e); shToast('❌ 沒有取消成功，請再試一次'); await shLoad(); }
  shBusy = false;
}

// ───────── 貨架增減（店長以上）─────────
function shEdit() { if (!shCfg) return; shDraft = shCfg.shelves.map(s => ({ ...s })); shDrawEdit(); }
function shDrawEdit() {
  document.getElementById('shEditBtn').hidden = true;
  document.getElementById('shMain').innerHTML = shDraft.map((s, i) => `<div class="sh-ed ${s.off ? 'off' : ''}">
      <button type="button" class="sh-btn" aria-label="往上移" onclick="shMove(${i})" ${i ? '' : 'disabled'}>↑</button>
      <input value="${shEsc(s.name)}" placeholder="貨架名稱" maxlength="30" aria-label="貨架名稱" oninput="shDraft[${i}].name = this.value">
      <button type="button" class="sh-btn" onclick="shOff(${i})">${s.off ? '恢復' : '停用'}</button></div>`).join('') +
    `<button type="button" class="sh-btn" style="width:100%;" onclick="shAddShelf()">＋ 新增貨架</button>
    <div class="sh-foot"><button type="button" class="sh-btn" onclick="shCloseEdit()">不存</button><button type="button" class="sh-btn main" onclick="shSaveShelves()">儲存</button></div>`;
}
function shMove(i) { shDraft.splice(i - 1, 0, shDraft.splice(i, 1)[0]); shDrawEdit(); }
function shOff(i) { if (!shDraft[i].id) shDraft.splice(i, 1); else shDraft[i].off = !shDraft[i].off; shDrawEdit(); }
function shAddShelf() { shDraft.push({ id: '', name: '' }); shDrawEdit(); const a = document.querySelectorAll('.sh-ed input'); if (a.length) a[a.length - 1].focus(); }
function shCloseEdit() { shDraft = null; document.getElementById('shEditBtn').hidden = !shLead(); shDraw(); }
async function shSaveShelves() {
  if (shBusy) return;
  const names = shDraft.filter(s => !s.off).map(s => s.name.trim());
  if (names.some(n => !n)) { shToast('有貨架還沒填名稱'); return; }
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) { shToast(`「${dup}」重複了`); return; }
  shBusy = true;
  // 代號一旦給了就不變：改名、換順序，之前的紀錄還是跟著同一架
  let k = Math.max(0, ...shDraft.map(s => +(s.id || 'r0').slice(1) || 0));
  const shelves = shDraft.map(s => { const o = { id: s.id || 'r' + String(++k).padStart(2, '0'), name: s.name.trim() }; if (s.off) o.off = true; return o; });
  try {
    await shTimeout(shRef(shStore).set({ layout: shLayout(), shelves, shelvesBy: shMe(), shelvesAt: new Date().toISOString() }, { merge: true })); // 不動 last：別人同時在打勾也不會被洗掉
    shToast('✅ 已儲存'); shCloseEdit(); await shLoad();
  } catch (e) { console.warn('[即期品] 貨架儲存失敗', e); shToast('❌ 沒存到，請再試一次'); }
  shBusy = false;
}
function shBack() { if (shDraft) { shCloseEdit(); return; } location.href = 'home.html'; }

window.onload = () => {
  try { shUser = JSON.parse(localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser')); } catch (e) {}
  const u = firebase.auth().onAuthStateChanged(fb => {
    u();
    if (!fb || !shUser) { location.replace('home.html'); return; }
    shStore = shStores().includes(shUser.store) ? shUser.store : ['owner', 'admin'].includes(shUser.permission) ? shStores()[0] : '';
    if (!shStore) { location.replace('home.html'); return; }
    document.getElementById('shEditBtn').hidden = !shLead();
    shLoad();
  });
};
// 切回 App 時重讀：別人剛勾的要看得到（編輯貨架中不動）
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && shStore && !shDraft && !shBusy) shLoad(); });
