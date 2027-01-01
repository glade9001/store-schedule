let currentUser=null, appConfig={}, curStore='', curDate='', viewMode='day', curEmp='', storeEmps=[], STORES=[], dispMap={};
const isAdminOwner=()=>['owner','admin'].includes(currentUser?.permission);
function showLoading(t){document.getElementById('loadingText').textContent=t||'載入中…';document.getElementById('loadingOverlay').classList.remove('hidden');}
function hideLoading(){document.getElementById('loadingOverlay').classList.add('hidden');}
function todayStr(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function fmtT(iso){ if(!iso)return''; const d=new Date(iso); return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0'); }

window.onload=async()=>{
  showLoading('驗證登入…');
  const saved=localStorage.getItem('currentUser')||sessionStorage.getItem('currentUser');
  if(!saved){location.replace('home.html');return;}
  try{currentUser=JSON.parse(saved);}catch(e){location.replace('home.html');return;}
  const fb=await new Promise(r=>{const u=firebase.auth().onAuthStateChanged(x=>{u();r(x);});});
  if(!fb){localStorage.removeItem('currentUser');location.replace('home.html');return;}
  if(!['manager','owner','admin'].includes(currentUser.permission)){ document.getElementById('wrap').innerHTML='<div class="card maint">僅店長以上可用</div>'; hideLoading(); return; }
  try{const s=await window.db.collection('settings').doc('globalConfig').get();if(s.exists)appConfig=s.data();}catch(e){}
  // app 顯示名權威對照（account.empName → displayName）；打卡紀錄自帶的 displayName 可能為舊值或缺漏
  // 快取 12 小時（2026-08-28 加）：原本每次開頁都整批撈 account（目前 37 份，隨人數成長），
  // 只為了組一份顯示名對照表。顯示名極少變動，過期資料頂多是「改名後最多 12 小時才反映」，
  // 純屬顯示層面。另外 v8 client SDK 沒有欄位投影，整份撈會把 password 等欄位一併拉到瀏覽器，
  // 少撈一次就少曝一次（根治要改走 callable，見 project_salary_rules_hardening）。
  const DISP_TTL_H=12, dispCk='dispMap:v1';
  try{
    const c=JSON.parse(localStorage.getItem(dispCk)||'null');
    if(c && Date.now()-c.at < DISP_TTL_H*3600000 && c.map) dispMap=c.map;
  }catch(e){}
  if(!Object.keys(dispMap).length){
    try{
      const acc=await window.db.collection('account').get();
      acc.forEach(d=>{const a=d.data();if(a.empName&&a.displayName)dispMap[a.empName]=a.displayName;});
      try{ localStorage.setItem(dispCk, JSON.stringify({at:Date.now(), map:dispMap})); }catch(e){}
    }catch(e){}
  }
  // 2026-09-23：打卡一律開啟（原本 clockIn.stage 不到層級就整頁擋掉，已移除）
  curDate=todayStr();
  STORES=(appConfig.stores||[]).filter(s=>s!=='人力支援');
  curStore = isAdminOwner()? (STORES[0]||currentUser.store||'') : (currentUser.store||'');
  renderBar();
  document.getElementById('gearBtn').style.display='';
  await load();
  hideLoading();
  const q=new URLSearchParams(location.search);
  if(q.get('ref')==='settings'){ const b=document.getElementById('hdBack'); b.textContent='← 設定'; b.onclick=()=>{location.href='settings.html';}; }
  if(q.get('set')==='1') openAttSet();
};

function renderBar(){
  const storeSel = isAdminOwner()
    ? `<select id="storeSel" onchange="curStore=this.value;storeEmps=[];curEmp='';viewMode==='emp'?setMode('emp'):load();">${STORES.map(s=>`<option value="${s}"${s===curStore?' selected':''}>${s}</option>`).join('')}</select>`
    : `<span style="padding:9px 10px;font-weight:800;">${curStore}</span>`;
  const dateCtrl = viewMode==='day'
    ? `<input type="date" id="dateSel" value="${curDate}" onchange="curDate=this.value;load();">`
    : `<input type="month" id="monthSel" value="${curDate.slice(0,7)}" onchange="if(!this.value)return;curDate=this.value+'-01';viewMode==='emp'?setMode('emp'):load();">`;
  const monthEmps = empsOfMonth();
  const empOpts = monthEmps.length
    ? monthEmps.map(e=>`<option value="${e.name}"${e.name===curEmp?' selected':''}>${e.dn}</option>`).join('')
    : `<option>${curEmp||'（載入中）'}</option>`;
  const empCtrl = viewMode==='emp' ? `<select id="empSel" onchange="curEmp=this.value;load();">${empOpts}</select>` : '';
  const mbtn=(m,l)=>`<button onclick="setMode('${m}')" style="flex:1;padding:8px 4px;border:1.5px solid ${viewMode===m?'var(--primary)':'var(--border)'};background:${viewMode===m?'var(--primary)':'#fff'};color:${viewMode===m?'#fff':'var(--text)'};border-radius:9px;font-size:12.5px;font-weight:800;cursor:pointer;">${l}</button>`;
  // 遲到容許、打卡通知收進右上角 ⚙️（2027-01-01）；通知關著時留一行，免得忘了為什麼沒有缺卡
  const settings = notifyOf(curStore) ? '' : `<button onclick="openAttSet()" style="display:block;width:100%;text-align:left;background:#fff7ed;border:1.5px solid #fed7aa;color:#b45309;border-radius:10px;padding:10px 12px;margin-bottom:12px;font-size:13px;font-weight:800;cursor:pointer;">🔕 ${curStore}目前不判缺卡、不發通知</button>`;
  document.getElementById('wrap').innerHTML = `<div class="bar">
    ${storeSel}${dateCtrl}${empCtrl}
  </div>
  <div style="display:flex;gap:6px;margin-bottom:12px;">${mbtn('day','📅 單日')}${mbtn('month','⚠️ 本月異常')}${mbtn('emp','👤 員工月表')}${mbtn('gap','⚖️ 工時差異')}</div>
  ${settings}
  <div id="reqs"></div><div id="sum"></div><div id="list"><div class="empty">載入中…</div></div>`;
}
async function setMode(m){
  viewMode=m;
  if(m==='emp'){ if(!storeEmps.length) await loadStoreEmps(); if(!empsOfMonth().some(e=>e.name===curEmp)) curEmp=(empsOfMonth()[0]||{}).name||''; }
  renderBar(); load();
}
// 員工月表的名單：離職／調走要看生效日，不能只看狀態——預先登記下個月離職的人，這個月還在上班
// （2026-12-30 實例：登記 1/1 離職，12 月的月表就找不到人）。做到月中才走的，那個月也要查得到。
function empsOfMonth(){
  const first=curDate.slice(0,7)+'-01';
  return storeEmps.filter(e=>!e.left || (e.eff && e.eff>first));
}
async function loadStoreEmps(){
  try{ const s=await window.db.collection('stores').doc(curStore).collection('employees').get();
    storeEmps=[]; s.forEach(d=>{ const e=d.data()||{}; storeEmps.push({name:d.id, dn:dispMap[d.id]||e.displayName||d.id, left:['離職','調走'].includes(e.status), eff:e.retireDate||e.transferDate||''}); });
    storeEmps.sort((a,b)=>a.dn.localeCompare(b.dn,'zh-Hant'));
  }catch(e){ storeEmps=[]; }
}
function empDisplay(name){ return dispMap[name] || (storeEmps.find(x=>x.name===name)||{}).dn || name; }

function tolOf(store){ const c=appConfig.clockIn||{}; const t=(c.tolByStore||{})[store]; return t!=null?t:(c.lateToleranceMin!=null?c.lateToleranceMin:10); }
function notifyOf(store){ const c=appConfig.clockIn||{}; return (c.notifyByStore||{})[store]!==false; }
// ⚙️ 出勤設定（這家店）：只寫有改的那一項
function openAttSet(){
  newTagSeen('gear-att');
  document.getElementById('attSetTitle').textContent='⚙️ '+curStore+' 出勤設定';
  document.getElementById('tolInput').value=tolOf(curStore);
  document.getElementById('notifyChk').checked=notifyOf(curStore);
  document.getElementById('attSetModal').classList.add('active');
}
function closeAttSet(){ document.getElementById('attSetModal').classList.remove('active'); }
async function saveAttSet(){
  const raw=document.getElementById('tolInput').value.trim(), v=Number(raw), on=document.getElementById('notifyChk').checked;
  if(!raw||!Number.isInteger(v)||v<0||v>60){ await uiAlert('遲到容許請輸入 0–60 的整數'); return; }
  const store=curStore, upd={}, tolChg=v!==tolOf(store), ntChg=on!==notifyOf(store);
  if(tolChg) upd['clockIn.tolByStore.'+store]=v;
  if(ntChg) upd['clockIn.notifyByStore.'+store]=on;
  if(!tolChg&&!ntChg){ closeAttSet(); return; }
  showLoading('儲存中…');
  try{
    await window.db.collection('settings').doc('globalConfig').update(upd);
    const c=appConfig.clockIn=appConfig.clockIn||{};
    if(tolChg) (c.tolByStore=c.tolByStore||{})[store]=v;
    if(ntChg) (c.notifyByStore=c.notifyByStore||{})[store]=on;
    closeAttSet(); renderBar(); await load(); hideLoading();
  }catch(e){ hideLoading(); await uiAlert('儲存失敗：'+e.message); }
}
const REQ_REASON_LABELS={forgot:'忘記打卡', device:'手機沒帶／沒電', system:'打不進去（系統）', support:'支援他店不知在哪打', noshift:'沒排班但到場', wrongtime:'打卡時間錯誤', other:'其他'};
// 本月每位員工的補登張數：店長逐筆審核看不出「同一個人一直補」，97.5% 全准就是這樣來的
async function monthlyReqCount(){
  const ym=new Date(Date.now()+8*3600000).toISOString().slice(0,7);
  const out={};
  try{
    const snap=await window.db.collection('stores').doc(curStore).collection('attendanceRequests')
      .where('targetDate','>=',ym+'-01').where('targetDate','<=',ym+'-31').get();
    snap.forEach(d=>{ const r=d.data()||{}; if(r.empName) out[r.empName]=(out[r.empName]||0)+1; });
  }catch(e){ /* 查不到就不顯示次數 */ }
  return out;
}
async function loadRequests(){
  const box=document.getElementById('reqs'); if(!box) return;
  let reqs=[];
  try{
    const snap=await window.db.collection('stores').doc(curStore).collection('attendanceRequests').where('status','==','pending').get();
    snap.forEach(d=>reqs.push({id:d.id,...d.data()}));
  }catch(e){ return; }
  if(!reqs.length){ box.innerHTML=''; return; }
  const cnt=await monthlyReqCount();
  // 該月薪資已送審／已發布 → 標警示（員工端不再擋，改由審核時決定；以現在的狀態為準，送出後才送審的也抓得到）
  const lockedYm={};
  for(const ym of [...new Set(reqs.map(r=>(r.targetDate||'').slice(0,7)).filter(Boolean))]) lockedYm[ym]=await salaryLocked(curStore, ym);
  box.innerHTML=`<div class="card" style="border:1.5px solid #ffd8a8;background:#fff8ee;"><div style="font-size:14px;font-weight:900;color:#c0620f;margin-bottom:8px;">📝 待審核申請（${reqs.length}）</div>`+
    reqs.map(r=>`<div style="border-top:1px dashed #f0d9b0;padding:8px 0;">
      <div style="font-size:14px;font-weight:800;">${empDisplay(r.empName)}
        <span style="color:var(--text-muted);font-weight:600;font-size:13px;">${r.targetDate} ${r.punchType} ${r.requestedTime}</span>
        ${r.claimOnTime?`<span title="申報時間剛好落在排班開始時間附近，系統無從查證" style="font-size:12px;background:#fff7ed;color:#c0620f;border-radius:20px;padding:1px 7px;font-weight:800;">自述準時</span>`:''}
        ${(r.afterSalaryLock||lockedYm[(r.targetDate||'').slice(0,7)])?`<span title="核准後請確認該月工時／薪資是否需要調整" style="font-size:12px;background:#fdecea;color:#b3261e;border-radius:20px;padding:1px 7px;font-weight:800;">⚠️ 薪資已送審</span>`:''}
        <span id="rqm-${r.id}" style="font-size:12px;"></span>
        ${(cnt[r.empName]||0)>=3?`<span title="本月補登張數" style="font-size:12px;background:#fdecea;color:#b3261e;border-radius:20px;padding:1px 7px;font-weight:800;">本月第 ${cnt[r.empName]} 張</span>`:(cnt[r.empName]||0)>1?`<span style="font-size:12px;color:var(--text-muted);font-weight:700;">本月第 ${cnt[r.empName]} 張</span>`:''}</div>
      <div class="meta" style="margin:2px 0;">${r.reasonCode?`<span style="font-size:12px;background:#eef3fb;color:#1557b0;border-radius:20px;padding:1px 7px;font-weight:800;">${REQ_REASON_LABELS[r.reasonCode]||r.reasonCode}</span> ${r.reasonText||''}`:`原因：${r.reason||'<span style="color:#b3261e;">未填</span>'}`}${r.homeStore&&r.homeStore!==r.atStore?` · 原店 ${r.homeStore}`:''}</div>
      <div style="display:flex;gap:8px;margin-top:6px;">
        <button onclick="approveReq('${r.id}')" style="flex:1;padding:8px;background:#e6f4ea;color:#137333;border:none;border-radius:8px;font-weight:800;cursor:pointer;">✅ 核准</button>
        <button onclick="rejectReq('${r.id}')" style="flex:1;padding:8px;background:#fce8e6;color:#c5221f;border:none;border-radius:8px;font-weight:800;cursor:pointer;">❌ 駁回</button>
      </div></div>`).join('')+`</div>`;
  // 每筆補登對得上哪一班（跨夜班的下班在隔天）；對不上的標出來，避免核准錯的補登（2026-09-22 某跨店支援的正職 9/16 07:00 那筆）
  reqs.forEach(async r=>{
    try{
      const m=await matchSchedShift(r.atStore, r.empName, r.homeStore, r.targetDate, r.requestedTime, r.punchType);
      const el=document.getElementById('rqm-'+r.id); if(!el) return;
      el.innerHTML = m.shift
        ? `<span style="color:var(--text-muted);font-weight:700;">→ 補的是 ${fmtMD(m.shiftDate)} ${m.shift} 的班</span>`
        : `<span title="這個時間不在任何一班的打卡範圍內" style="background:#fdecea;color:#b3261e;border-radius:20px;padding:1px 7px;font-weight:800;">⚠️ 時間沒有對應的班</span>`;
    }catch(e){}
  });
}
function fmtMD(ds){ return (+String(ds).slice(5,7))+'/'+(+String(ds).slice(8,10)); }
// 補登卡要自己找出它屬於哪一個排班班次。
// ⚠️ 不補這兩個欄位的後果（某員工 8/5、8/11 就是這樣來的）：
//    補登的上班卡 shift 是空的 → 之後員工打下班卡時，clockPunch 會配對到這張沒有班別的上班卡，
//    matchedShift 拿到空字串 → 直接判成「到場」，而「到場」不計工時。
// 視窗與 clockPunch 一致：上班＝排班起點前1h~後4h、下班＝排班終點前4h~後1h，取最接近的一班。
// 跨夜班的下班卡會落在隔天，所以候選要含前後一天。
// matchSchedShift 已搬到 shift-utils.js（員工送出補登時也要用同一套判斷，2026-09-22）

async function approveReq(id){
  const ref=window.db.collection('stores').doc(curStore).collection('attendanceRequests').doc(id);
  showLoading('核准中…');
  try{
    const snap=await ref.get(); if(!snap.exists){ hideLoading(); return; }
    const r=snap.data();
    // 時間一律以台北時區解讀（原本沒帶 +08:00，會跟著審核者的裝置時區跑）
    const punchMs=Date.parse(`${r.targetDate}T${r.requestedTime}:00+08:00`);
    const deviceTs=new Date(punchMs).toISOString();
    // 依當日排班補回 shift/shiftDate，否則這張卡之後配對不到班 → 被判成「到場」不計工時
    const sm=await matchSchedShift(curStore, r.empName, r.homeStore||curStore, r.targetDate, r.requestedTime, r.punchType);
    // 找同日同類打卡→有則改時間、無則補登
    const att=window.db.collection('stores').doc(curStore).collection('attendance');
    const ex=await att.where('date','==',r.targetDate).where('empName','==',r.empName).get();
    let target=null; ex.forEach(d=>{ if(d.data().type===r.punchType) target=d; });
    const locked=!!r.afterSalaryLock || await salaryLocked(curStore, (r.targetDate||'').slice(0,7));
    const base={ empName:r.empName, displayName:r.displayName||r.empName, date:r.targetDate, type:r.punchType,
      atStore:curStore, homeStore:r.homeStore||curStore, status:'補登', source:'manual', deviceTs, tsMs:punchMs,
      shift:sm.shift, shiftDate:sm.shiftDate, weekday:shiftDayName(r.targetDate),
      lateMin:(r.punchType==='上班' && sm.startMs!=null) ? lateMinutesOf(punchMs, sm.startMs) : 0,
      editedBy:currentUser.empName, editNote:`申請${r.type||'補登/修改'}：${r.reason||''}`, afterSalaryLock:locked, ts:firebase.firestore.FieldValue.serverTimestamp() };
    if(target){
      // 既有卡只改時間；shift 原本是空的才補（不覆蓋系統打卡當下判定的結果）
      const cur=target.data()||{};
      const upd={ deviceTs, tsMs:punchMs, status:'補登', source:'manual', editedBy:currentUser.empName, origTs:cur.deviceTs||'' };
      if(locked) upd.afterSalaryLock=true;
      if(!cur.shift && sm.shift){ upd.shift=sm.shift; upd.shiftDate=sm.shiftDate; }
      // 原判定要留痕：status 被蓋成「補登」等於把「警告/遲到」無痕抹掉，日後查不出這筆本來遲到幾分。
      // 同理 lateMin 也不能放著不管——時間已改成核准的申報時間，舊的分鐘數不再對應那個時間
      // （8 月 22 筆核准後有 20 筆殘留舊 lateMin）。改依核准後的時間重算，採計到分、無條件捨去。
      if(cur.origStatus===undefined) upd.origStatus=cur.status||'';
      if(cur.origLateMin===undefined) upd.origLateMin=(typeof cur.lateMin==='number'?cur.lateMin:0);
      upd.lateMin = (r.punchType==='上班' && sm.startMs!=null) ? lateMinutesOf(punchMs, sm.startMs) : 0;
      await target.ref.set(upd, {merge:true});
    }
    else { await att.add(base); }
    await ref.set({ status:'approved', reviewedBy:currentUser.empName, reviewedAt:new Date().toISOString() }, {merge:true});
    hideLoading(); await loadRequests(); await load();
    if(locked) await uiAlert(`⚠️ ${r.targetDate.slice(0,7)} 的薪資已送審，這筆補登核准後請確認工時／薪資是否需要調整。`);
  }catch(e){ hideLoading(); await uiAlert('核准失敗：'+e.message); }
}
async function rejectReq(id){
  const note=await uiPrompt('駁回原因（會通知員工）：','');
  if(note===null) return;
  showLoading('處理中…');
  try{
    await window.db.collection('stores').doc(curStore).collection('attendanceRequests').doc(id)
      .set({ status:'rejected', reviewNote:note, reviewedBy:currentUser.empName, reviewedAt:new Date().toISOString() }, {merge:true});
    hideLoading(); await loadRequests();
  }catch(e){ hideLoading(); await uiAlert('失敗：'+e.message); }
}
async function approveOffline(id){
  if(!(await uiConfirm('核可這筆離線補傳的打卡？\n（確認手機時間與現場相符）'))) return;
  showLoading('核可中…');
  try{
    await window.db.collection('stores').doc(curStore).collection('attendance').doc(id)
      .set({ needReview:false, reviewedBy:(currentUser.empName||''), reviewedAt:new Date().toISOString() }, {merge:true});
    hideLoading(); await load();
  }catch(e){ hideLoading(); await uiAlert('核可失敗：'+e.message); }
}
// 修改／註銷（勞基法：不可直接刪除竄改；一律保留原始時間＋強制原因＋editLog 留痕備查）
let _editId=null, _editRec=null;
// ===== 店長代補（2026-09-16）=====
// 場景：員工離職/長期不補時，由店長依班表代為補登。
// 一律留下 proxyBy／proxyReason；若該月薪資已送審或已發布，另標 afterSalaryLock 提醒工時可能要重算。
let _proxyMiss=null;
async function openProxyPunch(id){
  const ref=window.db.collection('stores').doc(curStore).collection('attendance').doc(id);
  let snap; try{ snap=await ref.get(); }catch(e){ await uiAlert('讀取失敗：'+e.message); return; }
  if(!snap.exists){ await uiAlert('找不到這筆紀錄'); return; }
  _proxyMiss={id, ...snap.data()};
  const note=_proxyMiss.note||'';
  document.getElementById('proxyInfo').innerHTML=`${empDisplay(_proxyMiss.empName)}　${_proxyMiss.date}　班別 <b>${_proxyMiss.shift||'—'}</b>　<span style="color:var(--danger);font-weight:800;">${note||'缺卡'}</span>`;
  document.getElementById('proxyType').value = note.includes('下班') ? '下班' : '上班';
  // 預設時間＝班別的開始/結束，店長再依實際調整
  const segs=(typeof parseShiftSegs==='function')?parseShiftSegs(_proxyMiss.shift||''):[];
  let hh='';
  if(segs.length){
    const h = document.getElementById('proxyType').value==='下班' ? segs[segs.length-1].endH : segs[0].startH;
    const hh24=((Math.floor(h)%24)+24)%24, mm=Math.round((h-Math.floor(h))*60);
    hh=`${String(hh24).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
  }
  document.getElementById('proxyTime').value=hh;
  document.getElementById('proxyReason').value='';
  document.getElementById('proxyModal').style.display='flex';
}
async function saveProxyPunch(){
  if(!_proxyMiss) return;
  const type=document.getElementById('proxyType').value;
  const tv=document.getElementById('proxyTime').value;
  const reason=document.getElementById('proxyReason').value.trim();
  if(!tv){ await uiAlert('請填時間'); return; }
  if(reason.length<3){ await uiAlert('請填代補原因（法規要求留存備查）'); return; }
  showLoading('代補中…');
  try{
    const date=_proxyMiss.date;
    const punchMs=Date.parse(`${date}T${tv}:00+08:00`);
    const sm=await matchSchedShift(curStore, _proxyMiss.empName, _proxyMiss.homeStore||curStore, date, tv, type);
    const locked=await salaryLocked(curStore, date.slice(0,7));
    const att=window.db.collection('stores').doc(curStore).collection('attendance');
    await att.add({
      empName:_proxyMiss.empName, displayName:_proxyMiss.displayName||_proxyMiss.empName, date, type,
      atStore:curStore, homeStore:_proxyMiss.homeStore||curStore, status:'補登', source:'manual',
      deviceTs:new Date(punchMs).toISOString(), tsMs:punchMs,
      shift:sm.shift||_proxyMiss.shift||'', shiftDate:sm.shiftDate||date, weekday:shiftDayName(date),
      lateMin:(type==='上班' && sm.startMs!=null) ? lateMinutesOf(punchMs, sm.startMs) : 0,
      proxyBy:currentUser.empName, proxyReason:reason, afterSalaryLock:locked,
      editedBy:currentUser.empName, editNote:`店長代補：${reason}`,
      ts:firebase.firestore.FieldValue.serverTimestamp(),
    });
    document.getElementById('proxyModal').style.display='none';
    hideLoading(); await uiAlert('✅ 已代補，缺卡會由系統自動註銷');
    await load();
  }catch(e){ hideLoading(); await uiAlert('代補失敗：'+e.message); }
}
// 該月薪資是否已送審／已發布（送審後的補登／代補都要留 afterSalaryLock 記號；員工端 2026-09-24 起不再擋）
async function salaryLocked(store, ym){
  try{
    const d=await window.db.collection('stores').doc(store).collection('salary').doc(ym).get();
    const st=d.exists ? (d.data().status||'draft') : 'draft';
    return ['submitted','published'].includes(st);
  }catch(e){ return false; }
}

async function openEditPunch(id){
  const ref=window.db.collection('stores').doc(curStore).collection('attendance').doc(id);
  let snap; try{ snap=await ref.get(); }catch(e){ await uiAlert('讀取失敗：'+e.message); return; }
  if(!snap.exists){ await uiAlert('找不到這筆紀錄'); return; }
  _editId=id; _editRec=snap.data();
  document.getElementById('editInfo').innerHTML=`${empDisplay(_editRec.empName)}　${_editRec.date}　<b>${_editRec.type}</b>　原打卡時間 <b>${fmtT(_editRec.origTs||_editRec.deviceTs)}</b>`;
  // 缺卡單不能改成打卡：改了單據還在，排程看到就不再開缺卡單，另一張卡永遠沒人管（2026-11-01 查到 79 班只剩上班卡）。要補卡走「代補」
  const isMiss=_editRec.type==='缺卡', editOpt=document.querySelector('input[name=editAct][value=edit]');
  editOpt.disabled=isMiss;
  document.querySelector(`input[name=editAct][value=${isMiss?'void':'edit'}]`).checked=true;
  if(isMiss) document.getElementById('editInfo').innerHTML+='<br>這是缺卡單，只能註銷；要補打卡請關閉後按「代補」。';
  document.getElementById('editTime').value=fmtT(_editRec.deviceTs);
  document.getElementById('editType').value=(_editRec.type==='下班')?'下班':'上班';
  document.getElementById('editStatus').value=_editRec.status||'正常';
  document.getElementById('editReason').value='';
  editActChange();
  document.getElementById('editModal').style.display='flex';
}
function editActChange(){ const act=document.querySelector('input[name=editAct]:checked').value; document.getElementById('editTimeRow').style.display=act==='edit'?'block':'none'; document.getElementById('editApplyBtn').textContent=act==='void'?'確認註銷':'確認修改'; }
function pickReason(t){ document.getElementById('editReason').value=t; }
function closeEditPunch(){ document.getElementById('editModal').style.display='none'; _editId=null; _editRec=null; }
async function applyEditPunch(){
  const reason=document.getElementById('editReason').value.trim();
  if(!reason){ await uiAlert('請填寫修改／註銷原因（法規要求留存備查）'); return; }
  const act=document.querySelector('input[name=editAct]:checked').value;
  if(act==='edit' && _editRec.type==='缺卡'){ await uiAlert('缺卡單不能改成打卡，請用「代補」'); return; }
  const ref=window.db.collection('stores').doc(curStore).collection('attendance').doc(_editId);
  const now=new Date().toISOString(), by=(currentUser.empName||currentUser.displayName||'');
  const AU=firebase.firestore.FieldValue.arrayUnion;
  showLoading('處理中…');
  try{
    if(act==='void'){
      await ref.set({ voided:true, voidReason:reason, voidedBy:by, voidedAt:now,
        editLog:AU({at:now, by, action:'註銷', reason}) }, {merge:true});
    }else{
      const tv=document.getElementById('editTime').value;
      if(!tv){ hideLoading(); await uiAlert('請選擇更正後時間'); return; }
      const [hh,mm]=tv.split(':');
      const nd=new Date(`${_editRec.date}T${hh}:${mm}:00+08:00`);
      const orig=_editRec.origTs||_editRec.deviceTs||''; // 首次修改才鎖原始時間，之後保留最初值
      const ns=document.getElementById('editStatus').value;
      const nt=document.getElementById('editType').value;
      const upd={ deviceTs:nd.toISOString(), tsMs:nd.getTime(), origTs:orig, editedBy:by, editReason:reason, editedAt:now, source:'manual',
        editLog:AU({at:now, by, action:'修改', from:`${_editRec.type||''}/${fmtT(_editRec.deviceTs)}/${_editRec.status||''}`, to:`${nt}/${tv}/${ns}`, reason}) };
      if(nt!==_editRec.type){ upd.type=nt; if(!_editRec.origType) upd.origType=_editRec.type||''; }
      if(ns!==_editRec.status){ upd.status=ns; if(!['遲到','早退','警告'].includes(ns)) upd.lateMin=0; if(!_editRec.origStatus) upd.origStatus=_editRec.status||''; }

      // ⚠️ 時間改了，lateMin/status 是衍生資料，必須跟著重算（2026-08-29 修）。
      //    原本只有「手動改狀態」才會動 lateMin，所以店長把 23:49 更正成 23:05 之後，
      //    畫面會出現「23:05 · 遲到 50 分」這種自相矛盾的紀錄（用戶截圖回報）。
      //    approveReq（核准補登申請）那條路今天已經改成重算，這裡是漏掉的另一條。
      const _segs = parseShiftSegs(_editRec.shift || '');
      const _finalType = upd.type || _editRec.type;
      if(_finalType === '上班' && _segs.length) {
        const _startMs = shiftTimeMs(_editRec.shiftDate || _editRec.date, _segs[0].startH);
        if(isFinite(_startMs)) {
          const _late = lateMinutesOf(nd.getTime(), _startMs);
          upd.lateMin = _late;
          // 審核者沒有手動改狀態 → 依新時間重判（他有改就尊重他的選擇，只修 lateMin）
          if(ns === _editRec.status) {
            const _ci = appConfig.clockIn || {};
            const _tol = (_ci.tolByStore && _ci.tolByStore[curStore] != null) ? _ci.tolByStore[curStore]
                       : (_ci.lateToleranceMin != null ? _ci.lateToleranceMin : 10);
            const _auto = punchLateStatus(_late, _tol);
            if(['正常','警告','遲到'].includes(_editRec.status || '') && _auto !== _editRec.status) {
              upd.status = _auto;
              if(!_editRec.origStatus) upd.origStatus = _editRec.status || '';
            }
          }
        }
      } else if(_finalType === '下班') {
        upd.lateMin = 0;   // 下班卡沒有遲到分鐘數，改成下班就清掉
      }
      await ref.set(upd, {merge:true});
    }
    hideLoading(); closeEditPunch(); await load();
  }catch(e){ hideLoading(); await uiAlert('失敗：'+e.message); }
}
const isAnomRec=r=>['遲到','早退','缺卡'].includes(r.status) && !r.voided;
// 異常分開算（使用者 2026-11-28：異常要分成缺卡跟遲到）；早退有才顯示
const anomCounts=recs=>{ const c={缺卡:0,遲到:0,早退:0}; recs.forEach(r=>{ if(isAnomRec(r)) c[r.status]++; }); return c; };
const anomChipsHtml=c=>['缺卡','遲到','早退'].filter(k=>c[k]).map(k=>` <span style="background:${k==='缺卡'?'var(--danger)':'#d97706'};color:#fff;border-radius:8px;padding:2px 8px;font-size:12px;font-weight:800;">${k} ${c[k]}</span>`).join('');
const anomSumChips=c=>`<div class="chip"><div class="chip-n" style="color:${c.缺卡?'var(--danger)':'var(--text)'}">${c.缺卡}</div><div class="chip-l">缺卡</div></div>
    <div class="chip"><div class="chip-n" style="color:${c.遲到?'#d97706':'var(--text)'}">${c.遲到}</div><div class="chip-l">遲到</div></div>`
  +(c.早退?`<div class="chip"><div class="chip-n" style="color:#d97706">${c.早退}</div><div class="chip-l">早退</div></div>`:'');
let monthFilter='all';   // 本月異常：按上面的數字只看那一類
// ===== 📍 定位留意（2026-10-10，只標記不擋）=====
// 8/1～10/9 資料分析：手機時間竄改 0 筆、不同人共用座標 0 筆，沒有可判定的造假；
// 但有人反覆打出「跟自己上次完全相同的座標」（最多一個月 21 次）。最可能是 iPhone 室內 Wi-Fi 定位快取，
// 也無法排除改定位工具 → 只標給店長留意，不擋卡、不通知員工。
// 距門市剛好 0m＝座標跟門市中心點完全一樣，也一併標出。
// 只在已載入整月資料的檢視（本月異常、員工月表）計算，不另外讀資料。
const GEO_REPEAT_MIN=5;   // 同一人同一座標本月出現幾次以上才標
let GEO_FLAGS={};          // 打卡 id → 標記文字
function geoKey(r){ return (r.lat!=null&&r.lng!=null&&(r.type==='上班'||r.type==='下班')&&r.source==='app'&&!r.voided) ? Number(r.lat).toFixed(7)+','+Number(r.lng).toFixed(7) : ''; }
function computeGeoFlags(recs){
  GEO_FLAGS={};
  const cnt={}; recs.forEach(r=>{ const k=geoKey(r); if(k){ const kk=r.empName+'|'+k; cnt[kk]=(cnt[kk]||0)+1; } });
  const byEmp={};
  recs.forEach(r=>{
    const k=geoKey(r); if(!k) return;
    const n=cnt[r.empName+'|'+k], zero=r.distanceM===0;
    if(n<GEO_REPEAT_MIN && !zero) return;
    GEO_FLAGS[r.id]=[n>=GEO_REPEAT_MIN?`定位重複×${n}`:'', zero?'距門市0m':''].filter(Boolean).join('・');
    const e=byEmp[r.empName]||(byEmp[r.empName]={rep:0,zero:0}); if(n>=GEO_REPEAT_MIN) e.rep++; if(zero) e.zero++;
  });
  return byEmp;
}
function geoNoticeCard(byEmp){
  const list=Object.entries(byEmp); if(!list.length) return '';
  return `<div class="card" style="background:#fffbeb;border:1px solid #fde68a;">
    <div style="font-size:13px;font-weight:900;color:#b45309;margin-bottom:6px;">📍 定位留意（僅供參考，不影響打卡）</div>
    ${list.map(([emp,e])=>`<div style="font-size:12.5px;padding:3px 0;"><a href="javascript:void(0)" onclick="gotoEmp('${String(emp).replace(/'/g,"\\'")}')" style="font-weight:800;color:var(--primary);">${empDisplay(emp)}</a>　${[e.rep?`同一座標 ${e.rep} 筆`:'',e.zero?`距門市 0m ${e.zero} 筆`:''].filter(Boolean).join('、')}</div>`).join('')}
    <div style="font-size:12px;color:var(--muted);margin-top:6px;line-height:1.6;">同一人本月有 ${GEO_REPEAT_MIN} 筆以上座標完全相同（到小數 7 位）。常見原因是 iPhone 在室內用 Wi-Fi 定位會回傳同一點；也可能是改定位工具。可對照排班與現場狀況判斷，不需要逐筆處理。</div>
  </div>`;
}
async function gotoEmp(emp){ curEmp=emp; await setMode('emp'); }
// 單筆打卡列（day/月/員工月表共用；showEmp 時前綴員工名）
function punchRow(r, showEmp){
  const tag=r.type==='上班'?'tag-in':r.type==='下班'?'tag-out':'tag-visit';
  const anom=isAnomRec(r), voided=!!r.voided;
  const sc=anom?'s-bad':r.status==='警告'?'s-warn':r.status==='到場'?'s-visit':'s-ok';
  const st=r.status==='遲到'?`遲到 ${r.lateMin||''} 分`:r.status==='警告'?`遲到 ${r.lateMin||''} 分(容許內)`:r.status==='缺卡'?(r.note||'缺卡'):r.status||'';
  const time=fmtT(r.deviceTs);
  const srcTag = r.origTs?'<span style="font-size:12px;color:#8a5cf6;font-weight:800;">·已修改</span>'
    : r.source==='manual'?'<span style="font-size:12px;color:#8a5cf6;font-weight:800;">·補登</span>'
    : r.source==='offline'?'<span style="font-size:12px;color:#b45309;font-weight:800;">·📴離線</span>'
    : r.source==='system'?'<span style="font-size:12px;color:#d93025;font-weight:800;">·系統</span>':'';
  const needRev = r.source==='offline' && r.needReview;
  const reviewBtn = needRev?`<button onclick="approveOffline('${r.id}')" title="核可離線打卡" style="background:#e6f4ea;color:#137333;border:none;border-radius:8px;padding:5px 9px;font-weight:800;font-size:12px;cursor:pointer;margin-left:6px;">✔核可</button>`:'';
  const editBtn=`<button onclick="openEditPunch('${r.id}')" title="修改／註銷（需填原因，保留原始紀錄）" style="background:#eef2ff;color:#4338ca;border:none;border-radius:8px;padding:5px 9px;font-weight:800;font-size:12px;cursor:pointer;margin-left:6px;">✏️</button>`;
  const proxyBtn=(!r.voided && (r.status==='缺卡'||r.type==='缺卡'))
    ? `<button onclick="openProxyPunch('${r.id}')" title="店長代為補登（會留下代補記號）" style="background:#fff7ed;color:#c0620f;border:none;border-radius:8px;padding:5px 9px;font-weight:800;font-size:12px;cursor:pointer;margin-left:6px;">🧑‍💼代補</button>` : '';
  // 底色依「要不要處理」分流（2026-08-28）：原本缺卡／遲到／早退三種共用同一個紅底，
  // 但缺卡是待辦（影響工時與薪資，要去催補登、補完就消失），遲到／早退是既成事實
  // （店長做什麼都不會讓它消失）。同色會讓整片紅字失去輕重，跟首頁那張卡是同一個道理。
  const isMissRec = !voided && (r.status==='缺卡'||r.type==='缺卡');
  const isLateRec = !voided && (r.status==='遲到'||r.status==='早退');
  const rowStyle = voided ? 'opacity:.55;text-decoration:line-through;'
    : isMissRec ? 'border-left:3px solid var(--danger);padding-left:8px;background:#fff5f5;border-radius:6px;'
    : isLateRec ? 'border-left:3px solid var(--warn);padding-left:8px;background:#fffbeb;border-radius:6px;'
    : '';
  const empLbl=showEmp?`<span style="font-weight:800;min-width:52px;">${empDisplay(r.empName)}</span>`:'';
  let h=`<div class="prow" style="${rowStyle}">${empLbl}
    <span class="ptag ${tag}">${r.type}</span>
    <span style="font-weight:800;">${time}</span>
    <span class="meta">@${r.atStore}${r.distanceM!=null?` · ${r.distanceM}m`:''}${r.accuracy!=null&&r.accuracy>100?`<span style="color:#c5221f;font-weight:800;" title="手機沒用到 GPS，退回基地台/WiFi 粗略定位，這筆的位置不可信"> · ⚠️定位誤差±${Math.round(r.accuracy)}m</span>`:''}${r.shift?` · 班 ${r.shift}`:''}${r.homeStore&&r.homeStore!==r.atStore?` · 原店 ${r.homeStore}`:''}${GEO_FLAGS[r.id]?`<span style="color:#b45309;font-weight:800;" title="座標與本人本月其他打卡完全相同，或剛好在門市中心點；可能是 iPhone 室內定位快取，也可能是改定位工具，僅供留意"> · 📍${GEO_FLAGS[r.id]}</span>`:(r.distanceM===0&&r.source==='app'?`<span style="color:#b45309;font-weight:800;" title="座標跟門市中心點完全一樣，僅供留意"> · 📍距門市0m</span>`:'')}${srcTag}${voided?' · <span style="color:var(--danger);font-weight:800;">已註銷</span>':''}</span>
    <span class="pstat ${needRev?'s-warn':sc}">${needRev?'離線待核':(anom?'⚠️ '+st:st)}</span>${reviewBtn}${voided?'':proxyBtn}${voided?'':editBtn}
  </div>`;
  if(r.note) h+=`<div class="meta" style="padding:0 0 6px 4px;">💬 ${r.note}${r.noteBy?`（${r.noteBy}）`:''}</div>`;
  // 員工在打卡當下自己留的說明（遲到才想起來打卡時；只是說明，時間未被修改）
  if(r.empNote) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#c0620f;">🗣️ 員工說明：${r.empNote}</div>`;
  if(r.proxyBy) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#8a5cf6;">🧑‍💼 店長代補（${r.proxyBy}）${r.proxyReason?`：${r.proxyReason}`:''}${r.afterSalaryLock?' · ⚠️ 薪資已送審後補登，工時可能需重算':''}</div>`;
  else if(r.afterSalaryLock) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#b3261e;">⚠️ 薪資已送審後才核准的補登，工時可能需重算</div>`;
  if(r.origStatus && r.origStatus!==r.status) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#8a5cf6;">🕰️ 原判定：${r.origStatus}${r.origLateMin?` ${r.origLateMin} 分`:''}（補登後改為 ${r.status}）</div>`;
  if(r.editReason||r.voidReason) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#8a5cf6;">✏️ ${voided?'註銷':'修改'}原因：${r.voidReason||r.editReason}${(r.voidedBy||r.editedBy)?`（${r.voidedBy||r.editedBy}）`:''}${(r.origTs&&!voided)?` · 原時間 ${fmtT(r.origTs)}`:''}</div>`;
  if(!voided && r.otStatus){
    if(r.otStatus==='pending') h+=`<div style="padding:2px 0 8px 4px;font-size:12px;color:#c0620f;line-height:1.6;">📝 加班申請待審：<b>${r.otContent||'—'}</b> <button onclick="approveOt('${r.id}')" style="background:#e6f4ea;color:#137333;border:none;border-radius:8px;padding:4px 10px;font-weight:800;font-size:12px;cursor:pointer;margin-left:4px;">✔同意</button><button onclick="rejectOt('${r.id}')" style="background:#fce8e6;color:#c5221f;border:none;border-radius:8px;padding:4px 10px;font-weight:800;font-size:12px;cursor:pointer;margin-left:4px;">✕否</button></div>`;
    else if(r.otStatus==='approved') h+=`<div class="meta" style="padding:0 0 6px 4px;color:#137333;font-weight:700;">✅ 加班已核准（計工時）${r.otContent?'：'+r.otContent:''}${otReviseBtn(r,'rejected')}</div>`;
    else if(r.otStatus==='rejected') h+=`<div class="meta" style="padding:0 0 6px 4px;color:#94a3b8;">❌ 加班未准${r.otReason?'：'+r.otReason:''}（不計工時）${otReviseBtn(r,'approved')}</div>`;
    else if(r.otStatus==='private') h+=`<div class="meta" style="padding:0 0 6px 4px;color:#64748b;">🅿️ 不計工時（非加班／私事）${r.otContent?`・${r.otContent}`:''}</div>`;
    if(r.otReviseReason) h+=`<div class="meta" style="padding:0 0 6px 4px;color:#8a5cf6;">✏️ 加班改判原因：${r.otReviseReason}${r.otReviewedBy?`（${r.otReviewedBy}）`:''}</div>`;
  }
  return h;
}
async function approveOt(id){
  if(!(await uiConfirm('同意這筆加班？\n（會計入有效工時，並請記得到排班表調整班別）'))) return;
  showLoading('處理中…');
  try{
    await window.db.collection('stores').doc(curStore).collection('attendance').doc(id)
      .set({ otStatus:'approved', otReviewedBy:(currentUser.empName||''), otReviewedAt:new Date().toISOString() },{merge:true});
    hideLoading(); await uiAlert('✅ 已核准加班，請記得到排班表調整班別'); await load();
  }catch(e){ hideLoading(); await uiAlert('失敗：'+e.message); }
}
async function rejectOt(id){
  const reason=await uiPrompt('未准原因（會存檔，員工可在「我的出勤」看到）：\n例：非必要加班／未事先報備／時段誤打','');
  if(reason===null) return;
  showLoading('處理中…');
  try{
    await window.db.collection('stores').doc(curStore).collection('attendance').doc(id)
      .set({ otStatus:'rejected', otReason:reason, otReviewedBy:(currentUser.empName||''), otReviewedAt:new Date().toISOString() },{merge:true});
    hideLoading(); await load();
  }catch(e){ hideLoading(); await uiAlert('失敗：'+e.message); }
}
// 加班改判：審完之後才發現判錯，原本沒有任何 UI 可以回頭改（按鈕只在 otStatus==='pending' 時渲染），
// 唯一辦法是進 Firebase Console 改欄位。而誤駁回是有代價的——calcHours 只有 ot==='approved' 才把
// 超出排班的時數計入，否則封頂在排班時數，等於員工那段加班算不進薪資，店長自己還救不回來。
// 比照修改／註銷的慣例：強制填原因、寫進 editLog，不做無痕改。（2026-08-28）
const otReviseBtn=(r,to)=>`<button onclick="reviseOt('${r.id}','${to}')" title="改判（需填原因，留存 editLog 備查）" style="background:#eef2ff;color:#4338ca;border:none;border-radius:8px;padding:3px 9px;font-weight:800;font-size:12px;cursor:pointer;margin-left:6px;">改判為${to==='approved'?'同意':'不准'}</button>`;
async function reviseOt(id, to){
  const fromLbl = to==='approved' ? '不准' : '同意';
  const label = to==='approved' ? '改判為「同意加班」\n→ 超出排班的時數會計入工時'
    : '改判為「不准加班」\n→ 超出排班的時數不計工時';
  const reason=await uiPrompt(`${label}\n\n請填改判原因（存檔留痕，員工在「我的出勤」看得到）：`,'');
  if(reason===null) return;
  if(!reason.trim()){ await uiAlert('請填寫改判原因（法規要求留存備查）'); return; }
  showLoading('處理中…');
  try{
    const now=new Date().toISOString(), by=(currentUser.empName||currentUser.displayName||'');
    const AU=firebase.firestore.FieldValue.arrayUnion;
    await window.db.collection('stores').doc(curStore).collection('attendance').doc(id)
      .set({ otStatus:to,
        otReason: to==='rejected' ? reason.trim() : null,   // 改判為同意時清掉舊的未准原因
        otReviseReason:reason.trim(), otReviewedBy:by, otReviewedAt:now,
        editLog:AU({at:now, by, action:'加班改判', from:fromLbl, to:(to==='approved'?'同意':'不准'), reason:reason.trim()}) },{merge:true});
    hideLoading();
    await uiAlert(to==='approved'?'✅ 已改判為同意加班（超時已計入工時）':'已改判為不准加班（超時不計工時）');
    await load();
  }catch(e){ hideLoading(); await uiAlert('失敗：'+e.message); }
}
// 有效工時：以排班時數為基準(超時封頂)、核准加班才加、到場/私事不計；跨日自動接續
function schedHours(sh){ return shiftTotalHours(sh); }   // 見 shift-utils.js（支援半點班／兩頭班）
function calcHours(recs){
  const pts=recs.filter(r=>(r.type==='上班'||r.type==='下班') && r.status!=='缺卡' && !r.voided)
    .map(r=>({type:r.type,t:(typeof r.tsMs==='number'?r.tsMs:Date.parse(r.deviceTs||r.date||'')),shift:r.shift||'',ot:r.otStatus||null}))
    .filter(r=>isFinite(r.t)).sort((a,b)=>a.t-b.t);
  let hours=0,open=null;
  pts.forEach(p=>{
    if(p.type==='上班')open=p;
    else if(open){
      const actual=(p.t-open.t)/3600000;
      if(actual>0){ const otA=open.ot==='approved'||p.ot==='approved'; const sc=schedHours(open.shift||p.shift); hours+= sc>0?(otA?actual:Math.min(actual,sc)):(otA?actual:0); }
      open=null;
    }
  });
  return hours;
}
function dayHdr(dt){ const [y,m,d]=dt.split('-'); const wd=['日','一','二','三','四','五','六'][new Date(+y,+m-1,+d).getDay()]; return `${+m}/${+d}（${wd}）`; }
function addDays(ds,n){ const d=new Date(ds+'T00:00:00'); d.setDate(d.getDate()+n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
const gd=r=>r.shiftDate||r.date; // 歸班日（跨日夜班下班歸到上班那天）
async function fetchMonth(){ // 讀當月整店打卡（多讀次月1號以接住月底夜班的隔日下班）
  const ym=curDate.slice(0,7); const [y,m]=ym.split('-').map(Number);
  const nextFirst=`${m===12?y+1:y}-${String(m===12?1:m+1).padStart(2,'0')}-01`;
  const snap=await window.db.collection('stores').doc(curStore).collection('attendance').where('date','>=',ym+'-01').where('date','<=',nextFirst).get();
  const recs=[]; snap.forEach(d=>recs.push({id:d.id,...d.data()})); return recs;
}
async function load(){
  loadRequests();
  const tolEl=document.getElementById('tolInput'); if(tolEl) tolEl.value=tolOf(curStore);
  const nfEl=document.getElementById('notifyChk'); if(nfEl) nfEl.checked=notifyOf(curStore);
  if(viewMode==='month') return loadMonth();
  if(viewMode==='emp') return loadEmp();
  if(viewMode==='gap') return loadGap();
  return loadDay();
}
async function loadDay(){
  GEO_FLAGS={};
  const list=document.getElementById('list'); if(list) list.innerHTML='<div class="empty">載入中…</div>';
  let recs=[];
  try{ // 讀當天+隔天，依歸班日(shiftDate)過濾，讓跨日夜班整段顯示在開始日
    const snap=await window.db.collection('stores').doc(curStore).collection('attendance').where('date','>=',curDate).where('date','<=',addDays(curDate,1)).get();
    snap.forEach(d=>{ const r={id:d.id,...d.data()}; if(gd(r)===curDate) recs.push(r); });
  }catch(e){ if(list) list.innerHTML=`<div class="empty">讀取失敗：${e.message}</div>`; return; }
  recs.sort((a,b)=>(a.deviceTs||'').localeCompare(b.deviceTs||''));
  const ac=anomCounts(recs), visits=recs.filter(r=>r.status==='到場').length, emps=[...new Set(recs.map(r=>r.empName))];
  document.getElementById('sum').innerHTML=`<div class="sumbar">
    <div class="chip"><div class="chip-n">${emps.length}</div><div class="chip-l">有打卡人數</div></div>
    ${anomSumChips(ac)}
    <div class="chip"><div class="chip-n" style="color:${visits?'var(--primary)':'var(--text)'}">${visits}</div><div class="chip-l">到場記錄</div></div>
  </div>`;
  if(!recs.length){ if(list) list.innerHTML='<div class="empty">這天尚無打卡記錄</div>'; return; }
  const byEmp={}; recs.forEach(r=>{ (byEmp[r.empName]=byEmp[r.empName]||[]).push(r); });
  let html='';
  Object.entries(byEmp).forEach(([emp,list2])=>{
    const dn=empDisplay(emp); const anomChip=anomChipsHtml(anomCounts(list2));
    html+=`<div class="card"><div class="emp-name">${dn}${anomChip}</div>`;
    list2.forEach(r=>{ html+=punchRow(r,false); });
    html+=`</div>`;
  });
  if(list) list.innerHTML=html;
}
let _monthRecsCache=null;   // { key:'店|年月', recs }：切篩選不重讀整月
function setMonthFilter(k){ monthFilter = monthFilter===k ? 'all' : k; loadMonth(true); }
async function loadMonth(fromCache){
  const list=document.getElementById('list'); list.innerHTML='<div class="empty">載入中…</div>';
  const ym=curDate.slice(0,7);
  const ck=curStore+'|'+ym;
  let recs=[];
  if(fromCache && _monthRecsCache && _monthRecsCache.key===ck) recs=_monthRecsCache.recs;
  else { try{ recs=(await fetchMonth()).filter(r=>String(gd(r)).startsWith(ym)); }catch(e){ list.innerHTML=`<div class="empty">讀取失敗：${e.message}</div>`; return; } _monthRecsCache={key:ck,recs}; }
  const geoNote=geoNoticeCard(computeGeoFlags(recs));
  const anoms=recs.filter(r=>isAnomRec(r) || (r.source==='offline'&&r.needReview&&!r.voided) || (r.otStatus==='pending'&&!r.voided)).sort((a,b)=>(gd(a)+(a.deviceTs||'')).localeCompare(gd(b)+(b.deviceTs||'')));
  const cnt=t=>anoms.filter(r=>r.status===t).length;
  // 2026-09-16 使用者指示：遲到不算「待處理」——它是既成事實，店長做什麼都不會消失；
  // 待處理＝真的要動手的（缺卡未補、離線補傳待複核、加班待審）。遲到照常列在下面清單裡供查看。
  const todo=anoms.filter(r=>r.status!=='遲到');
  // 缺卡、遲到分開（使用者 2026-11-28）；按數字只看那一類，再按一次回到全部
  const fchip=(key,n,label,col)=>`<div class="chip" onclick="setMonthFilter('${key}')" style="cursor:pointer;${monthFilter===key?'outline:2px solid '+col+';':''}"><div class="chip-n" style="color:${n?col:'var(--text)'}">${n}</div><div class="chip-l">${label}</div></div>`;
  document.getElementById('sum').innerHTML=`<div class="sumbar">
    ${fchip('todo',todo.length,'本月待處理','var(--danger)')}
    ${fchip('缺卡',cnt('缺卡'),'缺卡','var(--danger)')}
    ${fchip('遲到',cnt('遲到'),'遲到','#d97706')}
    ${cnt('早退')?fchip('早退',cnt('早退'),'早退','#d97706'):''}
  </div>`;
  if(!anoms.length){ list.innerHTML=geoNote+'<div class="empty">🎉 本月無異常</div>'; return; }
  const shown=monthFilter==='all'?anoms:monthFilter==='todo'?todo:anoms.filter(r=>r.status===monthFilter);
  if(!shown.length){ list.innerHTML=geoNote+`<div class="empty">本月沒有${monthFilter==='todo'?'待處理':monthFilter}</div>`; return; }
  const byDate={}; shown.forEach(r=>{ const k=gd(r); (byDate[k]=byDate[k]||[]).push(r); });
  let html='';
  Object.keys(byDate).sort().forEach(dt=>{
    html+=`<div class="card"><div class="emp-name">${dayHdr(dt)}</div>`;
    byDate[dt].sort((a,b)=>(a.deviceTs||'').localeCompare(b.deviceTs||'')).forEach(r=>{ html+=punchRow(r,true); });
    html+=`</div>`;
  });
  list.innerHTML=geoNote+html;
}
async function loadEmp(){
  const list=document.getElementById('list');
  if(!curEmp){ document.getElementById('sum').innerHTML=''; list.innerHTML='<div class="empty">請選擇員工</div>'; return; }
  list.innerHTML='<div class="empty">載入中…</div>';
  const ym=curDate.slice(0,7);
  let all=[]; try{ all=await fetchMonth(); }catch(e){ list.innerHTML=`<div class="empty">讀取失敗：${e.message}</div>`; return; }
  const recs=all.filter(r=>r.empName===curEmp && String(gd(r)).startsWith(ym));
  computeGeoFlags(recs);
  const hours=calcHours(recs);
  document.getElementById('sum').innerHTML=`<div class="sumbar">
    <div class="chip"><div class="chip-n" style="color:#137333">${hours.toFixed(1)}</div><div class="chip-l">本月有效工時(h)</div></div>
    ${anomSumChips(anomCounts(recs))}
  </div>`;
  if(!recs.length){ list.innerHTML='<div class="empty">本月無打卡記錄</div>'; return; }
  const byDate={}; recs.forEach(r=>{ const k=gd(r); (byDate[k]=byDate[k]||[]).push(r); });
  let html='';
  Object.keys(byDate).sort().forEach(dt=>{
    html+=`<div class="card"><div class="emp-name">${dayHdr(dt)}</div>`;
    byDate[dt].sort((a,b)=>(a.deviceTs||'').localeCompare(b.deviceTs||'')).forEach(r=>{ html+=punchRow(r,false); });
    html+=`</div>`;
  });
  list.innerHTML=html;
}

// ===== ⚖️ 工時差異（2026-10-10）：排定時數 vs 有效工時，逐人列出差距大的日子 =====
// 有效工時沿用 calcHours（超時封頂、核准加班才加、到場不計），所以差異多半是「少」：
// 整班沒打卡、缺卡沒補、遲到早退。只算到昨天（今天的班還沒結束）。
// 排班的取法與缺卡排程 scheduledMissingClock 相同：派出店的「支援X」顯示列不算、接收店的 supportEmp 才算。
const GAP_DAYS=["週一","週二","週三","週四","週五","週六","週日"];
async function loadGap(){
  const list=document.getElementById('list'); list.innerHTML='<div class="empty">載入中…</div>';
  const ym=curDate.slice(0,7), [y,m]=ym.split('-').map(Number), nd=new Date(y,m,0).getDate(), today=todayStr();
  const dates=[]; for(let d=1;d<=nd;d++){ const ds=`${ym}-${String(d).padStart(2,'0')}`; if(ds<today) dates.push(ds); }
  if(!dates.length){ document.getElementById('sum').innerHTML=''; list.innerHTML='<div class="empty">這個月還沒有已結束的日子</div>'; return; }
  let recs=[], weeks={};
  try{
    recs=(await fetchMonth()).filter(r=>String(gd(r)).startsWith(ym));
    await Promise.all([...new Set(dates.map(shiftWeekStr))].map(async wk=>{
      const w=await window.db.collection('stores').doc(curStore).collection('weeks').doc(wk).get();
      weeks[wk]=w.exists?(w.data().records||[]):[];
    }));
  }catch(e){ list.innerHTML=`<div class="empty">讀取失敗：${e.message}</div>`; return; }
  // 排定：emp|date → {h, shift}
  const sched={};
  dates.forEach(ds=>{
    const p=ds.split('-'), dn=GAP_DAYS[(new Date(+p[0],+p[1]-1,+p[2]).getDay()+6)%7];
    (weeks[shiftWeekStr(ds)]||[]).forEach(r=>{
      if(r.day!==dn || String(r.location||'').startsWith('支援')) return;
      const isSup=r.supportEmp && r.approvalStatus==='approved';
      const emp=(r.name && !String(r.name).startsWith('🆘')) ? r.name : (isSup ? r.supportEmp.slice(r.supportEmp.indexOf('-')+1) : '');
      const h=shiftTotalHours(r.shift||'');
      if(!emp || !(h>0)) return;
      const k=emp+'|'+ds, o=sched[k]||(sched[k]={h:0,shift:[]}); o.h+=h; o.shift.push(r.shift);
    });
  });
  // 實際：emp|date → 該日打卡
  const act={}; recs.forEach(r=>{ const ds=gd(r); if(!dates.includes(ds)) return; (act[r.empName+'|'+ds]=act[r.empName+'|'+ds]||[]).push(r); });
  const byEmp={};
  new Set([...Object.keys(sched),...Object.keys(act)]).forEach(k=>{
    const [emp,ds]=k.split('|'), sc=sched[k], rs=act[k]||[];
    const ah=calcHours(rs), sh=sc?sc.h:0;
    if(!sh && !(ah>0)) return;   // 沒排班、也沒算到工時（純到場）→ 不列
    const e=byEmp[emp]||(byEmp[emp]={emp,sh:0,ah:0,days:[]});
    e.sh+=sh; e.ah+=ah;
    const diff=ah-sh;
    if(Math.abs(diff)>=0.5){
      const openMiss=rs.some(r=>r.type==='缺卡'&&!r.voided);
      const punched=rs.some(r=>(r.type==='上班'||r.type==='下班')&&!r.voided);
      const why=!sh?'未排班出勤（核准加班）':openMiss?'缺卡未補':!punched?'整班沒打卡':!(ah>0)?'只有一張卡（缺上班或下班卡）':diff<0?'遲到／早退':'核准加班';
      e.days.push({ds,shift:sc?sc.shift.join('、'):'—',sh,ah,diff,why});
    }
  });
  const emps=Object.values(byEmp).sort((a,b)=>(a.ah-a.sh)-(b.ah-b.sh));
  const tS=emps.reduce((a,e)=>a+e.sh,0), tA=emps.reduce((a,e)=>a+e.ah,0), f=x=>(Math.round(x*10)/10).toFixed(1);
  document.getElementById('sum').innerHTML=`<div class="sumbar">
    <div class="chip"><div class="chip-n">${f(tS)}</div><div class="chip-l">排定時數(h)</div></div>
    <div class="chip"><div class="chip-n" style="color:#137333">${f(tA)}</div><div class="chip-l">有效工時(h)</div></div>
    <div class="chip"><div class="chip-n" style="color:${tA-tS<0?'var(--danger)':'var(--text)'}">${tA-tS>0?'+':''}${f(tA-tS)}</div><div class="chip-l">差異(h)</div></div>
  </div>
  <div style="font-size:12px;color:var(--muted);margin:-4px 2px 10px;line-height:1.6;">算到昨天為止。有效工時＝排班時數封頂、核准加班才加；差異大多是整班沒打卡或缺卡沒補，補登核准後會跟著更新。</div>`;
  if(!emps.length){ list.innerHTML='<div class="empty">本月尚無排班與打卡資料</div>'; return; }
  list.innerHTML=emps.map(e=>{
    const d=e.ah-e.sh, col=d<=-0.5?'var(--danger)':d>=0.5?'#137333':'var(--text)';
    const rows=e.days.sort((a,b)=>a.ds.localeCompare(b.ds)).map(x=>`<div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--border);font-size:12.5px;">
      <span style="width:86px;font-weight:700;">${dayHdr(x.ds)}</span><span style="flex:1;color:var(--muted);">${x.shift}</span>
      <span style="white-space:nowrap;">${f(x.sh)}→${f(x.ah)}h</span>
      <span style="white-space:nowrap;font-weight:800;color:${x.diff<0?'var(--danger)':'#137333'};">${x.diff>0?'+':''}${f(x.diff)}</span></div>
      <div style="font-size:12px;color:var(--muted);margin:-3px 0 4px 94px;">${x.why}</div>`).join('');
    return `<div class="card"><details${e.days.length?'':' style="pointer-events:none;"'}>
      <summary style="display:flex;align-items:center;gap:8px;cursor:pointer;list-style:none;">
        <span class="emp-name" style="flex:1;margin:0;">${empDisplay(e.emp)}</span>
        <span style="font-size:12.5px;color:var(--muted);white-space:nowrap;">排 ${f(e.sh)}／實 ${f(e.ah)}</span>
        <span style="font-weight:900;color:${col};white-space:nowrap;min-width:48px;text-align:right;">${d>0?'+':''}${f(d)}h</span>
      </summary>
      ${e.days.length?`<div style="margin-top:8px;">${rows}</div>`:''}
    </details>${e.days.length?`<div style="font-size:12px;color:var(--muted);margin-top:4px;">${e.days.length} 天有差異，點名字展開</div>`:''}</div>`;
  }).join('');
}
