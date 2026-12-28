// 即期品檢查頁（2026-12-28；先限美德）。規則在 shelf-check-core.js。
// 打勾、取消都走交易：兩個人同時勾同一架不會記兩次；沒網路會直接說沒存到（不可以畫面打勾、資料沒進去）。
let shUser = null, shStore = '', shCfg = null, shBusy = false, shDraft = null;
const shEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shMd = d => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const shLead = () => ['manager', 'owner', 'admin'].includes(shUser?.permission);
const shMe = () => shUser.displayName || shUser.empName || '';
const shTimeout = (p, ms = 15000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('連線逾時')), ms))]); // Firestore 沒有逾時
let _shT;
function shToast(m) { const e = document.getElementById('shToast'); e.textContent = m; e.classList.add('show'); clearTimeout(_shT); _shT = setTimeout(() => e.classList.remove('show'), 2600); }

function shDraw() {
  const { todo, done } = shRows(shCfg, shToday()), all = todo.length + done.length, today = shToday();
  const seen = r => r.last ? `上次 ${shMd(r.last.date)} ${shEsc(r.last.by)}` : '還沒看過';
  document.getElementById('shMain').innerHTML = `
    <div class="sh-sum">${todo.length ? `還有 ${todo.length} 架沒挑` : '✅ 這一輪都挑完了'}
      <div class="sh-bar"><i style="width:${all ? Math.round(done.length / all * 100) : 0}%"></i></div></div>
    ${todo.map(r => `<div class="sh-row ${r.st}"><div class="sh-t"><b>${shEsc(r.name)}</b><span>挑 ${shMonths(r.from, r.to)}到期＋清潔</span><small>${seen(r)}</small></div>
      <button type="button" class="sh-tick" aria-label="${shEsc(r.name)} 已挑完並清潔" onclick="shTick('${r.id}', this)">✓</button></div>`).join('')}
    ${done.length ? `<details ${todo.length ? '' : 'open'}><summary>已挑過 ${done.length} 架</summary>${done.map(r => `<div class="sh-row ok"><div class="sh-t"><b>${shEsc(r.name)}</b><small>${seen(r)}・已挑到 ${+r.last.thru.slice(5)} 月底，${+r.last.thru.slice(5)} 月再看</small></div>
      ${r.last.date === today || shLead() ? `<button type="button" class="sh-btn" onclick="shUndo('${r.id}')">取消</button>` : ''}</div>`).join('')}</details>` : ''}`;
}
async function shLoad() {
  try { const s = await shTimeout(shRef(shStore).get()); shCfg = s.exists ? s.data() : { shelves: shDefault(), last: {} }; shDraw(); }
  catch (e) { console.warn('[即期品]', e); document.getElementById('shMain').innerHTML = '<div class="sh-empty">讀取失敗<br><button type="button" class="sh-btn" onclick="shLoad()">再試一次</button></div>'; }
}
/** 在交易裡改 last.{id}；fn(這架目前的紀錄) 回傳 { last, add, del }，丟錯＝不改 */
async function shChange(id, fn) {
  const ref = shRef(shStore), col = window.db.collection('stores').doc(shStore).collection('shelfChecks');
  await shTimeout(window.db.runTransaction(async t => {
    const s = await t.get(ref), c = s.exists ? s.data() : { shelves: shDefault(), last: {} };
    const last = { ...(c.last || {}) }, r = fn(last[id] || null, col);
    if (r.last) last[id] = r.last; else delete last[id];
    if (r.add) t.set(col.doc(r.last.ev), r.add);
    if (r.del) t.delete(col.doc(r.del));
    if (s.exists) t.update(ref, { last }); else t.set(ref, { shelves: c.shelves, last });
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
    shToast(`✅ ${name} 挑完了`); shDraw();
  } catch (e) {
    if (e.by !== undefined) { shToast(`${name} ${e.by} 已經勾了`); await shLoad(); }
    else { console.warn('[即期品] 打勾失敗', e); shToast('❌ 沒存到，請檢查網路再勾一次'); await shLoad(); }
  }
  shBusy = false;
}
async function shUndo(id) {
  const s = shCfg.shelves.find(x => x.id === id), l = shCfg.last[id];
  if (shBusy || !l || !confirm(`取消「${s.name}」${shMd(l.date)} ${l.by} 的勾？`)) return;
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
  let k = Math.max(0, ...shDraft.map(s => +(s.id || 's0').slice(1) || 0));
  const shelves = shDraft.map(s => { const o = { id: s.id || 's' + String(++k).padStart(2, '0'), name: s.name.trim() }; if (s.off) o.off = true; return o; });
  try {
    await shTimeout(shRef(shStore).set({ shelves, shelvesBy: shMe(), shelvesAt: new Date().toISOString() }, { merge: true })); // 不動 last：別人同時在打勾也不會被洗掉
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
