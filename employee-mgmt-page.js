// ===== 狀態 =====
if (typeof hpClearLeaveCache === 'function') hpClearLeaveCache();   // 這頁可能改到特補休 → 首頁提醒重算（2026-12-07）
let currentUser = null;
let appConfig = { stores: [] };

const ROLE_LABELS = { 工讀: '工讀生', 正職: '正職員工', 副店長: '副店長', 店長: '店長' };
const PERM_LABELS = { employee: '👤 員工', manager: '🏪 店長', owner: '👑 加盟主', admin: '⚙️ 系統管理者' };

const canManageEmployee = () => ['manager','owner','admin'].includes(currentUser?.permission);
const canOwner = () => ['owner','admin'].includes(currentUser?.permission);

// ===== 工具 =====
function showLoading(txt) {
  const el = document.getElementById('loadingOverlay');
  el.classList.add('active');
  document.getElementById('loadingText').textContent = txt || '載入中...';
}
function hideLoading() { document.getElementById('loadingOverlay').classList.remove('active'); }
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}
function openModal(id)  { document.getElementById(id).classList.add('active'); }
function closeModal(id) { document.getElementById(id).classList.remove('active'); }

// ===== 初始化 =====
window.onload = async () => {
  showLoading('驗證登入...');
  const saved = localStorage.getItem('currentUser') || sessionStorage.getItem('currentUser');
  if(!saved) { window.location.replace('home.html'); return; }
  try { currentUser = JSON.parse(saved); } catch { window.location.replace('home.html'); return; }

  try {
    const snap = await window.db.collection('settings').doc('globalConfig').get();
    if(snap.exists) appConfig = snap.data();
  } catch(e) {}

  // URL 參數：mode=self 強制顯示個人視圖
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode');

  if(canManageEmployee() && mode !== 'self') {
    document.getElementById('pageTitle').textContent = '員工管理';
    document.getElementById('adminView').style.display = 'block';
    const defaultStore = currentUser.store || (appConfig.stores && appConfig.stores[0]) || '';
    await loadEmpAdminList(defaultStore);
  } else {
    document.getElementById('pageTitle').textContent = '帳號管理';
    document.getElementById('selfView').style.display = 'block';
    loadSelfView();
  }

  hideLoading();
};

// 本人到職日：特休帳本優先（調店會改掉門市那筆的 startDate），沒有才用門市員工資料；跟查看薪水、首登確認同一套
async function loadSelfHireDate() {
  const emp = currentUser.empName, store = currentUser.store;
  if(!emp || !store) return; // 沒綁門市的帳號沒有到職日，整列不顯示
  const el = document.getElementById('selfHireInfo');
  document.getElementById('selfHireRow').style.display = '';
  try {
    const lv = await lvLeavesSnap(emp, new Date().getFullYear());
    let d = (lv.exists && lv.data().hireDate) || '';
    if(!d) {
      const es = await window.db.collection('stores').doc(store).collection('employees').doc(emp).get();
      d = (es.exists && es.data().startDate) || '';
    }
    const first = (lv.exists && lv.data().firstHireDate) || '';
    el.textContent = d ? d.replace(/-/g, '/') + (first ? `（轉正；最早到職 ${first.replace(/-/g, '/')}）` : '') : '尚未登記，請洽店長';
    document.getElementById('selfTimelineBtn').style.display = '';
  } catch(e) { console.warn('到職日讀取失敗', e); el.textContent = '讀取失敗，請重新整理'; }
}

function _opName() { return currentUser?.displayName || currentUser?.empName || ''; }

/** 存轉正日（空字串＝取消還沒生效的轉正）。最早到職日不動，特休年資讀取時才換（leave-rules.js lvEffHire） */
async function _saveRegular(empName, date, force) {
  const y = String(new Date().getFullYear()), lv = await lvLeavesSnap(empName, y), d = lv.exists ? lv.data() : {}, old = d.regularDate || '';
  if(!date && (!old || (old <= lvLocalYmd() && !force))) return;   // 已經生效的轉正，不會因為後來轉回工讀就消失
  const first = d.firstHireDate || d.hireDate || '', ref = window.db.collection('employees').doc(empName).collection('leaves').doc(y);
  // 今年還沒有這份文件 → 統計欄一起放 0，不然健檢會當成跟帳本對不上
  const zero = (await ref.get()).exists ? {} : { usedAnnual: 0, earnedComp: 0, usedComp: 0 };
  await ref.set({ ...zero, ...(first ? { hireDate: first } : {}), regularDate: date || firebase.firestore.FieldValue.delete() }, { merge: true });
  if(!date) for(let i = 1; i <= 5; i++) {   // 去年以前存的也要清，不然會再被沿用
    const p = await ref.parent.doc(String(+y - i)).get(); if(p.exists && p.data().regularDate) await p.ref.update({ regularDate: firebase.firestore.FieldValue.delete() });
  }
  if(old && old !== date) await etUnlog(empName, 'regular', old);
  if(date) await etLog(empName, 'regular', date, '轉正', _opName());
}

// ===== 到職與異動時間軸（emp-timeline.js）=====
let _tlEmp = null;
async function openTimeline(empId, dispName) {
  _tlEmp = { id: empId, name: dispName || empId };
  const body = document.getElementById('timelineBody'), fix = document.getElementById('timelineFix');
  document.getElementById('timelineTitle').textContent = `${_tlEmp.name} 的異動紀錄`;
  body.innerHTML = '<p class="et-empty">讀取中…</p>'; fix.style.display = 'none';
  openModal('timelineModal');
  try {
    const t = await etLoad(empId, (appConfig.stores || []).filter(s => s !== '人力支援'));
    if(_tlEmp.id !== empId) return;
    _tlEmp.data = t;
    body.innerHTML = etHtml(t.list);
    fix.style.display = canOwner() && (t.regular || (t.role && t.role !== '工讀')) ? '' : 'none';
    fix.textContent = t.regular ? '修改轉正日' : t.converted ? '⚠️ 補登轉正日（特休才會從轉正日算）' : '補登轉正日';
  } catch(e) { console.warn('時間軸讀取失敗', e); body.innerHTML = '<p class="et-empty">讀取失敗，請關掉再開一次</p>'; }
}
async function fixRegular() {
  const e = _tlEmp, t = e && e.data; if(!t || !canOwner()) return;
  const guess = t.regular || ((t.list.filter(x => x.type === 'regular').pop() || {}).date) || lvLocalYmd();
  const v = await uiPrompt(`${e.name} 的轉正日\n\n特休會改從這天算年資。${t.regular ? '清空＝取消，改回從最早到職日算。' : ''}`, guess);
  if(v === null || v === t.regular) return;
  if(v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || (t.first && v <= t.first))) { showToast(`⚠️ 轉正日要晚於到職日 ${t.first}`); return; }
  if(!v && !t.regular) return;
  if(!(await uiConfirm(`${v ? `特休年資改從 ${v} 起算？` : `特休年資改回從 ${t.first} 起算？`}\n已經建立的特休批次不會跟著改，請到「特休管理」確認天數。`, { ok: '儲存' }))) return;
  showLoading('儲存中...');
  try { await _saveRegular(e.id, v, true); showToast('✅ 已更新'); await openTimeline(e.id, e.name); }
  catch(err) { showToast('❌ 儲存失敗：' + err.message); }
  hideLoading();
}

// ===== 個人資料視圖 =====
function loadSelfView() {
  const dName = currentUser.displayName || currentUser.empName || '使用者';
  document.getElementById('selfAvatar').textContent = dName ? dName[0] : '👤';
  document.getElementById('selfName').textContent = dName;
  document.getElementById('selfRole').textContent = ROLE_LABELS[currentUser.role] || currentUser.role || '管理者';
  document.getElementById('selfStore').textContent = currentUser.store || '全門市';
  document.getElementById('selfUsername').textContent = currentUser.ID || currentUser.username || '';
  document.getElementById('selfNameInfo').textContent = dName;
  document.getElementById('selfRoleInfo').textContent = ROLE_LABELS[currentUser.role] || currentUser.role || '管理者';
  document.getElementById('selfStoreInfo').textContent = currentUser.store || '全門市（無綁定）';
  loadSelfHireDate();
  const linkStatus = currentUser.linked
    ? `🔗 已連動排班系統（${currentUser.empName}）`
    : `⚠️ 未連動排班系統`;
  const storeEl = document.getElementById('selfStoreInfo');
  const existing = storeEl.nextElementSibling;
  if(existing && existing.dataset.linkStatus) existing.remove();
  const div = document.createElement('div');
  div.dataset.linkStatus = '1';
  div.style.cssText = `font-size:12px; color:${currentUser.linked?'var(--accent)':'var(--warn)'}; margin-top:6px; font-weight:600;`;
  div.textContent = linkStatus;
  storeEl.insertAdjacentElement('afterend', div);

  // Google 綁定狀態
  const fbUser = firebase.auth().currentUser;
  const googleProvider = fbUser?.providerData?.find(p => p.providerId === 'google.com');
  const statusEl = document.getElementById('googleBindStatus');
  const bindBtn = document.getElementById('googleBindBtn');
  const unbindBtn = document.getElementById('googleUnbindBtn');
  if(googleProvider) {
    statusEl.innerHTML = `<span style="color:var(--accent); font-weight:700;">✅ 已綁定</span><br><span style="font-size:12px;">${googleProvider.email}</span>`;
    unbindBtn.style.display = 'block';
  } else {
    statusEl.innerHTML = `<span style="color:var(--warn); font-weight:700;">未綁定</span><br><span style="font-size:12px; color:var(--text-muted);">綁定後可使用 Google 快速登入</span>`;
    bindBtn.style.display = 'block';
  }

}

async function doSelfGoogleBind() {
  try {
    await authLinkGoogle();
    showToast('✅ Google 帳號綁定成功');
    loadSelfView();
  } catch(e) {
    if(e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request') return;
    showToast('❌ ' + (e.code === 'auth/credential-already-in-use' ? '此 Google 帳號已被其他工號使用' : e.message));
  }
}

async function doSelfGoogleUnbind() {
  if(!(await uiConfirm('確認解除 Google 帳號綁定？\n解除後將無法使用 Google 快速登入。'))) return;
  try {
    await authUnlinkGoogle();
    showToast('✅ 已解除 Google 綁定');
    loadSelfView();
  } catch(e) {
    showToast('❌ ' + e.message);
  }
}

// ===== 員工帳號列表 =====
async function loadEmpAdminList(store) {
  showLoading('載入員工資料...');
  try {
    const tabsEl = document.getElementById('empStoreTabs');
    // ✅ 只有加盟主/admin 才能切換門市；店長只能看自己的門市
    const isMultiStore = canOwner();
    const visibleStores = isMultiStore ? (appConfig.stores || []) : [currentUser.store || store];

    if(isMultiStore && visibleStores.length > 1) {
      tabsEl.style.display = 'flex';
      tabsEl.innerHTML = visibleStores.map(s =>
        `<div class="store-tab ${s===store?'active':''}" onclick="loadEmpAdminList('${s}')">${s}</div>`
      ).join('');
    } else {
      tabsEl.style.display = 'none';
      tabsEl.innerHTML = `<div class="store-tab active">${store}</div>`;
    }

    const [empSnap, accSnap, pendingAccSnap] = await Promise.all([
      window.db.collection('stores').doc(store).collection('employees').orderBy('sortKey').get().catch(() =>
        window.db.collection('stores').doc(store).collection('employees').get()
      ),
      window.db.collection('account').where('store','==',store).get().catch(()=>null),
      // 同時撈待調入此門市的帳號（store 尚未更新但 pendingStore 已指向此店）
      window.db.collection('account').where('pendingStore','==',store).get().catch(()=>null)
    ]);

    const accounts = {};
    if(accSnap) accSnap.forEach(d => { accounts[d.data().empName] = d.data(); });
    if(pendingAccSnap) pendingAccSnap.forEach(d => {
      const data = d.data();
      if(!accounts[data.empName]) accounts[data.empName] = data;
    });

    const listEl = document.getElementById('empAdminList');
    listEl.innerHTML = '';

    const emps = [];
    empSnap.forEach(d => emps.push({ id: d.id, ...d.data() }));
    const active = emps.filter(empListed);
    if(!active.length) {
      listEl.innerHTML = '<div style="text-align:center; color:var(--text-muted); padding:32px 0;">尚無在職員工</div>';
      hideLoading(); return;
    }

    // ✅ 批次讀取到職日（從 employees/{empName}/leaves/{year}.hireDate）
    const year = new Date().getFullYear().toString();
    const hireDateMap = {};
    await Promise.all(active.map(async emp => {
      try {
        const snap = await lvLeavesSnap(emp.id, year);
        if(snap.exists && snap.data().hireDate) {
          const h = snap.data(); hireDateMap[emp.id] = h.hireDate + (h.firstHireDate ? ' 轉正' : '');
        }
      } catch(e) {}
    }));

    active.forEach((emp, idx) => {
      const acc = accounts[emp.id];
      const dName = acc?.displayName || emp.id;
      const isRetired = emp.status === '離職'; // 登記了離職、離職日還沒到
      const roleColor = emp.role === '店長' ? '#9334e6' : emp.role === '正職' ? '#34a853' : '#1a73e8';
      const isFirst = idx === 0;
      const isLast  = idx === active.length - 1;

      const row = document.createElement('div');
      row.className = 'emp-row';
      row.innerHTML = `
        <div class="emp-avatar" style="background:linear-gradient(135deg,${roleColor},${roleColor}cc);flex-shrink:0;">${dName[0]}</div>
        <div class="emp-info" style="flex:1;min-width:0;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="emp-name" style="font-size:15px;">${dName}</span>
            <span style="font-size:12px;background:#f1f3f4;padding:2px 7px;border-radius:20px;font-weight:700;color:#555;">${emp.role||''}</span>
            ${isRetired ? `<span style="font-size:12px;background:#fce8e6;padding:2px 7px;border-radius:20px;font-weight:700;color:var(--danger);">${+emp.retireDate.slice(5,7)}/${+emp.retireDate.slice(8,10)} 離職</span>` : ''}
            <span data-push-off="${emp.id}" hidden style="font-size:12px;background:#fff1e0;padding:2px 7px;border-radius:20px;font-weight:700;color:#a14a00;">🔕 未開通知</span>
          </div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px;">
            📅 ${hireDateMap[emp.id] ? hireDateMap[emp.id] : '未設到職日'}
            ${acc ? `<br>🔐 ${acc.ID || acc.username || '--'} · <span style="color:${acc.permission==='admin'?'var(--danger)':acc.permission==='owner'?'#9334e6':acc.permission==='manager'?'var(--primary)':'var(--text-muted)'}">${PERM_LABELS[acc.permission]||'員工'}</span>` : '<span style="color:var(--warn);">⚠️ 未設帳號</span>'}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
          <div style="display:flex;flex-direction:column;gap:4px;">
            <button onclick="moveEmp('${store}','${emp.id}',-1)"
              style="background:${isFirst?'#f8fafc':'#e8f0fe'};border:1.5px solid ${isFirst?'#e2e8f0':'#bfdbfe'};border-radius:6px;width:40px;height:32px;font-size:12px;cursor:${isFirst?'default':'pointer'};color:${isFirst?'#ccc':'var(--primary)'};font-weight:900;line-height:1;"
              ${isFirst?'disabled':''}>▲</button>
            <button onclick="moveEmp('${store}','${emp.id}',1)"
              style="background:${isLast?'#f8fafc':'#e8f0fe'};border:1.5px solid ${isLast?'#e2e8f0':'#bfdbfe'};border-radius:6px;width:40px;height:32px;font-size:12px;cursor:${isLast?'default':'pointer'};color:${isLast?'#ccc':'var(--primary)'};font-weight:900;line-height:1;"
              ${isLast?'disabled':''}>▼</button>
          </div>
          <button class="emp-action-btn" onclick="openAccountModal('${emp.id}','${store}')">${acc ? '編輯' : '設帳號'}</button>
          <button class="emp-action-btn more" aria-label="${dName} 的其他操作" onclick="openEmpMore('${emp.id}','${store}',${isRetired},'${dName}')">⋯</button>
        </div>`;
      listEl.appendChild(row);
    });
    markPushOff(store, accounts); // 背景讀，不擋清單
  } catch(e) {
    showToast('❌ 載入失敗：' + e.message);
  }
  hideLoading();
}

// 還沒開推播的人標「🔕 未開通知」，店長看了直接請本人開；沒有帳號的不標；查不到就不標，不影響清單
async function markPushOff(store, accounts) {
  try {
    const r = await firebase.app().functions('asia-east1').httpsCallable('pushStatus')({ store });
    const off = new Set((r.data && r.data.off) || []);
    document.querySelectorAll('#empAdminList [data-push-off]').forEach(el => {
      const n = el.dataset.pushOff; el.hidden = !(off.has(n) && accounts[n]);
    });
  } catch(e) { console.warn('推播狀態讀取失敗', e); }
}

// 列在「在職」清單的人：在職，或登記了離職但離職日還沒到。待調走的列在新門市，這裡不重複列
function empListed(e) { return e.status !== '調走' && !empGone(e); }

// ===== 員工排序（▲▼）=====
async function moveEmp(store, empId, direction) {
  showLoading('更新順序...');
  try {
    const snap = await window.db.collection('stores').doc(store).collection('employees').get();
    let emps = [];
    snap.forEach(d => {
      if(empListed(d.data()))
        emps.push({ id: d.id, sortKey: d.data().sortKey ?? 0 });
    });
    emps.sort((a, b) => a.sortKey - b.sortKey);

    const idx = emps.findIndex(e => e.id === empId);
    if(idx < 0) { hideLoading(); return; }

    // direction: -1 往上，1 往下
    const swapIdx = idx + direction;
    if(swapIdx < 0 || swapIdx >= emps.length) { hideLoading(); return; }

    // 交換兩個人的 sortKey
    const batch = window.db.batch();
    const aRef = window.db.collection('stores').doc(store).collection('employees').doc(emps[idx].id);
    const bRef = window.db.collection('stores').doc(store).collection('employees').doc(emps[swapIdx].id);
    batch.update(aRef, { sortKey: emps[swapIdx].sortKey });
    batch.update(bRef, { sortKey: emps[idx].sortKey });
    await batch.commit();

    await loadEmpAdminList(store);
    hideLoading();
  } catch(e) {
    showToast('❌ 排序失敗：' + e.message);
    hideLoading();
  }
}

// ===== 帳號設定 Modal =====
async function openAccountModal(empName, store) {
  document.getElementById('accountModalSub').textContent = `設定 ${empName} 的登入帳號`;
  document.getElementById('accountEmpStore').value = store;

  showLoading('讀取帳號資料...');
  try {
    const year = new Date().getFullYear().toString();
    const [accSnap, accPendingSnap, leavesSnap, storeEmpSnap] = await Promise.all([
      window.db.collection('account').where('empName','==',empName).where('store','==',store).limit(1).get(),
      // 待調入員工：store 尚未切換，用 pendingStore 查
      window.db.collection('account').where('empName','==',empName).where('pendingStore','==',store).limit(1).get().catch(()=>null),
      // ✅ 到職日存在 employees/{empName}/leaves/{year}.hireDate
      lvLeavesSnap(empName, year).catch(()=>null),
      window.db.collection('stores').doc(store).collection('employees').get()
    ]);

    // 填入現有帳號資料（優先用 store 完全匹配，其次用 pendingStore 匹配）
    let existingDoc = null;
    accSnap.forEach(d => existingDoc = { id:d.id, ...d.data() });
    if(!existingDoc && accPendingSnap) accPendingSnap.forEach(d => existingDoc = { id:d.id, ...d.data() });

    const _unEl = document.getElementById('accountUsername');
    _unEl.value = existingDoc?.ID || existingDoc?.username || '';
    // 已有工號 → 改工號＝把登入身分換綁到另一組帳號，只開放加盟主／admin（店長改不動 users 的 ID/empName，
    // 以前會「account 改了、users 沒改」只改一半 → 本人登入讀到舊店資料被擋。2026-10-09 實例）
    _unEl.dataset.orig = _unEl.value;
    _unEl.readOnly = !!_unEl.value && !canOwner();
    _unEl.title = _unEl.readOnly ? '已建立的工號只有加盟主／系統管理者能修改' : '';
    document.getElementById('accountDisplayName').value = existingDoc?.displayName || empName;
    document.getElementById('accountPassword').value = '';
    document.getElementById('accountPasswordConfirm').value = '';
    { const h = leavesSnap?.exists ? leavesSnap.data() : {}; document.getElementById('accountStartDate').value = (h.hireDate || '') + (h.firstHireDate ? `（轉正，最早 ${h.firstHireDate}）` : ''); }

    // 生日（選填）：讀不到就鎖住，免得把原本的資料蓋掉
    const bEl = document.getElementById('accountBirth');
    bEl.value = ''; bEl.disabled = false;
    if (_unEl.value) {
      try {
        const bu = await window.db.collection('users').where('ID','==',_unEl.value).limit(1).get();
        if (!bu.empty) { const b = await window.db.collection('empBirth').doc(bu.docs[0].id).get(); bEl.value = b.exists ? (b.data().birth || '') : ''; }
      } catch(e) { bEl.disabled = true; console.warn('讀取生日失敗', e); }
    }
    bEl.dataset.orig = bEl.value;

    // 填入門市員工下拉
    const empSelect = document.getElementById('accountEmpName');
    empSelect.innerHTML = '<option value="">-- 選擇對應的排班系統員工 --</option>';
    storeEmpSnap.forEach(d => {
      empSelect.innerHTML += `<option value="${d.id}" ${d.id===empName?'selected':''}>${d.id}</option>`;
    });

    // 連動類型
    const isLinked = existingDoc ? existingDoc.linked !== false : true;
    document.getElementById('linkTypeLinked').checked = isLinked;
    document.getElementById('linkTypeNew').checked = !isLinked;
    toggleLinkType();

    // 角色與權限
    const empData = storeEmpSnap.docs.find(d=>d.id===empName)?.data() || {};
    const currentRole = existingDoc?.role || empData.role || '工讀';
    document.getElementById('accountRole').value = currentRole;
    document.getElementById('accountRoleOriginal').value = currentRole;
    document.getElementById('roleEffectiveDate').value = '';
    document.getElementById('roleEffectiveDateField').style.display = 'none';
    applyRoleEffDateMode();

    // 計薪模式開關（僅加盟主/admin 可見可設）
    const canSetPay = ['owner','admin'].includes(currentUser.permission);
    document.getElementById('payModeField').style.display = canSetPay ? 'block' : 'none';
    document.getElementById('accountPayAsPart').checked = !!empData.payAsPartTime;
    document.getElementById('accountPayAsPart').dataset.orig = empData.payAsPartTime ? '1' : '';
    document.getElementById('accountHourlyWage').value = HOURLY_WAGE_DEFAULT;
    applyHourlyField();

    // 顯示待生效職稱資訊
    const pendingRoleEl = document.getElementById('pendingRoleInfo');
    if(existingDoc?.pendingRole && existingDoc?.roleChangeDate) {
      pendingRoleEl.style.display = 'block';
      pendingRoleEl.textContent = `⏳ 已設定：${existingDoc.roleChangeDate} 起轉為「${existingDoc.pendingRole}」`;
    } else {
      pendingRoleEl.style.display = 'none';
      pendingRoleEl.textContent = '';
    }

    const permSel = document.getElementById('accountPermission');
    const perms = [
      { v:'employee', l:'👤 員工' },
      { v:'manager',  l:'🏪 店長' },
      { v:'owner',    l:'👑 加盟主' },
      { v:'admin',    l:'⚙️ 系統管理者' }
    ];
    permSel.innerHTML = perms.map(p => `<option value="${p.v}" ${(existingDoc?.permission||'employee')===p.v?'selected':''}>${p.l}</option>`).join('');
    // 2026-09-16 資安收緊：權限只有加盟主／admin 能改（firestore.rules），店長看得到但不能動，免得存檔才被擋
    permSel.disabled = !canOwner();
    const permHint = document.getElementById('accountPermHint');
    if(permHint) permHint.style.display = canOwner() ? 'none' : 'block';

  } catch(e) { showToast('❌ 讀取失敗：' + e.message); }
  hideLoading();
  openModal('accountModal');
}

function toggleLinkType() {
  const isLinked = document.getElementById('linkTypeLinked').checked;
  document.getElementById('linkEmpGroup').style.display = isLinked ? 'block' : 'none';
  document.getElementById('newEmpGroup').style.display  = isLinked ? 'none'  : 'block';
}

/** 最早可轉換的年月：本月已經開始就只能下個月（計薪模式是整月旗標，不能回溯） */
function _earliestConvertYM() {
  const d = new Date();
  const past1st = d.getDate() > 1;
  d.setDate(1);
  if (past1st) d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}

/**
 * 生效日的輸入模式
 * 涉及「工讀」的異動（正職↔工讀）→ 改用月份選擇器，只能選年月、自動視為該月 1 號。
 *   Why：payAsPartTime 是整月一個旗標，月中轉換會整月用同一種模式計薪而算錯。
 *   用 month 而不是「選了日期再幫他改成 1 號」——後者會靜默改寫使用者的輸入，
 *   而且選當月任一天會被捲回「本月 1 號」＝回溯到已經上完班的月份（2026-08-28 回報）。
 * 其他職稱異動（如升店長）沒有這個限制，維持日期選擇器。
 */
function applyRoleEffDateMode() {
  const selected = document.getElementById('accountRole').value;
  const original = document.getElementById('accountRoleOriginal').value;
  const el = document.getElementById('roleEffectiveDate');
  const hint = document.getElementById('roleEffDateHint');
  const involvesPart = (selected === '工讀' || original === '工讀');
  if (involvesPart) {
    if (el.type !== 'month') { el.type = 'month'; el.value = ''; }
    const toRegular = original === '工讀' && selected !== '工讀';
    el.min = toRegular ? lvLocalYmd().slice(0,7) : _earliestConvertYM();   // 轉正可以從這個月起（整月照正職算薪）
    document.getElementById('roleRegularHint').style.display = toRegular ? '' : 'none';
    hint.style.display = '';
  } else {
    if (el.type !== 'date') { el.type = 'date'; el.value = ''; }
    el.removeAttribute('min');
    document.getElementById('roleRegularHint').style.display = 'none';
    hint.style.display = 'none';
  }
}

/** 讀生效日，統一回傳 YYYY-MM-DD（月份模式補成該月 1 號） */
function readRoleEffDate() {
  const el = document.getElementById('roleEffectiveDate');
  const v = el.value;
  if (!v) return '';
  return el.type === 'month' ? `${v}-01` : v;
}

function onRoleChange() {
  const selected = document.getElementById('accountRole').value;
  const original = document.getElementById('accountRoleOriginal').value;
  const field = document.getElementById('roleEffectiveDateField');
  // 只在有現有帳號（original 不為空）且職稱改變時顯示生效日
  field.style.display = (original && selected !== original) ? 'block' : 'none';
  applyRoleEffDateMode();
  if(field.style.display === 'none') document.getElementById('roleEffectiveDate').value = '';
  applyHourlyField();
}

// 主檔 wage 正職存月薪、工讀存時薪，轉工讀時一定要換成時薪（2026-11-01 月薪被當時薪乘工時，預估薪資 326 萬、首頁達標 675%）
const HOURLY_WAGE_DEFAULT = MinWage.of(_nextMonthFirst()).hour, HOURLY_WAGE_MAX = 1000;
function isConvertingToHourly() {
  const pay = document.getElementById('accountPayAsPart');
  const original = document.getElementById('accountRoleOriginal').value;
  const toPartRole = !!original && original !== '工讀' && document.getElementById('accountRole').value === '工讀';
  const payVisible = document.getElementById('payModeField').style.display !== 'none';
  return toPartRole || (payVisible && pay.checked && !pay.dataset.orig);
}
function applyHourlyField() {
  document.getElementById('accountHourlyField').style.display = isConvertingToHourly() ? 'block' : 'none';
}

/** 下個月 1 號（身份轉換未填生效日時的預設） */
function _nextMonthFirst() {
  const d = new Date(); d.setMonth(d.getMonth()+1, 1);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
}
// 新人都寫：到職日在未來 → 帳號先鎖打卡、補登、門市資料，到職日 00:00 自動解除（firestore.rules notPreStart）。
// 到職日已過也寫，事後改到職日才知道這是要跟著調的帳號（leave-page.js saveHireDate）；舊員工沒有這欄，不受影響。
function _preStartField(startDate) {
  return { preStartUntil: firebase.firestore.Timestamp.fromDate(new Date(`${startDate}T00:00:00+08:00`)) };
}

// 新人訊息：店長建好帳號後直接複製貼給新人。密碼只在這裡出現一次，關掉就看不到（系統不存明碼）
const APP_URL = 'https://glade9001.github.io/store-schedule/home.html?openExternalBrowser=1'; // 帶參數：從 LINE 點開才會跳到手機瀏覽器
function newHireText({ store, name, username, password, startDate }) {
  const d = startDate ? `${+startDate.slice(5, 7)}/${+startDate.slice(8)}` : '';
  const future = startDate && new Date(`${startDate}T00:00:00+08:00`) > new Date();
  return `${name} 你好，歡迎加入${store}！請先完成下面 3 步：

1️⃣ 登入
${APP_URL}
帳號：${username}
初始密碼：${password}
（第一次登入會請你改密碼）

2️⃣ 裝到手機桌面（建議）
・iPhone：用 Safari 開上面的連結，按下方「分享」→「加入主畫面」
・Android：用 Chrome 開，按右上角 ⋮ →「加到主畫面」或「安裝應用程式」

3️⃣ 開啟通知（建議）
從桌面圖示打開 App，看到邀請時按「開啟推播通知」，再選「允許」。
班表、缺卡、薪資簽收都靠通知提醒你。iPhone 要從桌面圖示打開才能開通知。
${future ? `\n你的到職日是 ${d}。到職前可以先劃休，打卡等功能到職當天才開放。\n` : ''}
有問題再問店長，謝謝！`;
}
function openNewHireMsg(info) {
  document.getElementById('newHireMsgText').value = newHireText(info);
  openModal('newHireMsgModal');
}
async function copyNewHireMsg() {
  const el = document.getElementById('newHireMsgText');
  try { await navigator.clipboard.writeText(el.value); }
  catch (e) { el.focus(); el.select(); document.execCommand('copy'); } // 舊版 iOS／LINE 內建瀏覽器沒有 clipboard
  showToast('✅ 已複製，直接貼給新人');
}

async function saveAccountSetting() {
  const store    = document.getElementById('accountEmpStore').value;
  const username = document.getElementById('accountUsername').value.trim().toUpperCase();
  const dispName = document.getElementById('accountDisplayName').value.trim();
  const pwd      = document.getElementById('accountPassword').value;
  const pwdC     = document.getElementById('accountPasswordConfirm').value;
  const role            = document.getElementById('accountRole').value;
  const roleEffDate     = readRoleEffDate();
  const roleOriginal    = document.getElementById('accountRoleOriginal').value;
  const perm     = document.getElementById('accountPermission').value;
  const isLinked = document.getElementById('linkTypeLinked').checked;
  const empName  = isLinked
    ? document.getElementById('accountEmpName').value
    : document.getElementById('accountNewEmpName').value.trim();

  if(!username || !/^[A-Z][0-9]{5}$/.test(username)) { showToast('⚠️ 帳號格式：1英文字母+5碼數字'); return; }
  if(pwd && pwd !== pwdC) { showToast('⚠️ 兩次密碼不一致'); return; }
  if(pwd && pwd.length < 6) { showToast('⚠️ 密碼至少6碼'); return; }
  if(!empName) { showToast('⚠️ 請選擇或輸入對應員工名稱'); return; }
  if(roleOriginal === '工讀' && role !== '工讀' && !roleEffDate) { showToast('⚠️ 請選擇轉正的月份'); return; }
  const bEl = document.getElementById('accountBirth');
  const birthNew = !bEl.disabled && bEl.value && bEl.value !== bEl.dataset.orig ? bEl.value : '';
  if(birthNew && !_birthOk(birthNew)) { showToast('⚠️ 生日的年份不對，請再確認'); return; }
  const convertToHourly = isConvertingToHourly();
  const hourlyWage = parseFloat(document.getElementById('accountHourlyWage').value);
  if(convertToHourly && !(hourlyWage > 0 && hourlyWage <= HOURLY_WAGE_MAX)) { showToast('⚠️ 請填轉工讀後時薪（1～1000 元）'); return; }

  showLoading('儲存帳號設定中...');
  try {
    // 查找現有帳號
    const existing = await window.db.collection('account')
      .where('empName','==',empName).where('store','==',store).limit(1).get();
    const docRef = !existing.empty ? existing.docs[0].ref : window.db.collection('account').doc();
    const origId = (document.getElementById('accountUsername').dataset.orig || '').toUpperCase();
    const idChanged = !!origId && origId !== username;
    if(idChanged && !canOwner()) {
      hideLoading(); showToast('⚠️ 已建立的工號只有加盟主／系統管理者能修改'); return;
    }

    // ── 先讀完、檢查完才寫：避免「account 改了、users 沒改」只改一半（2026-10-09 實例）──
    // 工號不可被「其他在職的人」占用。同一個工號的舊記錄（已離職／調走那段）不算衝突。
    const dup = await window.db.collection('account').where('ID','==',username).get();
    for (const d of dup.docs) {
      if (d.id === docRef.id) continue;
      const o = d.data();
      if (existing.empty && o.empName === empName) continue; // 原系統行為：同名補建帳號資料
      const oe = (o.store && o.empName)
        ? await window.db.collection('stores').doc(o.store).collection('employees').doc(o.empName).get().catch(()=>null)
        : null;
      if (oe && oe.exists && empGone(oe.data())) continue;
      hideLoading();
      showToast(`⚠️ 工號 ${username} 已被「${o.store||'?'}／${o.displayName||o.empName||'?'}」使用，不能重複`);
      return;
    }

    // 找這個工號的登入資料（users）：以工號為準。舊資料沒存工號的，才退回用姓名找，
    // 且姓名找到的若是「別的工號」的登入資料就不能用（那是另一組帳號，改它＝改錯人）
    let usersDoc = null;
    const byId = await window.db.collection('users').where('ID','==',username).limit(1).get().catch(()=>null);
    if (byId && !byId.empty) usersDoc = byId.docs[0];
    if (!usersDoc && !idChanged) {
      let byName = await window.db.collection('users')
        .where('empName','==',empName).where('store','==',store).limit(1).get().catch(()=>null);
      if (!byName || byName.empty) {
        byName = await window.db.collection('users').where('empName','==',empName).limit(1).get().catch(()=>null);
      }
      if (byName && !byName.empty && [username, ''].includes(String(byName.docs[0].data().ID || '').toUpperCase())) {
        usersDoc = byName.docs[0];
      }
    }
    if (!usersDoc && !pwd) {
      hideLoading();
      showToast(`⚠️ 工號 ${username} 還沒有登入帳號，請一併設定密碼`);
      return;
    }

    // 判斷職稱是否延後生效（工讀轉正一定要選月份，見上面的檢查）
    const today = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().split('T')[0];
    const hasFutureRoleDate = roleEffDate && roleEffDate > today && roleOriginal && role !== roleOriginal;
    // 延後生效：保留原職稱，寫入 pendingRole + roleChangeDate
    const effectiveRole = hasFutureRoleDate ? roleOriginal : role;

    // ✅ 使用 ID 欄位儲存帳號（與原系統 home.html 一致）
    const data = { ID: username, displayName: dispName || empName, empName, store, role: effectiveRole, permission: perm, linked: isLinked };
    if(hasFutureRoleDate) {
      data.pendingRole = role;
      data.roleChangeDate = roleEffDate;
    } else {
      // 清除可能存在的舊 pending 資料
      data.pendingRole = firebase.firestore.FieldValue.delete();
      data.roleChangeDate = firebase.firestore.FieldValue.delete();
    }
    // ⚠️ 2026-09-15 起不再把密碼寫進 account：登入一律走 Firebase Auth，全專案沒有任何程式讀 account.password，
    //    但 account 是「登入即可讀」的集合，且出勤/人事分析/排班/薪資等頁面會整份撈到瀏覽器＝等於公開所有人的密碼。
    //    密碼只透過 adminResetPassword（Admin SDK）寫進 Auth。

    // ✅ 調薪歷史：若角色或薪資有變動，記錄一筆歷史
    if(!existing.empty) {
      const oldData = existing.docs[0].data();
      const historyEntry = {};
      let hasChange = false;

      // 角色變動（升職/降職），立即生效才記歷史；延後生效等生效當天自動套用再記
      if(!hasFutureRoleDate && oldData.role && oldData.role !== role) {
        historyEntry.roleChange = { from: oldData.role, to: role };
        hasChange = true;
      }
      // 權限變動
      if(oldData.permission && oldData.permission !== perm) {
        historyEntry.permChange = { from: oldData.permission, to: perm };
        hasChange = true;
      }

      if(hasChange) {
        historyEntry.effectDate = today;
        historyEntry.updatedBy = currentUser?.displayName || currentUser?.empName || 'admin';
        data.changeHistory = firebase.firestore.FieldValue.arrayUnion(historyEntry);
      }
    }

    await docRef.set(data, { merge: true });

    // 同步更新 users 集合（新系統，不含密碼）
    const { password: _pw, changeHistory: _ch, ...userFields } = data;
    // 有重設密碼 → 視為臨時密碼，強制員工下次登入自訂
    if(pwd) userFields.pwdChanged = false;
    try {
      // ✅ 有輸入密碼 → 一律用 Cloud Function（Admin SDK）建立/更新 Auth 密碼並取得 uid，
      //    不需舊密碼、不影響管理者登入狀態；同時確保 users/{uid} 存在，
      //    可修復「只有 Auth、account/users 遺失或對不上」的帳號（避免本人登入時 _loadProfile 回 null → 白畫面）
      let targetRef = usersDoc ? usersDoc.ref : null;
      if(pwd) {
        const resetFn = firebase.app().functions('asia-east1').httpsCallable('adminResetPassword');
        const res = await resetFn({ empId: username, newPassword: pwd });
        if (!targetRef && res?.data?.uid) targetRef = window.db.collection('users').doc(res.data.uid);
      }
      // 函式補建的 users 是照「第一筆同工號 account」抄的，可能抄到舊店那筆 → 一律再用這次的資料蓋一次
      if (targetRef) await targetRef.set(userFields, { merge: true });
      if (targetRef && birthNew) await _saveBirth(targetRef.id, birthNew, empName);

      // 改工號：舊工號的登入帳號已經沒有帳號資料指向它 → 停用，並把姓名加註，免得之後用姓名比對又抓到它
      if (idChanged) {
        const oldU = await window.db.collection('users').where('ID','==',origId).get();
        for (const d of oldU.docs) {
          if (targetRef && d.id === targetRef.id) continue;
          await d.ref.set({ disabled: true, empName: `${empName}(已停用${origId})`,
            disabledNote: `${today} 工號改為 ${username}` }, { merge: true });
        }
      }
    } catch(syncErr) {
      hideLoading();
      showToast('❌ 帳號資料已存，但登入資料同步失敗，本人可能無法登入，請聯絡系統管理者：' + (syncErr.message || syncErr.code || ''));
      return;
    }

    // ✅ 同步員工記錄：全新員工自動建立，已存在則更新 role
    const empRef = window.db.collection('stores').doc(store).collection('employees').doc(empName);
    const empSnap = await empRef.get().catch(() => null);
    // 計薪模式旗標：只有開關可見（加盟主/admin）時才寫入，避免其他人誤清
    const payFieldVisible = document.getElementById('payModeField').style.display !== 'none';
    const payAsPart = !!document.getElementById('accountPayAsPart').checked;
    if (!empSnap || !empSnap.exists) {
      // 員工記錄不存在 → 自動建立（時薪預設 0，之後可在員工列表補填）
      const empCount = await window.db.collection('stores').doc(store).collection('employees')
        .get().catch(() => ({ size: 0 }));
      await empRef.set({ role: effectiveRole, wage: 0, sortKey: empCount.size, status: '在職', ...(payFieldVisible ? { payAsPartTime: payAsPart } : {}) });
    } else {
      const upd = {};
      if (!hasFutureRoleDate) upd.role = role;
      // 職稱轉為「工讀」→ 記下生效日，供薪資頁判定是否要辦特補休結清。
      // ⚠️ 一定要在「標記當下」就寫，不能等生效：pendingRole 會在生效日當天登入時被套用並刪除
      //    （auth.js），等 9 月初編 8 月薪資（＝結清目標月）時就看不出這人原本是正職了。
      // ⚠️ 也不能只靠 payAsPartTime 那個勾選——用「職稱＋生效日」這條路轉換的不會經過它。
      {
        const wasPart = (empSnap.data()||{}).role === '工讀';
        if (wasPart) await _saveRegular(empName, role === '工讀' ? '' : roleEffDate);   // 轉正：特休改從這天算；改回工讀＝取消還沒生效的轉正
        if (role === '工讀' && !wasPart) {
          upd.partTimeFrom = hasFutureRoleDate ? roleEffDate
            : `${new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,7)}-01`;
          upd.leaveSettledAt = firebase.firestore.FieldValue.delete();
        } else if (role !== '工讀') {
          // 目標職稱不是工讀 → 沒有待生效或已生效的轉換，一律清掉。
          // ⚠️ 不能只在 wasPart 時才清：取消「待生效的轉工讀」時 role 還是正職(wasPart=false)，
          //    只判 wasPart 會讓 partTimeFrom 留著，薪資頁仍會叫你去結清一個已取消的轉換。
          upd.partTimeFrom = firebase.firestore.FieldValue.delete();
        }
      }
      if (payFieldVisible) {
        upd.payAsPartTime = payAsPart;
        // 轉為工讀計薪時記下生效日，薪資頁據此判斷是否要辦特補休結清
        // （正職期間累積的特休若不結清，之後會用較低的工讀基準折現 → 對員工不利）
        const wasPart = !!(empSnap.data()||{}).payAsPartTime;
        if (payAsPart && !wasPart && upd.partTimeFrom === undefined) {
          upd.partTimeFrom = (roleEffDate && roleEffDate.endsWith('-01')) ? roleEffDate : _nextMonthFirst();
          upd.leaveSettledAt = firebase.firestore.FieldValue.delete(); // 新的一次轉換需重新結清
        } else if (!payAsPart && wasPart && upd.partTimeFrom === undefined) {
          upd.partTimeFrom = firebase.firestore.FieldValue.delete();
        }
      }
      {
        const d = empSnap.data() || {};
        const stillPart = payFieldVisible ? payAsPart : !!d.payAsPartTime;
        if (convertToHourly) {
          upd.wage = hourlyWage;
          if (!d.monthWage) upd.monthWage = d.wage || 0; // 下面的結清試算、取消轉換都要用原本的月薪
        } else if (role !== '工讀' && !stillPart && d.monthWage) {
          upd.wage = d.monthWage;
          upd.monthWage = firebase.firestore.FieldValue.delete();
        }
      }
      if (Object.keys(upd).length) await empRef.update(upd);
      // 轉工讀與離職走同一支結清摘要（用戶需求：兩種情境一併套用）
      { const oldPt = (empSnap.data()||{}).partTimeFrom;   // 改期或取消還沒生效的轉工讀 → 舊的那筆拿掉
        if (upd.partTimeFrom !== undefined && oldPt && oldPt > today && oldPt !== upd.partTimeFrom) await etUnlog(empName, 'part', oldPt); }
      // ⚠️ 要確認是日期：清掉這欄時放的是「刪除」指令，也會被當成有值 → 存任何正職都跳結清（2027-01-01 修）
      if (typeof upd.partTimeFrom === 'string') {
        await etLog(empName, 'part', upd.partTimeFrom, '轉工讀', _opName());
        closeModal('accountModal');
        await showSettlePrompt(store, empName, upd.partTimeFrom, '轉工讀');
      }
    }

    closeModal('accountModal');
    await loadEmpAdminList(store);
    showToast('✅ 帳號設定已儲存');
  } catch(e) { showToast('❌ 儲存失敗：' + e.message); }
  hideLoading();
}

// ===== 修改密碼 =====
function openChangePwd() { openModal('changePwdModal'); }

async function doChangePwd() {
  const oldP = document.getElementById('oldPassword').value;
  const newP = document.getElementById('newPassword').value;
  const newC = document.getElementById('newPasswordConfirm').value;
  if(!oldP || !newP || !newC) { showToast('⚠️ 請填寫所有欄位'); return; }
  if(newP !== newC) { showToast('⚠️ 兩次新密碼不一致'); return; }
  if(newP.length < 6) { showToast('⚠️ 新密碼至少6碼'); return; }

  showLoading('修改密碼中...');
  try {
    const padOld = String(oldP).padEnd(6, '0');
    const padNew = String(newP).padEnd(6, '0');
    await authChangePassword(padOld, padNew);
    closeModal('changePwdModal');
    document.getElementById('oldPassword').value = '';
    document.getElementById('newPassword').value = '';
    document.getElementById('newPasswordConfirm').value = '';
    showToast('✅ 密碼已修改，請重新登入');
    setTimeout(async () => {
      await authLogout();
      window.location.replace('home.html');
    }, 1800);
  } catch(e) {
    const codeMap = {
      'auth/wrong-password': '舊密碼錯誤',
      'auth/invalid-credential': '舊密碼錯誤',
      'auth/requires-recent-login': '請重新登入後再修改密碼',
    };
    showToast('❌ ' + (codeMap[e.code] || e.message));
  }
  hideLoading();
}

// ===== Firebase Auth 輔助（secondary app，避免登出當前管理員）=====
function _getSecondaryAuth() {
  const config = {
    apiKey: "AIzaSyAmVwq-Wny1KMRGNSdOnBEJ_A-3HmTO-hM",
    authDomain: "store-schedule-3b056.firebaseapp.com",
    projectId: "store-schedule-3b056",
    storageBucket: "store-schedule-3b056.firebasestorage.app",
    messagingSenderId: "296522693619",
    appId: "1:296522693619:web:f90ec5d666c7a4a5943086"
  };
  const app = firebase.apps.find(a => a.name === 'secondary')
    || firebase.initializeApp(config, 'secondary');
  return app.auth();
}

async function _createAuthUser(id, password) {
  const email = `${String(id).toLowerCase()}@lixue.internal`;
  const padded = String(password || '').padEnd(6, '0');
  const secondaryAuth = _getSecondaryAuth();
  try {
    const cred = await secondaryAuth.createUserWithEmailAndPassword(email, padded);
    const uid = cred.user.uid;
    await secondaryAuth.signOut();
    return uid;
  } catch(e) {
    if(e.code === 'auth/email-already-in-use') {
      const existing = await secondaryAuth.signInWithEmailAndPassword(email, padded);
      const uid = existing.user.uid;
      await secondaryAuth.signOut();
      return uid;
    }
    throw e;
  }
}

// ===== 生日（2026-12-28）：empBirth/{uid}，只有本人、本店店長、加盟主／admin 讀得到 =====
// 新增員工必填；既有員工沒有資料就留空，不強制補。md 供後端每天查當天壽星。
function _birthOk(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const age = (Date.now() - new Date(`${v}T00:00:00+08:00`).getTime()) / 31557600000;
  return age >= 14 && age < 100;
}
function _saveBirth(uid, birth, empName) {
  return window.db.collection('empBirth').doc(uid).set({ birth, md: birth.slice(5), empName,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: currentUser?.empName || '' });
}

// ===== 新增員工 =====
function openAddEmpModal() {
  const store = currentUser.store || (appConfig.stores && appConfig.stores[0]) || '';
  document.getElementById('addEmpStore').value = store;
  document.getElementById('addEmpStoreSub').textContent = `「${store}」新增員工並同時建立帳號`;
  document.getElementById('addEmpDisplayName').value = '';
  document.getElementById('addEmpRole').value = '工讀';
  document.getElementById('addEmpStartDate').value = '';
  document.getElementById('addEmpBirth').value = '';
  document.getElementById('addEmpWage').value = '';
  document.getElementById('addEmpUsername').value = '';
  document.getElementById('addEmpPassword').value = '';
  document.getElementById('addEmpPermission').value = 'employee';
  openModal('addEmpModal');
}

async function saveNewEmployee() {
  const store    = document.getElementById('addEmpStore').value;
  const dispName = document.getElementById('addEmpDisplayName').value.trim();
  const sysName  = dispName;
  const role     = document.getElementById('addEmpRole').value;
  const wage     = parseFloat(document.getElementById('addEmpWage').value) || 0;
  const username = document.getElementById('addEmpUsername').value.trim().toUpperCase();
  const password = document.getElementById('addEmpPassword').value;
  const perm     = document.getElementById('addEmpPermission').value;
  if(!canOwner() && !['employee','manager'].includes(perm)) { showToast('⚠️ 只有加盟主或系統管理者能設定這個權限等級'); return; }
  const startDate= document.getElementById('addEmpStartDate').value;

  if(!dispName) { showToast('⚠️ 請輸入姓名'); return; }
  if(!startDate) { showToast('⚠️ 請填寫到職日（必填）'); return; }
  const birth = document.getElementById('addEmpBirth').value;
  if(!birth) { showToast('⚠️ 請填寫生日（必填）'); return; }
  if(!_birthOk(birth)) { showToast('⚠️ 生日的年份不對，請再確認'); return; }
  if(!(wage > 0)) { showToast('⚠️ 請填寫時薪/月薪（需大於 0）'); return; }
  if(!username || !/^[A-Z][0-9]{5}$/.test(username)) { showToast('⚠️ 帳號格式：1英文字母+5碼數字'); return; }
  if(!password || password.length < 6) { showToast('⚠️ 密碼至少6碼'); return; }

  showLoading('檢查工號...');
  try {
    const dup = await window.db.collection('account').where('ID','==',username).get();
    if(!dup.empty) {
      hideLoading();
      // 工號已存在(工號=身分證，同一人)→ 走「重新入職」判斷，不直接新增
      await handleRehire(dup.docs[0], { store, role, wage, username, password, perm, dispName: sysName, birth });
      return;
    }
    // 工號沒重複，但可能是「工號打錯的同一個人」→ 用姓名再比一次（2026-10-09 實例：
    // 美德離職的人到錦花重新入職，工號打錯一碼、名字錯一字 → 開出第二組帳號，原工號登入讀到離職資料被擋）
    showLoading('比對既有員工...');
    const similar = await findSimilarEmployee(sysName);
    hideLoading();
    if (similar) {
      const { accDoc, acc, status } = similar;
      const who = `「${acc.store}／${acc.displayName || acc.empName}」（工號 ${acc.ID}，${status}）`;
      if (status === '離職') {
        if (await uiConfirm(`⚠️ 找到姓名相近的離職員工：\n${who}\n\n是同一個人嗎？\n・同一人：改走「重新入職」，沿用原工號 ${acc.ID}\n・不同人：繼續用 ${username} 新增`, { ok: '同一人', cancel: '不同人', must: true })) {
          await handleRehire(accDoc, { store, role, wage, username: acc.ID, password, perm, dispName: sysName, birth });
          return;
        }
      } else if (!(await uiConfirm(`⚠️ 找到姓名相近的員工：\n${who}\n\n若是同一個人，請改用「調店」，不要新增。\n確定是不同的人、要繼續新增嗎？`, { ok: '不同人，繼續新增', cancel: '先不要' }))) {
        return;
      }
    }
    showLoading('新增員工中...');
    const empCount = await window.db.collection('stores').doc(store).collection('employees').get();
    const sortKey = empCount.size;

    await window.db.collection('stores').doc(store).collection('employees').doc(sysName).set({
      role, wage, sortKey, status: '在職', startDate  // startDate=到職日，供薪資「到職前不顯示」篩選
    });

    // 到職日連動特補休系統：寫入 leaves.hireDate（當年度文件，與 leave.html 讀取一致）
    const _cy = new Date().getFullYear().toString();
    await window.db.collection('employees').doc(sysName).collection('leaves').doc(_cy)
      .set({ hireDate: startDate, store }, { merge: true });
    await etLog(sysName, 'hire', startDate, `到職 ${store}`, _opName());

    // 建立 Firebase Auth 帳號
    const uid = await _createAuthUser(username, password);

    const accountData = {
      ID: username,   // ⚠️ 不再存 password（理由同 saveEmpAccount）：密碼只進 Firebase Auth
      displayName: dispName || sysName,
      empName: sysName,
      store, role, permission: perm, linked: true
    };
    // 相容舊系統（account 集合）
    await window.db.collection('account').add(accountData);
    // 新系統（users 集合，不存密碼）
    const { password: _pw, ...userDoc } = accountData;
    await window.db.collection('users').doc(uid).set({ ...userDoc, disabled: false, ..._preStartField(startDate) }, { merge: true });
    let birthMsg = '';
    await _saveBirth(uid, birth, sysName).catch(e => { console.warn('生日', e); birthMsg = '（生日沒存到，請到帳號設定補填）'; });

    closeModal('addEmpModal');
    await loadEmpAdminList(store);
    showToast(`✅ 已新增員工「${sysName}」（到職日 ${startDate}）${birthMsg}${role.includes('工讀')?'':'，請至特補休系統建立特休批次'}`);
    openNewHireMsg({ store, name: dispName || sysName, username, password, startDate });
  } catch(e) { showToast('❌ 新增失敗：' + e.message); }
  hideLoading();
}

// 姓名相近：完全相同、一方包含另一方（鎧丞／江鎧丞）、或三字以上只差一個字（江鍇丞／江鎧丞）
function _nameLike(a, b) {
  a = String(a || '').trim(); b = String(b || '').trim();
  if (!a || !b) return false;
  if (a === b) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length >= 2 && l.includes(s)) return true;
  if (a.length === b.length && a.length >= 3) {
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    return diff <= 1;
  }
  return false;
}

/** 找姓名相近的既有員工（離職者優先回傳，好接重新入職）；找不到回 null */
async function findSimilarEmployee(name) {
  const snap = await window.db.collection('account').get().catch(() => null);
  if (!snap) return null;
  let found = null;
  for (const d of snap.docs) {
    const a = d.data();
    if (!a.ID || !a.store || !a.empName) continue;
    if (!_nameLike(name, a.displayName) && !_nameLike(name, a.empName)) continue;
    const es = await window.db.collection('stores').doc(a.store).collection('employees').doc(a.empName).get().catch(() => null);
    const status = es && es.exists ? (es.data().status || '在職') : '';
    if (!status || status === '調走') continue; // 沒有員工記錄、或已調走（新店另有一筆）→ 不算
    const hit = { accDoc: d, acc: a, status };
    if (status === '離職') return hit;
    found = found || hit;
  }
  return found;
}

// ===== 重新入職（rehire）：工號=身分證，同一人不可開新號 =====
// 未離職→擋(請用調店)；離職→警示確認+入職日須晚於離職日(不重疊)+封存舊段+重用帳號+新到職日(年資重算)
async function handleRehire(accDoc, form) {
  const acc = accDoc.data();
  const existName = acc.empName;
  const existStore = acc.store;
  // 查該人在其門市的員工狀態
  let empStatus = '', retireDate = '';
  if(existStore && existName){
    const es = await window.db.collection('stores').doc(existStore).collection('employees').doc(existName).get().catch(()=>null);
    if(es && es.exists){ const d = es.data(); empStatus = d.status || ''; retireDate = d.retireDate || d.transferDate || ''; }
  }
  // 未離職 → 擋
  if(empStatus !== '離職'){
    showToast(`⚠️ 工號 ${form.username}（${existName}）目前${empStatus||'在職'}於「${existStore||'?'}」，無法直接新增。如需移動請用「調店」。`);
    return;
  }
  // 離職 → 警示確認
  const ok = await uiConfirm(
    `🔁 重新入職確認\n\n工號 ${form.username}（${existName}）\n已於 ${retireDate||'（未填離職日）'} 從「${existStore}」離職。\n\n確定重新入職到「${form.store}」？\n・沿用同一帳號（同工號登入）\n・年資／到職日重新計算\n・原門市歷史（薪資／已發特休）保留`, { ok: '重新入職' }
  );
  if(!ok) return;
  // 新到職日 + 不重疊驗證
  const newHire = await uiPrompt(`新到職日（YYYY-MM-DD，年資由此重算；需晚於離職日 ${retireDate||'?'}）：`, new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().split('T')[0]);
  if(!newHire) return;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(newHire)){ showToast('⚠️ 日期格式需 YYYY-MM-DD'); return; }
  if(retireDate && newHire <= retireDate){ showToast(`❌ 入職日（${newHire}）必須晚於離職日（${retireDate}），不可重疊`); return; }

  showLoading('重新入職中...');
  try {
    const curYear = new Date().getFullYear().toString();
    // 1) 封存舊僱傭段（原到職日/離職日/門市），過往年資有紀錄可查
    const oldL = await lvLeavesSnap(existName, curYear).catch(()=>null);
    const oldD = (oldL && oldL.exists) ? oldL.data() : {}, oldHire = oldD.firstHireDate || oldD.hireDate || '';
    await window.db.collection('employees').doc(existName).collection('employmentLog').add({
      store: existStore, hireDate: oldHire, regularDate: oldD.regularDate || '', retireDate: retireDate || '', role: acc.role || '',
      archivedAt: new Date().toISOString(), archivedBy: currentUser.displayName || currentUser.empName || ''
    });
    // 2) 重用帳號 → 指到新門市
    await accDoc.ref.update({ store: form.store, role: form.role, permission: form.perm });
    // 3) 建新門市員工記錄（在職）；原門市離職記錄保留不動
    const empCount = await window.db.collection('stores').doc(form.store).collection('employees').get().catch(()=>({size:0}));
    await window.db.collection('stores').doc(form.store).collection('employees').doc(existName)
      .set({ role: form.role, wage: form.wage, sortKey: empCount.size, status: '在職', startDate: newHire });
    // 4) users 更新門市
    const us = await window.db.collection('users').where('ID','==',form.username).limit(1).get().catch(()=>null);
    // 店長改不動 users 的 permission/disabled（firestore.rules managerTargetOk）→ 只有加盟主／admin 才帶，免得整筆被拒、只改一半
    if(us && !us.empty) await us.docs[0].ref.update({ store: form.store, role: form.role, ..._preStartField(newHire),
      ...(canOwner() ? { permission: form.perm, disabled: false } : {}) });
    if(us && !us.empty && form.birth) await _saveBirth(us.docs[0].id, form.birth, existName).catch(e => console.warn('生日', e));
    // 5) 重設到職日（年資重算）
    await window.db.collection('employees').doc(existName).collection('leaves').doc(curYear)
      .set({ hireDate: newHire, regularDate: firebase.firestore.FieldValue.delete() }, { merge:true });
    await etLog(existName, 'rehire', newHire, `回歸 ${form.store}`, _opName());
    // 6) 重設登入密碼為新輸入值（Admin SDK）
    try {
      const resetFn = firebase.app().functions('asia-east1').httpsCallable('adminResetPassword');
      await resetFn({ empId: form.username, newPassword: form.password });
    } catch(e){ console.warn('重設密碼失敗，可稍後於帳號管理重設', e); }

    closeModal('addEmpModal');
    await loadEmpAdminList(form.store);
    showToast(`✅「${existName}」已重新入職到「${form.store}」（到職日 ${newHire}，年資重算，${existStore}歷史保留）`);
    openNewHireMsg({ store: form.store, name: form.dispName || existName, username: form.username, password: form.password, startDate: newHire });
  } catch(e){ showToast('❌ 重新入職失敗：' + e.message); console.error('rehire', e); }
  hideLoading();
}

// ===== 離職 / 復職 =====
// 調店、離職收在「⋯」裡，避免跟「編輯」排在一起按錯（使用者 2027-01-01）
function openEmpMore(empId, store, isRetired, dispName) {
  document.getElementById('empMoreTitle').textContent = dispName || empId;
  const t = document.getElementById('empMoreTransfer'), r = document.getElementById('empMoreRetire');
  document.getElementById('empMoreTimeline').onclick = () => { closeModal('empMoreModal'); openTimeline(empId, dispName); };
  t.onclick = () => { closeModal('empMoreModal'); openTransferModal(empId, store, dispName); };
  r.textContent = isRetired ? '↩️ 取消離職' : '⛔ 離職';
  r.onclick = () => { closeModal('empMoreModal'); toggleRetire(empId, store, isRetired, dispName); };
  openModal('empMoreModal');
}
async function toggleRetire(empId, store, isRetired, dispName) {
  const name = dispName || empId;
  if(isRetired) {
    if(!(await uiConfirm(`確定取消「${name}」的離職登記？\n\n登記時已清掉的班表不會自動補回，請到排班頁重排。`))) return;
    reinstateEmp(empId, store);
    return;
  }
  document.getElementById('retireEmpId').value = empId;
  document.getElementById('retireStore').value = store;
  document.getElementById('retireModalSub').textContent = `將「${name}」標記為離職`;
  const today = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().split('T')[0];
  document.getElementById('retireDate').value = today;
  openModal('retireModal');
}

async function confirmRetire() {
  const empId  = document.getElementById('retireEmpId').value;
  const store  = document.getElementById('retireStore').value;
  const date   = document.getElementById('retireDate').value;
  const sub    = document.getElementById('retireModalSub').textContent;

  if(!date) { showToast('⚠️ 請選擇離職日期'); return; }

  // 確認薪資狀態
  const ym = `${new Date().getFullYear()}-${String(new Date().getMonth()+1).padStart(2,'0')}`;
  try {
    const salSnap = await window.db.collection('stores').doc(store).collection('salary').doc(ym).get();
    const salStatus = salSnap.exists ? (salSnap.data().status || 'draft') : 'draft';
    if(salStatus === 'draft' || salStatus === 'submitted') {
      const name = sub.replace('將「','').replace('」標記為離職','');
      const proceed = await uiConfirm(`⚠️ 注意：${name} 本月薪資尚未送出！\n\n依規定應先完成本月薪資（含特休遞延結算）再標記離職。\n\n確定要繼續嗎？（建議先至薪資系統處理）`, { ok: '繼續登記離職', cancel: '先不要', danger: true });
      if(!proceed) return;
    }
  } catch(e) {}

  showLoading('處理離職中...');
  try {
    await window.db.collection('stores').doc(store).collection('employees').doc(empId).update({
      status: '離職', retireDate: date
    });
    await etLog(empId, 'retire', date, `離職 ${store}`, _opName());
    closeModal('retireModal');
    await loadEmpAdminList(store);
    // 離職日（含）起已排的班自動清掉；失敗不影響離職本身（排班頁的鎖死格存檔時仍會清空）
    let cleared = null;
    try { cleared = await clearShiftsFromRetire(store, empId, date); }
    catch(e) { console.warn('清除離職後班表失敗:', e); }
    if(cleared === null) showToast(`✅ 已設定離職，生效日：${date}（⚠️ 之後的班沒清到，請到排班頁確認）`);
    else if(cleared.removed || cleared.released) showToast(`✅ 已設定離職，生效日：${date}；已刪除之後的班 ${cleared.removed} 格${cleared.released ? `、退回他店支援 ${cleared.released} 格` : ''}`);
    else showToast(`✅ 已設定離職，生效日：${date}`);
    await showSettlePrompt(store, empId, date, '離職');
  } catch(e) { showToast('❌ 操作失敗：' + e.message); }
  hideLoading();
}

// 離職日（含）起的排班自動刪除（2026-11-11）
// 例：11/9～11/15 已排好，11/12 離職 → 12～15 這幾格刪掉。離職日當天就算不上班（跟排班頁鎖死格同一條規則：cellDate >= retireDate）。
// ・本店：刪掉這個人在那幾天的班（含排休、特休、補休）。特休／補休同時刪掉帳本那天的紀錄，
//         特休批次與補休統計由後端 recomputeLeaveStats 自動重算（不然離職結清會少算）。
// ・他店：這個人認領的支援格（supportEmp='本店-工號'）退回待補，讓缺工店重新找人。
// ・不動今天以前的班（歷史資料不可變；倒填離職日時過去的班留給店長自己判斷）。
// 只看離職週起、週次 doc id ≥ 該週的文件（id 格式 YYYY-Www 補零，字串大小＝時間先後）。
async function clearShiftsFromRetire(store, empName, retireDate) {
  const today = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().split('T')[0];
  const from = retireDate > today ? retireDate : today;
  const [fy, fm, fd] = from.split('-').map(Number);
  const startWk = SalaryCalc.weekStrOfDate(new Date(fy, fm-1, fd));
  const DAYS = ['週一','週二','週三','週四','週五','週六','週日'];
  const dateOf = (wk, day) => {
    const i = DAYS.indexOf(day); if(i < 0) return '';
    const [y, w] = String(wk).split('-W').map(Number); if(!y || !w) return '';
    const d = SalaryCalc.week1MondayOf(y); d.setDate(d.getDate() + (w-1)*7 + i);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };
  const supKey = `${store}-${empName}`;
  // 店別清單讀不到就不做（不然只清本店、他店支援格靜靜殘留）→ 回 null 讓呼叫端提示去排班頁確認
  const cfgStores = (appConfig && appConfig.stores) || [];
  if(!cfgStores.length) return null;
  const stores = [...new Set([store, ...cfgStores])];
  const nowIso = new Date().toISOString();
  let removed = 0, released = 0;
  const annualDates = new Set(), compDates = new Set();

  for(const st of stores) {
    const qs = await window.db.collection('stores').doc(st).collection('weeks')
      .where(firebase.firestore.FieldPath.documentId(), '>=', startWk).get();
    for(const doc of qs.docs) {
      const wk = doc.id;
      // 交易內重讀，避免跟正在排班的人互相蓋掉；回傳值＝最後一次成功那輪的結果（重試不會重複計數）
      const res = await window.db.runTransaction(async tx => {
        const out = { rm: 0, rel: 0, ann: [], comp: [] };
        const snap = await tx.get(doc.ref);
        if(!snap.exists) return out;
        const recs = snap.data().records || [];
        const next = [];
        let changed = false;
        for(const r of recs) {
          const dt = r && dateOf(wk, r.day);
          if(!dt || dt < from) { next.push(r); continue; }
          if(st === store && r.name === empName) {
            const sh = String(r.shift || '').trim();
            if(sh === '特休') out.ann.push(dt);
            if(sh === '補休') out.comp.push(dt);
            if(sh) out.rm++;
            changed = true;
            continue;   // 整筆拿掉
          }
          if(r.supportEmp === supKey && String(r.name || '').startsWith('🆘')) {   // 只退「待補」列上的認領
            next.push({ ...r, supportEmp: '', approvalStatus: '', claimedBy: '', supportUpdatedAt: nowIso });
            out.rel++; changed = true; continue;
          }
          next.push(r);
        }
        if(changed) tx.update(doc.ref, { records: next });
        return out;
      });
      removed += res.rm; released += res.rel;
      res.ann.forEach(d => annualDates.add(d));
      res.comp.forEach(d => compDates.add(d));
    }
  }

  // 特休／補休帳本：那幾天的使用紀錄刪掉（後端觸發器會重算批次已用與統計欄）
  const empRef = window.db.collection('employees').doc(empName);
  for(const d of annualDates) await empRef.collection('annualUsage').doc(d).delete();
  for(const d of compDates)   await empRef.collection('compUsage').doc(d).delete();
  return { removed, released };
}

// 標記離職／身份轉換後跳出的特補休結清摘要（唯讀試算＋導引）
// Why 只做試算不做寫入：實際寫入需要 salaryData / batchDataMap / triggerAutoSave，
//     那整套資料層在 salary.html。在這裡重建一份等於再抄一遍，改一處要改兩處。
//     所以這裡只負責「讓人看到有這件事、看到金額」，按鈕帶去薪資頁完成。
async function showSettlePrompt(store, empName, effectDate, kind) {
  const targetYM = settleTargetMonth(effectDate);
  let calc = null;
  try {
    const [empSnap, batchSnap, compSnap, compPrevSnap, annUseSnap] = await Promise.all([
      window.db.collection('stores').doc(store).collection('employees').doc(empName).get().catch(()=>null),
      window.db.collection('employees').doc(empName).collection('leaveBatches').get().catch(()=>null),
      window.db.collection('employees').doc(empName).collection('comp').doc(String(new Date(effectDate).getFullYear())).get().catch(()=>null),
      window.db.collection('employees').doc(empName).collection('comp').doc(String(new Date(effectDate).getFullYear()-1)).get().catch(()=>null),
      window.db.collection('employees').doc(empName).collection('annualUsage').get().catch(()=>null),
    ]);
    const annualUseDates = annUseSnap ? annUseSnap.docs.map(d => d.id) : undefined;   // 特休逐日帳本（已使用以此為準）
    const emp = empSnap && empSnap.exists ? empSnap.data() : {};
    const batches = []; if(batchSnap) batchSnap.forEach(d => batches.push({ id:d.id, ...d.data() }));
    const cd = compSnap && compSnap.exists ? compSnap.data() : {};
    const cpd = compPrevSnap && compPrevSnap.exists ? compPrevSnap.data() : {};
    const carriedRem = (cpd.carried && !cpd.settled) ? Math.max(0,(cpd.earned||0)-(cpd.used||0)-(cpd.carriedUsed||0)) : 0;
    const compRemaining = Math.max(0,(cd.earned||0)-(cd.used||0)) + carriedRem;
    calc = calcLeaveSettle({
      batches, annualUseDates, compRemaining,
      monthWage: parseFloat(emp.monthWage||emp.wage||0),   // 試算用主檔月薪（轉工讀後 wage 已是時薪，月薪在 monthWage）；實際以薪資頁的底薪＋全勤為準
      hireDate: emp.startDate || null, effectDate
    });
  } catch(e) { /* 讀不到就只顯示導引 */ }

  const dn = (await _dispNameOf(store, empName)) || empName;
  const head = `${kind}生效日 ${effectDate}\n結清應計入 ${targetYM} 月薪資\n`;
  if(!calc) { await uiAlert(head + '\n特補休資料讀取失敗，請直接到薪資系統該月辦理結清。'); return; }
  const body = calc.totalDays > 0
    ? `\n特休 ${calc.annualDays} 天（${calc.basis}）${calc.notGranted>0?`\n（另有 ${calc.notGranted} 天批次未發放，不計入）`:''}\n補休 ${calc.compDays} 天\n合計 ${calc.totalDays} 天\n試算金額 約 $${calc.amount.toLocaleString()}（以薪資頁實際底薪為準，可修改）\n`
    : `\n目前無未休特休／補休，結清金額 0 元。\n（若當月「應休未休補休」尚未發放，請先發放再結清）\n`;
  if(await uiConfirm(`🧾 ${dn} 特補休結清\n\n${head}${body}\n要現在前往 ${targetYM} 月薪資頁完成結清嗎？`, { ok: '前往薪資頁', cancel: '先不要' })) {
    location.href = `salary.html?month=${targetYM}`;
  }
}
async function _dispNameOf(store, empName) {
  try {
    const d = await window.db.collection('stores').doc(store).collection('employees').doc(empName).get();
    return d.exists ? (d.data().displayName || empName) : empName;
  } catch(e) { return empName; }
}

async function reinstateEmp(empName, store) {
  showLoading('復職中...');
  try {
    const eRef = window.db.collection('stores').doc(store).collection('employees').doc(empName), was = await eRef.get();
    await eRef.update({
      status: '在職', retireDate: firebase.firestore.FieldValue.delete()
    });
    await etUnlog(empName, 'retire', was.exists && was.data().retireDate);   // 取消離職登記＝沒有離開過
    closeModal('retiredEmpModal');
    await loadEmpAdminList(store);
    showToast(`✅ 已恢復「${empName}」在職`);
  } catch(e) { showToast('❌ 復職失敗：' + e.message); }
  hideLoading();
}

// ===== 離職員工清單 =====
async function openRetiredEmpModal() {
  openModal('retiredEmpModal');
  const store = currentUser.store || (appConfig.stores && appConfig.stores[0]) || '';
  try {
    const snaps = await Promise.all(
      (appConfig.stores || [store]).map(s =>
        window.db.collection('stores').doc(s).collection('employees')
          .where('status','in',['離職','調走']).get()
          .then(snap => snap.docs.map(d => ({ id:d.id, store:s, ...d.data() })))
          .catch(()=>[])
      )
    );
    const retired = snaps.flat().filter(e => !empListed(e)); // 離職日還沒到的在上面的員工清單
    const el = document.getElementById('retiredEmpList');
    if(!retired.length) {
      el.innerHTML = '<div style="text-align:center; color:var(--text-muted); padding:20px 0;">無離職員工紀錄</div>';
      return;
    }
    el.innerHTML = retired.map(emp => `
      <div class="retired-row">
        <div style="flex:1;">
          <strong>${emp.id}</strong>
          <span style="font-size:12px; color:var(--text-muted); margin-left:6px;">${emp.store} · ${emp.status}</span>
          <div style="font-size:12px; color:var(--text-muted);">離職日：${emp.retireDate || '--'}</div>
        </div>
        <button onclick="reinstateEmp('${emp.id}','${emp.store}')"
          style="background:#e8f5e9; color:var(--accent); border:none; border-radius:8px; padding:6px 12px; font-size:12px; font-weight:700; cursor:pointer;">
          復職
        </button>
      </div>`).join('');
  } catch(e) { showToast('❌ 讀取失敗：' + e.message); }
}

// ===== 調店 =====
function openTransferModal(empId, fromStore, dispName) {
  document.getElementById('transferEmpId').value = empId;
  document.getElementById('transferFromStore').value = fromStore;
  document.getElementById('transferSub').textContent = `將「${dispName}」調往其他門市`;

  const toSel = document.getElementById('transferToStore');
  toSel.innerHTML = (appConfig.stores || []).filter(s => s !== fromStore)
    .map(s => `<option value="${s}">${s}</option>`).join('');
  if(!toSel.options.length) { showToast('⚠️ 無其他門市可調'); return; }

  const now = new Date();
  const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const nextMonthFirst = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth()+1).padStart(2,'0')}-01`;
  document.getElementById('transferDate').value = nextMonthFirst;
  document.getElementById('transferRole').value = '工讀';
  openModal('transferModal');
}

// ===== 調店前：偵測未發布支援班次衝突 =====
function _dateToWeekStr(d) {
  const day = d.getDay();
  const mon = new Date(d);
  mon.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
  const yr = mon.getFullYear();
  const jan1 = new Date(yr, 0, 1);
  const jan1Day = jan1.getDay();
  const w1Off = jan1Day <= 4 ? 1 - jan1Day : 8 - jan1Day;
  const week1Mon = new Date(jan1);
  week1Mon.setDate(jan1.getDate() + w1Off);
  if (mon < week1Mon) {
    const pJan1 = new Date(yr - 1, 0, 1);
    const pJan1Day = pJan1.getDay();
    const pW1Off = pJan1Day <= 4 ? 1 - pJan1Day : 8 - pJan1Day;
    const pW1Mon = new Date(pJan1);
    pW1Mon.setDate(pJan1.getDate() + pW1Off);
    return `${yr-1}-W${String(Math.round((mon - pW1Mon) / 604800000) + 1).padStart(2,'0')}`;
  }
  return `${yr}-W${String(Math.round((mon - week1Mon) / 604800000) + 1).padStart(2,'0')}`;
}

async function checkAndHandleSupportShifts(empId, fromStore, toStore) {
  // 往後查 10 週，找未發布且有此員工支援 toStore 的記錄
  const weekStrs = [];
  const cursor = new Date();
  for (let i = 0; i < 10; i++) {
    weekStrs.push(_dateToWeekStr(new Date(cursor)));
    cursor.setDate(cursor.getDate() + 7);
  }
  const uniqueWeeks = [...new Set(weekStrs)];

  const snaps = await Promise.all(
    uniqueWeeks.map(ws => window.db.collection('stores').doc(fromStore).collection('weeks').doc(ws).get())
  );

  const conflicts = [];
  snaps.forEach((snap, i) => {
    if (!snap.exists) return;
    const data = snap.data();
    if (data.published) return;
    (data.records || []).forEach(r => {
      if (r.name === empId && r.supportEmp === `${toStore}-${empId}`) {
        conflicts.push({ weekStr: uniqueWeeks[i], day: r.day });
      }
    });
  });

  if (conflicts.length === 0) return;

  const dayList = conflicts.map(c => `${c.weekStr} ${c.day}`).join('、');
  const shouldDelete = await uiConfirm(
    `⚠️ 發現 ${conflicts.length} 筆尚未發布的支援排班\n\n` +
    `「${empId}」在 ${fromStore} 班表中已排定支援 ${toStore} 的班次：\n${dayList}\n\n` +
    `調店後這些記錄將造成班表顯示異常。\n\n是否一併刪除？`,
    { ok: '一併刪除', cancel: '保留', danger: true, must: true }
  );
  if (!shouldDelete) return;

  // 依週合批刪除
  const weekGroups = {};
  conflicts.forEach(c => {
    if (!weekGroups[c.weekStr]) weekGroups[c.weekStr] = true;
  });
  await Promise.all(Object.keys(weekGroups).map(async ws => {
    const ref = window.db.collection('stores').doc(fromStore).collection('weeks').doc(ws);
    const snap = await ref.get();
    if (!snap.exists) return;
    const newRecords = (snap.data().records || []).filter(r =>
      !(r.name === empId && r.supportEmp === `${toStore}-${empId}`)
    );
    await ref.update({ records: newRecords });
  }));
  showToast(`✅ 已刪除 ${conflicts.length} 筆衝突支援班次`);
}

async function confirmTransfer() {
  const empId     = document.getElementById('transferEmpId').value;
  const fromStore = document.getElementById('transferFromStore').value;
  const toStore   = document.getElementById('transferToStore').value;
  const date      = document.getElementById('transferDate').value;
  const newRole   = document.getElementById('transferRole').value;

  if(!toStore || !date) { showToast('⚠️ 請填寫完整資訊'); return; }
  if(!(await uiConfirm(`確認將「${empId}」從「${fromStore}」調往「${toStore}」？\n生效日：${date}`))) return;

  await checkAndHandleSupportShifts(empId, fromStore, toStore);

  showLoading('調店處理中...');
  try {
    // 在新門市建立員工記錄
    const fromEmpSnap = await window.db.collection('stores').doc(fromStore).collection('employees').doc(empId).get();
    const fromEmpData = fromEmpSnap.exists ? fromEmpSnap.data() : {};

    // 重新指派 sortKey，避免與目的地門市現有員工碰撞
    const toEmpCount = await window.db.collection('stores').doc(toStore).collection('employees').get();
    const newSortKey = toEmpCount.size;

    // 若此人原本曾從目的店「調走」→ 視為回任，保留當初離開日（departDate），
    // 不讓本次 set 覆蓋掉離開記錄；排班才能呈現「離開那週已調職、回任後再出現」。
    const existingToDoc = toEmpCount.docs.find(d => d.id === empId);
    const existingTo = existingToDoc ? existingToDoc.data() : null;
    const returnFields = (existingTo && existingTo.status === '調走' && existingTo.transferDate)
      ? { departDate: existingTo.transferDate, departTo: existingTo.transferTo || '' }
      : {};
    // 避免把來源店記錄裡可能殘留的 departDate/departTo 帶過來
    const { departDate: _dd, departTo: _dt, ...cleanFromData } = fromEmpData;

    await window.db.collection('stores').doc(toStore).collection('employees').doc(empId).set({
      ...cleanFromData, role: newRole, status: '在職',
      sortKey: newSortKey,
      startDate: date, transferDate: date, transferFrom: fromStore,
      ...returnFields
    });

    // 標記原門市為「調走」
    await window.db.collection('stores').doc(fromStore).collection('employees').doc(empId).update({
      status: '調走', transferDate: date, transferTo: toStore
    });

    await etLog(empId, 'transfer', date, `調店 ${fromStore} → ${toStore}`, _opName());
    if(fromEmpData.role === '工讀' && newRole !== '工讀') await _saveRegular(empId, date);   // 調店同時轉正
    else if(fromEmpData.role && fromEmpData.role !== '工讀' && newRole === '工讀') await etLog(empId, 'part', date, '轉工讀', _opName());

    // 更新帳號：生效日當天才切換 store，先記錄待生效資訊
    const today = new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().split('T')[0];
    const isEffective = date <= today;
    const transferUpdate = isEffective
      ? { store: toStore, role: newRole }
      : { pendingStore: toStore, transferDate: date, pendingRole: newRole };

    const accSnap = await window.db.collection('account').where('empName','==',empId).where('store','==',fromStore).limit(1).get();
    if(!accSnap.empty) {
      await accSnap.docs[0].ref.update(transferUpdate);
    }
    // 同步更新 users 集合
    let usersTransSnap = await window.db.collection('users').where('empName','==',empId).where('store','==',fromStore).limit(1).get().catch(()=>null);
    if(!usersTransSnap || usersTransSnap.empty) {
      // fallback：store 不同步時改用 empName 單獨查
      usersTransSnap = await window.db.collection('users').where('empName','==',empId).limit(1).get().catch(()=>null);
    }
    if(usersTransSnap && !usersTransSnap.empty) {
      await usersTransSnap.docs[0].ref.update(transferUpdate);
    }

    closeModal('transferModal');
    await loadEmpAdminList(fromStore);
    showToast(`✅ 已完成調店，生效日：${date}`);
  } catch(e) { showToast('❌ 調店失敗：' + e.message); }
  hideLoading();
}
