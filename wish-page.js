// 許願・回報（2027-01-01）：員工寫想要的功能、哪裡不好用、東西壞了；只有本人和系統管理員看得到（firestore.rules wishes／wishShots）。
// 截圖另存 wishShots/{同一個 id}，結案 90 天後由 scheduledDailyCleanup 刪除；通知由雲端函式 onWish 發。
const WS_KIND = { idea: ['✨', '想要新功能', '例如：希望班表可以加到手機行事曆'], ux: ['🤔', '哪裡不好用', '例如：某一頁的字太小，看不清楚'], bug: ['🔧', '東西壞了', '哪一頁、按了什麼、出現什麼畫面'] };
const WS_STATUS = { new: '收到', doing: '會做', done: '做好了', skip: '先不做' };
const WS_REPLY = { doing: '謝謝你提出來，這個會做，好了再通知你。', done: '做好了，把 App 關掉重開就會更新。', skip: '謝謝你提出來，目前先不做，之後再考慮。' };
const WS_MAX = 500;
let wsUid = '', wsMe = null, wsAdmin = false, wsTab = '', wsItems = null, wsKind = '', wsText = '', wsShot = '', wsBusy = false, wsEdit = null;

const wsEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const wsMs = t => (t && t.toMillis ? t.toMillis() : Date.now());
const wsDay = t => { const d = new Date(wsMs(t)); return `${d.getMonth() + 1}/${d.getDate()}`; };
const wsWait = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('連線逾時')), 15000))]);   // Firestore 沒有逾時
/** 管理員分頁：還沒處理／會做／結束 */
const wsGroup = s => (s === 'new' ? 'todo' : s === 'doing' ? 'doing' : 'end');
function wsToast(m) { const t = document.getElementById('wsToast'); t.textContent = m; t.hidden = false; clearTimeout(wsToast.t); wsToast.t = setTimeout(() => { t.hidden = true; }, 3200); }

async function wsLoad() {
  const col = window.db.collection('wishes');
  const snap = await wsWait((wsAdmin ? col : col.where('uid', '==', wsUid)).get());
  wsItems = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => wsMs(b.createdAt) - wsMs(a.createdAt));
}
function wsTabs() {
  const mine = wsItems.filter(x => x.uid === wsUid).length, n = g => wsItems.filter(x => wsGroup(x.status) === g).length;
  const t = wsAdmin ? [['todo', `還沒處理 ${n('todo')}`], ['doing', `會做 ${n('doing')}`], ['end', `結束 ${n('end')}`], ['write', '我要寫']] : [['write', '我要寫'], ['mine', `我寫過的 ${mine}`]];
  document.getElementById('wsTabs').innerHTML = t.map(([k, l]) => `<button type="button" class="${wsTab === k ? 'on' : ''}" aria-pressed="${wsTab === k}" onclick="wsGo('${k}')">${l}</button>`).join('');
}
function wsGo(t) { wsTab = t; wsEdit = null; wsDraw(); }
function wsDraw() {
  wsTabs();
  const el = document.getElementById('wsBody');
  if (wsTab === 'write') { el.innerHTML = wsForm(); return; }
  const list = wsItems.filter(x => (wsAdmin ? wsGroup(x.status) === wsTab : x.uid === wsUid));
  el.innerHTML = list.map(wsCard).join('') || `<div class="ws-empty">${wsAdmin ? '這裡沒有項目' : '還沒寫過<br>想到什麼都可以寫'}</div>`;
}
function wsForm() {
  return `<div class="ws-card"><span class="ws-lab">想說哪一種？</span>
    <div class="ws-kinds">${Object.entries(WS_KIND).map(([k, v]) => `<button type="button" class="${wsKind === k ? 'on' : ''}" aria-pressed="${wsKind === k}" onclick="wsPick('${k}')"><i aria-hidden="true">${v[0]}</i>${v[1]}</button>`).join('')}</div>
    <label class="ws-lab" for="wsTextIn">寫下來</label>
    <textarea id="wsTextIn" rows="4" maxlength="${WS_MAX}" placeholder="${wsKind ? WS_KIND[wsKind][2] : ''}" oninput="wsText=this.value">${wsEsc(wsText)}</textarea>
    ${wsShot ? `<img class="ws-pic" src="${wsShot}" alt="要附上的截圖"><button type="button" class="ws-img" style="margin-bottom:14px" onclick="wsShot='';wsDraw()">拿掉截圖</button>`
    : '<button type="button" class="ws-shot" onclick="document.getElementById(\'wsFile\').click()">📷 附截圖（可不附）</button>'}
    <input type="file" id="wsFile" accept="image/*" hidden onchange="wsFilePick(this.files[0])">
    <button type="button" class="ws-main" id="wsSend" onclick="wsSubmit()">送出</button>
    <p class="ws-note">只有系統管理員看得到，會顯示你的名字。<br>薪資、排班問題請直接找店長。</p></div>`;
}
function wsPick(k) { wsKind = k; wsDraw(); }
async function wsFilePick(f) {
  if (!f) return;
  try { wsShot = await wsCompress(f); } catch (e) { wsToast('❌ ' + e.message); }
  wsDraw();
}
// 壓到一份文件放得下（規則上限 700,000 字）；同時去掉照片裡的拍攝地點
async function wsCompress(file) {
  const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('讀不到這張圖')); i.src = URL.createObjectURL(file); });
  let side = 1600, q = 0.8, url = '';
  for (let k = 0; k < 8; k++) {
    const s = Math.min(1, side / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    url = c.toDataURL('image/jpeg', q);
    if (url.length <= 680000) break;
    if (q > 0.6) q -= 0.1; else side = Math.round(side * 0.8);
  }
  URL.revokeObjectURL(img.src);
  if (url.length > 680000) throw new Error('圖片太大，換一張試試');
  return url;
}
async function wsSubmit() {
  const text = wsText.trim();
  if (wsBusy) return;
  if (!wsKind) { wsToast('先選一種'); return; }
  if (!text) { wsToast('寫一句話再送出'); return; }
  wsBusy = true; const btn = document.getElementById('wsSend'); btn.disabled = true; btn.textContent = '送出中…';
  const ref = window.db.collection('wishes').doc(), b = window.db.batch();
  b.set(ref, { uid: wsUid, empName: wsMe.empName || '', store: wsMe.store || '', kind: wsKind, text, hasShot: !!wsShot, status: 'new', createdAt: firebase.firestore.FieldValue.serverTimestamp() });
  if (wsShot) b.set(window.db.collection('wishShots').doc(ref.id), { uid: wsUid, img: wsShot });
  try {
    await wsWait(b.commit());
    wsText = ''; wsKind = ''; wsShot = '';
    await wsLoad().catch(() => {});
    wsGo(wsAdmin ? 'todo' : 'mine'); wsToast('✅ 已送出，有回覆會通知你');
  } catch (e) {
    console.warn('[許願]', e);
    // 逾時不代表沒送到：先重讀，看到了就當成功，避免重送成兩筆
    await wsLoad().catch(() => {});
    if (wsItems.some(x => x.id === ref.id)) { wsText = ''; wsKind = ''; wsShot = ''; wsGo(wsAdmin ? 'todo' : 'mine'); wsToast('✅ 已送出'); }
    else { wsDraw(); wsToast('❌ 沒有送出，請確認網路再試一次'); }
  }
  wsBusy = false;
}
function wsCard(x) {
  const k = WS_KIND[x.kind] || ['•', '其他'], own = !wsAdmin;
  const who = own ? `${k[0]} ${k[1]}・${wsDay(x.createdAt)}` : `${wsEsc(x.dispName || x.empName || '（沒有名字）')}・${wsEsc(x.store || '不分店')}・${wsDay(x.createdAt)}`;
  const tag = own ? `<span class="ws-st ${wsEsc(x.status)}">${WS_STATUS[x.status] || ''}</span>` : `<span class="ws-st ${x.kind === 'bug' ? 'doing' : ''}">${k[0]} ${k[1]}</span>`;
  const ed = wsEdit && wsEdit.id === x.id ? wsEdit : null;
  return `<div class="ws-card"><div class="ws-top"><span>${who}</span>${tag}</div><p class="ws-text">${wsEsc(x.text)}</p>
    ${x.hasShot ? `<button type="button" class="ws-img" data-id="${wsEsc(x.id)}" onclick="wsShow(this.dataset.id,this)">📷 看截圖</button>` : ''}
    ${x.reply && !ed ? `<div class="ws-reply"><b>${own ? '管理員' : '你的回覆'}：</b>${wsEsc(x.reply)}</div>` : ''}
    ${own ? '' : `<div class="ws-acts">${['doing', 'done', 'skip'].map(s => `<button type="button" class="${(ed ? ed.status : x.status) === s ? 'on' : ''}" aria-pressed="${(ed ? ed.status : x.status) === s}" data-id="${wsEsc(x.id)}" onclick="wsAct(this.dataset.id,'${s}')">${WS_STATUS[s]}</button>`).join('')}</div>
    ${ed ? `<div class="ws-edit"><textarea rows="2" maxlength="${WS_MAX}" aria-label="回覆內容" oninput="wsEdit.reply=this.value">${wsEsc(ed.reply)}</textarea><button type="button" class="ws-main" onclick="wsReply(this)">回覆並通知對方</button></div>` : ''}`}</div>`;
}
/** 按狀態先帶一句罐頭回覆；自己改過的字不蓋掉 */
function wsAct(id, s) {
  const typed = wsEdit && wsEdit.id === id && wsEdit.reply.trim() && !Object.values(WS_REPLY).includes(wsEdit.reply) ? wsEdit.reply : '';
  wsEdit = { id, status: s, reply: typed || WS_REPLY[s] }; wsDraw();
}
async function wsReply(btn) {
  if (wsBusy || !wsEdit) return;
  const { id, status } = wsEdit, reply = wsEdit.reply.trim();
  if (!reply) { wsToast('寫一句回覆再送出'); return; }
  wsBusy = true; btn.disabled = true;
  try {
    await wsWait(window.db.collection('wishes').doc(id).update({ status, reply, repliedAt: firebase.firestore.FieldValue.serverTimestamp() }));
    Object.assign(wsItems.find(x => x.id === id), { status, reply });
    wsEdit = null; wsDraw(); wsToast('✅ 已回覆');
  } catch (e) { console.warn('[許願] 回覆', e); btn.disabled = false; wsToast('❌ 回覆沒有存到，請再試一次'); }
  wsBusy = false;
}
async function wsShow(id, btn) {
  btn.disabled = true; btn.textContent = '讀取中…';
  try {
    const d = await wsWait(window.db.collection('wishShots').doc(id).get()), src = d.exists ? d.data().img : '';
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(src)) throw new Error('沒有圖');
    const i = new Image(); i.className = 'ws-pic'; i.alt = '附上的截圖'; i.src = src; btn.replaceWith(i);
  } catch (e) { btn.disabled = false; btn.textContent = '讀不到截圖，再按一次'; }
}
window.addEventListener('load', () => {
  let cur = null; try { cur = JSON.parse(localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser') || 'null'); } catch (e) { /* 壞掉當沒登入 */ }
  const off = firebase.auth().onAuthStateChanged(async fb => {
    off();
    if (!fb || !cur) { location.replace('home.html'); return; }
    wsUid = fb.uid;
    try {
      // 名字、門市以雲端的為準：規則會核對，寫錯送不出去
      const u = await wsWait(window.db.collection('users').doc(wsUid).get()); wsMe = u.data() || {};
      wsAdmin = wsMe.permission === 'admin' && cur.permission === 'admin';   // 角色預覽時看到的是那個身分的畫面
      await wsLoad();
      if (wsAdmin) {
        const us = await wsWait(window.db.collection('users').get()), name = {};
        us.forEach(d => { name[d.id] = d.data().displayName || ''; }); wsItems.forEach(x => { x.dispName = name[x.uid]; });
      }
      wsGo(wsAdmin ? 'todo' : new URLSearchParams(location.search).get('tab') === 'mine' ? 'mine' : 'write');
    } catch (e) { console.warn('[許願]', e); document.getElementById('wsBody').innerHTML = '<div class="ws-empty">讀取失敗，請關掉再開一次</div>'; }
  });
});
