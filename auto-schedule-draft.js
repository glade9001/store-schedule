// 排班頁「🤖 產生草稿」：讀設定與資料 → auto-schedule-core.js asGenerateDraft → 預覽 → 店長按套用才填進班表。
// 開放：能排這家店的人都看得到按鈕；設定未完成就點 → 請他先去自動排班設定。
// ⚠️ 鐵則（使用者 2026-09-22）：不可改過去資料，尤其已發布的班表 —— 已發布／已過去的週一律不能產生、不能套用；
//    只填空白格，店長已排的格子不動。
// 依賴 schedule-v2-page.js 的全域：appData、appConfig、currentUser、virtualRowNames、weekPublishData、
//   isHistoryWeek、isAutoPublished、canScheduleStore、syncUIToMemory、renderSchedule、triggerAutoSave、
//   deductLeave、checkHolidayCompOnSave、showLoading、hideLoading、showToast、getDisplayName
// 本檔頂層只用 function 與 var（前綴 asd），避免跟頁面撞名。

var asdLast = null; // 最近一次草稿結果 { week, store, res }

/** 能排這家店的人都看得到按鈕（2026-09-22 起不限美德）；設定還沒完成時點了會請他先去設定 */
function asdAllowedUser(store) {
  return canScheduleStore(store);
}

/** 設定算「完成」：已儲存，且至少一天有人數需求、至少一個自動排班的人有可上班別（空白存檔不算） */
function asdConfigReady(cfg) {
  if (!cfg) return false;
  var hasDemand = asDayNames().some(function (d) { return ((cfg.demand || {})[d] || []).length > 0; });
  var hasStaff = Object.keys(cfg.staff || {}).some(function (n) {
    var st = cfg.staff[n];
    return st && st.auto && ((st.term || []).length > 0 || Object.keys(st.termDays || {}).length > 0);
  });
  return hasDemand && hasStaff;
}

// 2026-12-07 選單整併：「自動排班設定」不再是選單項目，改從排班頁這顆按鈕進入
function asdOpenSetup() {
  var store = document.getElementById('storeSelector').value;
  location.href = 'auto-schedule.html?store=' + encodeURIComponent(store) + '&ref=' + encodeURIComponent('schedule-V2.html?mode=admin');
}

async function asdGoSetup(store) {
  if (await uiConfirm('「' + store + '」需先完成排班設定（每天各時段需要幾人、每個人可上的班別），才能自動排班。\n\n要現在前往設定嗎？', { ok: '前往設定', cancel: '先不要' })) {
    location.href = 'auto-schedule.html?store=' + encodeURIComponent(store) + '&ref=' + encodeURIComponent('schedule-V2.html?mode=admin');
  }
}

/** 這週能不能產生草稿：回傳 '' ＝可以，否則是原因 */
function asdBlockReason(store, week) {
  if (!canScheduleStore(store)) return '沒有這家店的排班權限';
  if (isHistoryWeek(week)) return '已過去的週不能自動排班';
  var pd = weekPublishData[week] || {};
  if (pd.published || isAutoPublished(week)) return '已發布的班表不能自動排班';
  return '';
}

/** 發布狀態、歷史鎖定、換店換週後都呼叫：更新按鈕顯示 */
function asdRefreshBtn() {
  var btn = document.getElementById('draftBtn');
  if (!btn) return;
  var store = document.getElementById('storeSelector').value;
  var week = document.getElementById('weekSelector').value;
  var cfgBtn = document.getElementById('draftCfgBtn');
  if (!asdAllowedUser(store)) { btn.style.display = 'none'; if (cfgBtn) cfgBtn.style.display = 'none'; return; }
  btn.style.display = 'inline-flex';
  if (cfgBtn) cfgBtn.style.display = 'inline-flex';
  var why = asdBlockReason(store, week);
  btn.classList.toggle('disabled', !!why);
  btn.title = why || '依排班設定排出這週空白格的草稿，預覽後再決定要不要套用';
}

var asdUsePay = false;      // 產生草稿時選用發薪週範本（有設定 demandPay 的店才出現選單）
var asdIncludeGaps = true; // 「本次自動新增待補格」（預覽勾選；不勾＝不新增也不移除任何待補格）

// 最後一天上班日（排草稿用）：離職日／調走日＝第一天不上班，往前一天。在職回空字串
// ⚠️ 2026-12-30 修：原本讀 departDate（那是「調走又回任」的舊離開日），離職的人永遠是空的 → 離職日之後仍會被排進草稿
function asdLastDay(e) {
  var eff = e.status === '離職' ? e.retireDate : e.status === '調走' ? e.transferDate : '';
  return eff ? shiftDateAdd(eff, -1) : '';
}

/**
 * mode：'new'＝填空白格；'redraft'＝依最新劃休重排（2026-09-22）
 *   重排：①劃休衝突先修正（新劃休→指休／特休／補休，原本的班清空；只休半天→碰到的班清空；取消劃休→指休清空）
 *         ②清掉「草稿排、店長沒動過」的格子 ③勾「自動新增待補格」時，清掉草稿開、還沒人認領的待補
 *         ——店長手動改過的格子、他店已認領的待補一律不動
 */
async function asdGenerate(mode) {
  mode = mode === 'redraft' ? 'redraft' : 'new';
  var store = document.getElementById('storeSelector').value;
  var week = document.getElementById('weekSelector').value;
  var why = asdBlockReason(store, week);
  if (why) { showToast('⚠️ ' + why); return; }
  showLoading(mode === 'redraft' ? '🔄 依最新劃休重排…' : '🤖 讀取設定與班表…');
  try {
    syncUIToMemory(); // 畫面上還沒存的修改也算「店長已排」
    var storeRef = window.db.collection('stores').doc(store);
    var mon = asWeekMonday(week);
    // 需要的週：半年前（班別目錄）～本週最後一天所屬月份的月底（月份統計）
    var fromWeek = shiftWeekStr(shiftDateAdd(mon, -7 * 26));
    var sun = shiftDateAdd(mon, 6);
    var monthEnd = sun.slice(0, 8) + String(new Date(+sun.slice(0, 4), +sun.slice(5, 7), 0).getDate()).padStart(2, '0');
    var toWeek = shiftWeekStr(monthEnd);
    var FP = firebase.firestore.FieldPath.documentId();
    var snaps = await Promise.all([
      storeRef.collection('config').doc('autoSchedule').get(),
      storeRef.collection('weeks').where(FP, '>=', fromWeek).where(FP, '<=', toWeek).get(),
      storeRef.collection('leaveRequests').get(),
      storeRef.collection('autoScheduleLog').get().catch(function () { return null; }),
      storeRef.collection('config').doc('autoScheduleLearn').get().catch(function () { return null; })
    ]);
    var cfg = snaps[0].exists ? snaps[0].data() : null;
    if (!asdConfigReady(cfg)) { hideLoading(); asdGoSetup(store); return; }
    var hasPay = !!(cfg.demandPay && asDayNames().some(function (d) { return (cfg.demandPay[d] || []).length; }));
    if (!hasPay) asdUsePay = false;
    if (asdUsePay) cfg = Object.assign({}, cfg, { demand: cfg.demandPay }); // 選發薪週 → 用那份人數需求
    var weeks = {};
    snaps[1].forEach(function (d) { weeks[d.id] = d.data().records || []; });
    // 本週用記憶體裡的（含還沒存的修改），不用資料庫那份
    var curRecs = (appData.records || []).filter(function (r) { return r.week === week; });
    var fixes = [], working = curRecs.map(function (r) { return Object.assign({}, r); });
    if (mode === 'redraft') {
      fixes = asdConflicts(week);
      fixes.forEach(function (f) {
        var r = working.find(function (x) { return x.name === f.name && x.day === f.day && asIsHomeRecord(x); });
        if (r) { r.shift = f.to; r.actualHours = 0; delete r.draft; }
        else if (f.to) working.push({ week: week, day: f.day, name: f.name, shift: f.to, location: '本店', actualHours: 0 });
      });
      var fixedKey = {}; fixes.forEach(function (f) { fixedKey[f.name + '|' + f.day] = 1; });
      working = working.filter(function (r) {
        if (fixedKey[r.name + '|' + r.day]) return true;
        var gap = String(r.name).startsWith('🆘');
        if (gap) return !(asdIncludeGaps && r.draft && !r.supportEmp && !r.approvalStatus); // 他店已認領的待補不動
        return !r.draft; // 草稿排、店長沒動過 → 清掉重排
      });
      working = working.filter(function (r) { return String(r.shift || '').trim() || r.note || r.supportEmp; });
    }
    weeks[week] = working;
    var leaves = [];
    snaps[2].forEach(function (d) { leaves.push(d.data()); });
    var emps = (appData.employees || []).filter(function (e) { return !String(e.name).startsWith('🆘') && !e._transferThisWeek; })
      .map(function (e) {
        var sal = (appData.salaryRecData || {})[e.name] || {};
        return { name: e.name, role: e.role, payAsPartTime: !!e.payAsPartTime,
          wage: parseFloat(sal.wage || e.wage || 0), base: parseFloat(sal.baseSalary != null ? sal.baseSalary : (e.baseSalary || 0)),
          startDate: e.startDate || '', departDate: asdLastDay(e) };
      });
    // 已核准的跨店支援：那天人在別店，本店不排（排班頁載入時已把他店支援本店員工的記錄放進 allStoresRecords）
    var DAYS = asDayNames();
    var away = (appData.allStoresRecords || []).filter(function (r) {
      return r._store !== store && r.week === week && r.approvalStatus === 'approved' && String(r.supportEmp || '').startsWith(store + '-');
    }).map(function (r) {
      return { name: String(r.supportEmp).slice(store.length + 1), di: DAYS.indexOf(r.day), shift: r.shift, store: r._store };
    }).filter(function (a) { return a.di >= 0; });
    // 其他週的支援：本店那格是「排休」佔位，其實在別店上班 → 算已休天數、連續上班、間隔時要換成支援班
    var pastAway = (appData.allStoresRecords || []).filter(function (r) {
      return r._store !== store && r.week !== week && r.approvalStatus === 'approved' && String(r.supportEmp || '').startsWith(store + '-');
    }).map(function (r) { return { week: r.week, name: String(r.supportEmp).slice(store.length + 1), day: r.day, shift: r.shift, actualHours: r.actualHours }; });
    var hist = {};
    Object.keys(weeks).forEach(function (w) { if (w < week) hist[w] = weeks[w]; });
    var catalog = asBuildCatalog(appConfig.shifts || [], hist, 3);

    showLoading('🤖 排班中…（約需幾秒）');
    await new Promise(function (r) { setTimeout(r, 30); }); // 讓「排班中」先畫出來
    var t0 = Date.now();
    // 重排：告訴草稿原本的草稿格排什麼，盡量維持（只動跟劃休變動有關的格子）
    var keep = {};
    if (mode === 'redraft') curRecs.forEach(function (r) {
      if (r.draft && !String(r.name).startsWith('🆘') && asIsHomeRecord(r)) { var di = asDayNames().indexOf(r.day); if (di >= 0) keep[r.name + '|' + di] = String(r.shift || '').trim(); }
    });
    var res = asGenerateDraft({ weekStr: week, cfg: cfg, emps: emps, weeks: weeks, leaves: leaves, away: away, pastAway: pastAway, catalog: catalog,
      holidays: (typeof TW_HOLIDAYS_SCHED !== 'undefined' ? TW_HOLIDAYS_SCHED : typeof builtinHolidayMap === 'function' ? builtinHolidayMap() : {}) /* 排班頁已同步系統設定 */, opt: { keep: keep } });
    var learn = [];
    try {
      var logs = []; if (snaps[3]) snaps[3].forEach(function (d) { logs.push(d.data()); });
      var skip = (snaps[4] && snaps[4].exists && snaps[4].data().skip) || {};
      learn = asLearnFromEdits(logs, weeks, snaps[0].data(), emps, shiftWeekStr(lvLocalYmd()), leaves).filter(function (s) { return !skip[s.key]; });
    } catch (e) { console.warn('學習建議失敗（不影響排班）:', e); }
    asdLast = { learn: learn, emps: emps, week: week, store: store, res: res, ms: Date.now() - t0, cur: weeks[week], mode: mode, before: curRecs, fixes: fixes, hasPay: hasPay, otPick: {}, gapSkip: {} };
    hideLoading();
    asdShowPreview();
  } catch (e) {
    hideLoading();
    console.error('產生草稿失敗:', e);
    showToast('❌ 自動排班失敗：' + e.message);
  }
}

// ───────── 劃休衝突（排班頁上方提醒＋重排用）─────────
/**
 * 目前班表跟最新劃休對不上的格子：
 *   新劃休：整天排休→指休、特休→特休、補休→補休（原本排什麼都改掉）；只休早上／晚上→碰到那段的班清空
 *   取消劃休：班表還是指休、且這天已沒有有效劃休 → 清空
 * @returns [{name, day, from, to, why}]
 */
function asdConflicts(week) {
  var out = [];
  var recs = (appData.records || []).filter(function (r) { return r.week === week && asIsHomeRecord(r); });
  var cell = function (n, d) { var r = recs.find(function (x) { return x.name === n && x.day === d; }); return r ? String(r.shift || '').trim() : ''; };
  var alive = function (r) { return ['cancelled', 'unfulfilled', 'rejected'].indexOf(r.status) < 0; };
  var mon = asWeekMonday(week), days = asDayNames();
  var lrs = appData.leaveRequests || [];
  days.forEach(function (d, di) {
    var date = shiftDateAdd(mon, di);
    var names = {};
    lrs.forEach(function (r) { if (r.date === date) names[r.empName] = 1; });
    Object.keys(names).forEach(function (n) {
      if (String(n).startsWith('🆘')) return;
      var act = lrs.filter(function (r) { return r.date === date && r.empName === n && alive(r); });
      var cur = cell(n, d);
      var full = act.filter(function (r) { return !r.shift || r.shift === 'full'; })[0];
      if (full) {
        var to = full.type === 'annual' ? '特休' : full.type === 'comp' ? '補休' : '指休';
        // 空白格不算衝突（還沒排，產生草稿時本來就會照劃休給）
        if (cur && cur !== to) out.push({ name: n, day: d, date: date, from: cur, to: to, why: '新劃休' });
        return;
      }
      var half = act[0];
      if (half && asIsWorkShift(cur)) {
        var sp = shiftSpan(cur), sH = sp.startH < 7 ? sp.startH + 24 : sp.startH, eH = sH + shiftTotalHours(cur);
        var parts = []; act.forEach(function (r) { leavePartsOf(r.shift).forEach(function (x) { if (parts.indexOf(x) < 0) parts.push(x); }); });
        var key = leavePartsKey(parts);
        if (leavePartsBlockShift(key, sH, eH)) out.push({ name: n, day: d, date: date, from: cur, to: '', why: '劃休' + leavePartsText(key) });
        return;
      }
      if (!act.length && cur === '指休') out.push({ name: n, day: d, date: date, from: cur, to: '', why: '已取消劃休' });
    });
  });
  return out;
}

/** 排班頁上方：列出劃休衝突＋「依最新劃休重排」 */
function asdRenderConflicts() {
  var el = document.getElementById('leaveConflictBanner');
  if (!el) return;
  var store = document.getElementById('storeSelector').value;
  var week = document.getElementById('weekSelector').value;
  if (!asdAllowedUser(store) || asdBlockReason(store, week)) { el.style.display = 'none'; return; }
  var list = asdConflicts(week);
  if (!list.length) { el.style.display = 'none'; return; }
  var md = function (ds) { return (+ds.slice(5, 7)) + '/' + (+ds.slice(8)); };
  var items = list.map(function (f) {
    return getDisplayName(f.name) + ' ' + md(f.date) + ' ' + f.why + '：' + (f.from || '空白') + ' → ' + (f.to || '清空重排');
  });
  el.innerHTML = '<div class="lc-text"><b>📋 劃休有變動（' + list.length + ' 筆）</b>：' + asdEsc(items.slice(0, 4).join('；')) +
    (items.length > 4 ? '…等' : '') + '</div><button class="lc-btn" onclick="asdGenerate(\'redraft\')">🔄 依最新劃休重排</button>';
  el.style.display = 'flex';
}

// ───────── 預覽 ─────────
function asdEnsureModal() {
  if (document.getElementById('asdOverlay')) return;
  var ov = document.createElement('div');
  ov.id = 'asdOverlay';
  ov.className = 'asd-overlay';
  ov.onclick = function (e) { if (e.target === ov) asdClose(); };
  ov.innerHTML = '<div class="asd-sheet"><div class="asd-head"><div class="asd-title" id="asdTitle"></div>' +
    '<button class="asd-x" onclick="asdClose()" aria-label="關閉">✕</button></div>' +
    '<div class="asd-body" id="asdBody"></div>' +
    '<div class="asd-foot"><label class="asd-gapchk"><input type="checkbox" id="asdGapChk" checked onchange="asdToggleGaps(this.checked)"> 本次自動新增待補格</label>' +
    '<button class="asd-btn ghost" onclick="asdClose()">關閉</button>' +
    '<button class="asd-btn primary" id="asdApplyBtn" onclick="asdApply()">✅ 套用到班表</button></div></div>';
  document.body.appendChild(ov);
}
/** 勾選變了 → 重算（重排時要不要保留舊待補會影響人力；新草稿則只影響要不要開待補） */
function asdToggleGaps(v) { asdIncludeGaps = !!v; if (asdLast) asdGenerate(asdLast.mode); }
function asdClose() { var ov = document.getElementById('asdOverlay'); if (ov) ov.classList.remove('show'); }

function asdEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

// ───────── 學店長的修改（2026-12-27）：幾乎每次都改的班 → 問要不要改排班設定 ─────────
function asdLearnHtml(L) {
  if (!L.learn || !L.learn.length) return '';
  return '<div class="asd-alert blue"><b>💡 這些你幾乎每次都改，以後直接這樣排？</b>' + L.learn.map(function (s, i) {
    var who = asdEsc(getDisplayName(s.name)), e = (L.emps || []).find(function (x) { return x.name === s.name; }) || {};
    var what = s.to === 'off' ? who + ' ' + s.day + '不排班' : who + ' ' + (s.day || '') + ' <b>' + asdEsc(s.from) + ' → ' + asdEsc(s.to) + '</b>';
    var ot = s.extraH ? '，每次加班費約 $' + Math.round(s.extraH * Math.ceil((e.base || 0) / 240) * 1.34) : '';
    return '<div class="asd-learn"><span>' + what + '<small>排 ' + s.total + ' 次改了 ' + s.n + ' 次' + ot + '</small></span>' +
      '<button type="button" onclick="asdLearnPick(' + i + ', true)">以後這樣排</button><button type="button" class="no" onclick="asdLearnPick(' + i + ', false)">不用</button></div>';
  }).join('') + '</div>';
}
async function asdLearnPick(i, yes) {
  var L = asdLast, s = L && L.learn[i];
  if (!s || L.learnBusy) return;
  if (L.store !== document.getElementById('storeSelector').value) return;
  L.learnBusy = true;
  try {
    var col = window.db.collection('stores').doc(L.store).collection('config');
    if (yes) {
      var ref = col.doc('autoSchedule');
      // 交易：只改這個人的設定，別人同時在改設定頁也不會被蓋掉
      await window.db.runTransaction(async function (t) {
        var d = await t.get(ref), st = d.exists && (d.data().staff || {})[s.name];
        if (!st) throw new Error('設定裡找不到這個人');
        t.update(ref, new firebase.firestore.FieldPath('staff', s.name), asApplyLearn(st, s),
          'updatedAt', new Date().toISOString(), 'updatedBy', currentUser.displayName || currentUser.empName || '');
      });
      showToast('✅ 已改排班設定，重新排一次');
      asdGenerate(L.mode);
    } else {
      var o = {}; o[s.key] = { at: Date.now(), by: currentUser.empName || '' };
      await col.doc('autoScheduleLearn').set({ skip: o }, { merge: true });
      L.learn.splice(i, 1); asdShowPreview();
    }
  } catch (e) { showToast('❌ 沒有改成功：' + e.message); }
  L.learnBusy = false;
}

function asdShowPreview() {
  asdEnsureModal();
  var L = asdLast, res = L.res, days = asDayNames();
  var mon = asWeekMonday(L.week);
  var md = function (i) { var d = shiftDateAdd(mon, i); return (+d.slice(5, 7)) + '/' + (+d.slice(8)); };
  document.getElementById('asdTitle').textContent = (L.mode === 'redraft' ? '🔄 ' + L.week.slice(-3) + ' 依最新劃休重排（' : '🤖 ' + L.week.slice(-3) + ' 班表草稿（') + md(0) + '～' + md(6) + '）';
  var gc = document.getElementById('asdGapChk'); if (gc) gc.checked = asdIncludeGaps;
  var beforeMap = {};
  (L.before || []).forEach(function (r) { if (asIsHomeRecord(r)) beforeMap[r.name + '|' + r.day] = String(r.shift || '').trim(); });

  var curMap = {};
  L.cur.forEach(function (r) { if (String(r.shift || '').trim()) curMap[r.name + '|' + r.day] = r.shift; });
  var draftMap = {};
  res.cells.forEach(function (c) { draftMap[c.name + '|' + c.day] = c; });
  var newCount = res.cells.filter(function (c) { return !curMap[c.name + '|' + c.day]; }).length;

  var h = L.mode === 'redraft'
    ? '<div class="asd-note">依最新劃休重排：<b>店長手動改過的格子、他店已認領的待補都不動</b>，只重排草稿排的格子。<b class="chg-legend">紫框</b>＝跟現在班表不一樣的格子。</div>'
    : '<div class="asd-note">只會填<b>空白格</b>（共 ' + newCount + ' 格），店長已排的格子不動。橘色＝草稿要填的；灰色＝已排好的（含「手動排」的人，他們的班有算進人力）。套用後照樣可以改。</div>';
  h += asdLearnHtml(L);
  if (L.fixes && L.fixes.length) {
    h += '<div class="asd-alert blue"><b>📋 依劃休修正 ' + L.fixes.length + ' 格：</b><br>' + L.fixes.map(function (f) {
      return asdEsc(getDisplayName(f.name)) + ' ' + md(asDayNames().indexOf(f.day)) + ' ' + f.why + '：' + asdEsc(f.from || '空白') + ' → ' + (f.to || '重排');
    }).join('<br>') + '</div>';
  }
  if (L.hasPay) h += '<div class="asd-tpl">人力範本：<select onchange="asdUsePay=this.value===\'pay\';asdGenerate(asdLast.mode)">' +
    '<option value="normal"' + (asdUsePay ? '' : ' selected') + '>一般週</option><option value="pay"' + (asdUsePay ? ' selected' : '') + '>發薪週</option></select></div>';
  if (!asdIncludeGaps) h += '<div class="asd-alert amber">這次不新增待補格：缺口只列出來，現有待補格照原樣保留。</div>';

  // 提醒區
  var alerts = [];
  if (res.gaps.length) {
    var gOn = asdActiveGaps(L).length;
    alerts.push('<div class="asd-alert red"><b>🆘 補不到最少人數' + (asdIncludeGaps ? '，會開待補 ' + gOn + ' 格' + (gOn < res.gaps.length ? '（共 ' + res.gaps.length + ' 格，取消勾選的不開）' : '') : '（這次不開待補）' + res.gaps.length + ' 格') + '：</b><br>' +
      res.gaps.map(function (g, gi) {
        var byOt = asdGapCoveredByOt(L, gi);
        if (!asdIncludeGaps) return g.day + ' ' + g.shift;
        if (byOt) return '<span class="asd-pick off">' + g.day + ' ' + g.shift + '（加班補）</span>';
        return '<label class="asd-pick"><input type="checkbox"' + (L.gapSkip[gi] ? '' : ' checked') + ' onchange="asdPickGap(' + gi + ', this.checked)"> ' + g.day + ' ' + g.shift + '</label>';
      }).join(' ') + '</div>');
  }
  if (res.soft.length) alerts.push('<div class="asd-alert amber"><b>⚠️ 未達目標人數（在最少人數以上，不開待補）：</b><br>' +
    res.soft.map(function (g) { return g.day + ' ' + g.label; }).join('、') + '</div>');
  res.notes.forEach(function (n) { alerts.push('<div class="asd-alert amber">' + (n.type === 'over' ? '⏱️ ' : '💰 ') + asdEsc(n.msg) + '</div>'); });
  res.suggestions.forEach(function (s, si) {
    var can = !!(s.newShift && s.fromShift);
    alerts.push('<div class="asd-alert blue">' + (can ? '<label class="asd-pick ot"><input type="checkbox"' + (L.otPick[si] ? ' checked' : '') + ' onchange="asdPickOt(' + si + ', this.checked)"> ' : '💡 ') +
      s.day + ' ' + asdEsc(getDisplayName(s.name)) + ' 延長 ' + s.label + ' 可補缺口' +
      (can ? '（' + asdEsc(s.tday) + ' ' + asdEsc(s.fromShift) + ' → ' + asdEsc(s.newShift) + '，加班 ' + s.hours + 'h 約 $' + s.otCost + '）' : '') +
      (s.save > 0 ? '，比找工讀約省 $' + s.save : '') + (can ? '</label>' : '') + '</div>');
  });
  if (res.suggestions.length) alerts.push('<div class="asd-meta">正職加班由店長決定：打勾才會排進去（標成加班）。</div>');
  h += alerts.join('');

  // 表格
  h += '<div class="asd-table-wrap"><table class="asd-table"><thead><tr><th>人員</th>' +
    days.map(function (d, i) { return '<th>' + d.slice(1) + '<small>' + md(i) + '</small></th>'; }).join('') +
    '<th>本週</th></tr></thead><tbody>';
  res.people.forEach(function (n) {
    var pe = res.perEmp[n];
    h += '<tr><td class="asd-name">' + asdEsc(getDisplayName(n)) + '<small>' + (pe.pt ? '工讀' : '正職') + '</small></td>';
    days.forEach(function (d) {
      var cur = curMap[n + '|' + d], c = draftMap[n + '|' + d];
      var aw = (pe.away || [])[days.indexOf(d)];
      if (aw && !cur) { h += '<td class="asd-cell locked" title="已核准的跨店支援">支援' + asdEsc(aw.store) + '<small>' + asdEsc(aw.shift) + '</small></td>'; return; }
      var was = beforeMap[n + '|' + d] || '';
      var now = cur || (c ? c.shift : '');
      var chg = L.mode === 'redraft' && was !== now ? ' chg' : '';
      var wasTxt = chg ? '<small>原 ' + asdEsc(was || '空白') + '</small>' : '';
      if (cur) { var otC = asdOtShiftFor(L, n, d); h += '<td class="asd-cell locked' + chg + (otC ? ' ot' : '') + '">' + asdEsc(otC || cur) + (otC ? '<small>加班</small>' : '') + wasTxt + '</td>'; return; }
      if (!c) { h += '<td class="asd-cell' + chg + '">' + wasTxt + '</td>'; return; }
      var cls = c.shift === '指休' ? 'zhi' : (c.shift === '排休' ? 'off' : (asIsWorkShift(c.shift) ? 'work' : 'off'));
      var otS = asdOtShiftFor(L, n, d);
      h += '<td class="asd-cell new ' + cls + chg + (otS ? ' ot' : '') + '" title="' + asdEsc(c.why || '') + '">' + asdEsc(otS || (c.shift === '指休' ? '休(劃)' : c.shift)) + (otS ? '<small>加班</small>' : '') + wasTxt + '</td>';
    });
    h += '<td class="asd-sum">' + pe.hours + 'h<small>休' + pe.offs + (pe.pt ? '' : '／應' + pe.offTarget) + '</small></td></tr>';
  });
  // 手動排的人（設定頁關掉自動排，例：楷岳）：草稿不排他們，但他們已排的班「有算進人力」。
  // 原本預覽只列草稿要排的人 → 店長先排好自己的班再產生草稿，看不到自己那列，以為沒被算進去（2026-09-28）。
  var autoSet = {}; res.people.forEach(function (n) { autoSet[n] = 1; });
  (appData.employees || []).forEach(function (e) {
    var n = e.name;
    if (autoSet[n] || String(n).startsWith('🆘')) return;
    if (!days.some(function (d) { return curMap[n + '|' + d]; })) return; // 這週沒排任何格就不列
    var hrs = 0;
    h += '<tr class="asd-manual"><td class="asd-name">' + asdEsc(getDisplayName(n)) + '<small>手動排</small></td>';
    days.forEach(function (d) {
      var sh = curMap[n + '|' + d] || '';
      if (sh && asIsWorkShift(sh)) hrs += shiftTotalHours(sh);
      h += '<td class="asd-cell' + (sh ? ' locked' : '') + '">' + asdEsc(sh) + '</td>';
    });
    h += '<td class="asd-sum">' + Math.round(hrs * 10) / 10 + 'h</td></tr>';
  });
  // 待補列：現有的（灰＝原本的班、紅＝這次補進去的）＋新開的（紅）
  asdGapRows(asdIncludeGaps ? asdActiveGaps(L) : [], asdExistingGapRows(L.week)).forEach(function (r) {
    var added = Object.keys(r.days).length;
    if (!r.isNew && !added && !Object.keys(r.locked).length) return; // 空的舊待補列而且這次也沒用到 → 不顯示
    var hrs = 0;
    var tds = days.map(function (d) {
      if (r.locked[d]) { if (asIsWorkShift(r.locked[d])) hrs += shiftTotalHours(r.locked[d]); return '<td class="asd-cell locked">' + asdEsc(r.locked[d]) + '</td>'; }
      if (r.days[d]) { hrs += shiftTotalHours(r.days[d]); return '<td class="asd-cell new gap">' + asdEsc(r.days[d]) + '</td>'; }
      return '<td class="asd-cell"></td>';
    }).join('');
    var tag = r.isNew ? '新開' : (added ? '已開＋補 ' + added + ' 格' : '已開');
    h += '<tr class="asd-gap-row"><td class="asd-name gap">' + asdEsc(r.name) + '<small>' + tag + '</small></td>' + tds +
      '<td class="asd-sum">' + (hrs ? hrs + 'h' : '') + '</td></tr>';
  });
  h += '</tbody></table></div>';
  h += '<div class="asd-meta">排班規則：人力優先 → 正職 40 小時、不自動加班、當月應休平均到各週 → 工讀先顧成本再求時數接近。耗時 ' + (L.ms / 1000).toFixed(1) + ' 秒。</div>';

  document.getElementById('asdBody').innerHTML = h;
  document.getElementById('asdApplyBtn').disabled = L.mode !== 'redraft' && newCount === 0 && (!asdIncludeGaps || asdActiveGaps(L).length === 0) && !asdPickedOts(L).length;
  document.getElementById('asdOverlay').classList.add('show');
}

/**
 * 待補分列（預覽與套用共用，看到的列＝套用後的列）：列數越少越好。
 *  1. 先塞進現有待補列的空白天（W40 的🆘待補1只有週二有班，其他六天都能用）
 *  2. 塞不下才新開，同一天缺幾段就至少要幾列
 * @param gaps      草稿的待補 [{day, shift}]
 * @param existing  現有待補列 [{name, days:{週X: 已占用}}]
 * @returns [{name, isNew, days:{週X: 新填的班}, locked:{週X: 原本的班}}]
 */
function asdGapRows(gaps, existing) {
  var rows = (existing || []).map(function (r) { return { name: r.name, isNew: false, days: {}, locked: r.days || {} }; });
  var used = function (r, d) { return r.days[d] || r.locked[d]; };
  (gaps || []).forEach(function (g) {
    var row = rows.find(function (r) { return !used(r, g.day); });
    if (!row) {
      var k = 1;
      while (rows.some(function (r) { return r.name === '🆘待補' + k; })) k++;
      row = { name: '🆘待補' + k, isNew: true, days: {}, locked: {} };
      rows.push(row);
    }
    row.days[g.day] = g.shift;
  });
  return rows;
}

/** 本週現有的待補列與已占用的天（記錄有班別、備註或支援都算占用） */
function asdExistingGapRows(week) {
  var names = virtualRowNames.slice();
  // 重排時用「重排後保留下來」的待補（草稿開、沒人認領的已清掉）
  var src = (asdLast && asdLast.week === week && asdLast.mode === 'redraft') ? asdLast.cur : (appData.records || []);
  var recs = src.filter(function (r) { return r.week === week && String(r.name).startsWith('🆘'); });
  recs.forEach(function (r) { if (names.indexOf(r.name) < 0) names.push(r.name); });
  return names.map(function (n) {
    var days = {};
    recs.forEach(function (r) {
      if (r.name === n && (String(r.shift || '').trim() || r.note || r.supportEmp)) days[r.day] = String(r.shift || '').trim() || '（已用）';
    });
    return { name: n, days: days };
  });
}

// ───────── 採用率追蹤（2026-09-28）─────────
// 套用時記下「草稿填了哪些格、填什麼」→ stores/{店}/autoScheduleLog/{週}；設定頁 ④ 拿去跟最終班表比（asDraftAdoption）。
// 不能只靠格子上的 draft 標記：店長一改標記就消失，事後分不出「草稿排的被改掉」還是「本來就是店長排的」。
// 指休／補休／特休是劃休帶進來的，不是草稿決定的，算進去會灌水 → 不記；待補列也不記。
async function asdLogApply(store, week, L) {
  try {
    var LEAVE = ['指休', '補休', '特休'];
    var drafted = {};
    appData.records.forEach(function (r) {
      var sh = String(r.shift || '').trim();
      if (r.week !== week || !r.draft || !sh || LEAVE.indexOf(sh) >= 0 || String(r.name).startsWith('🆘') || !asIsHomeRecord(r)) return;
      drafted[r.name + '|' + r.day] = sh;
    });
    var ref = window.db.collection('stores').doc(store).collection('autoScheduleLog').doc(week);
    var snap = await ref.get();
    var old = snap.exists ? snap.data() : {};
    var cells = Object.assign({}, old.cells || {});
    // 重排時被草稿自己清掉、沒再填回的格子 → 不算「店長改掉」
    if (L.mode === 'redraft') (L.before || []).forEach(function (r) { var k = r.name + '|' + r.day; if (r.draft && !drafted[k]) delete cells[k]; });
    Object.assign(cells, drafted);
    var runs = (old.runs || []).concat([{ at: Date.now(), by: currentUser.empName || '', mode: L.mode, cells: Object.keys(drafted).length }]);
    await ref.set({ week: week, store: store, cells: cells, runs: runs, updatedAt: Date.now() });
  } catch (e) { console.warn('草稿採用紀錄寫入失敗:', e); }
}

// ───────── 套用 ─────────
async function asdApply() {
  var L = asdLast;
  if (!L) return;
  var store = document.getElementById('storeSelector').value;
  var week = document.getElementById('weekSelector').value;
  if (store !== L.store || week !== L.week) { showToast('⚠️ 已切換門市或週次，請重新按自動排班'); asdClose(); return; }
  var why = asdBlockReason(store, week); // 預覽期間可能被發布了
  if (why) { showToast('⚠️ ' + why); asdClose(); return; }
  var gapN = asdIncludeGaps ? asdActiveGaps(L).length : 0;
  var ots = asdPickedOts(L);
  var ask = L.mode === 'redraft'
    ? '依最新劃休重排 ' + week.slice(-3) + '？\n會修正劃休對不上的 ' + (L.fixes || []).length + ' 格、重排草稿排的格子' + (gapN ? '，並開待補 ' + gapN + ' 格' : '') + '。\n店長手動改過的格子、他店已認領的待補不會動。'
    : '把草稿填進 ' + week.slice(-3) + ' 的空白格' + (gapN ? '，並新增 🆘 待補 ' + gapN + ' 格' : '') + '？\n店長已排的格子不會被改。';
  if (ots.length) ask += '\n\n另外排加班 ' + ots.length + ' 格：\n' + ots.map(function (s) { return s.tday + ' ' + getDisplayName(s.name) + ' ' + s.fromShift + ' → ' + s.newShift; }).join('\n');
  if (!(await uiConfirm(ask))) return;

  syncUIToMemory();
  var filled = 0, compCells = [], holidayCells = [], leaveMoves = [];
  var findRec = function (n, d) { return appData.records.find(function (r) { return r.name === n && r.day === d && r.week === week && asIsHomeRecord(r); }); };
  var mkRec = function (n, d, shift) {
    return { week: week, day: d, name: n, shift: shift, location: '本店', note: '', actualHours: asIsWorkShift(shift) ? shiftTotalHours(shift) : 0,
      isOT: false, isHourly: false, supportEmp: '', approvalStatus: '', supportUpdatedAt: '', requestOff: false, lawOverrides: [], draft: true };
  };
  if (L.mode === 'redraft') {
    // ① 劃休修正（照預覽時算好的；之後店長若又改了同一格，以店長為準就跳過）
    (L.fixes || []).forEach(function (f) {
      var ex = findRec(f.name, f.day), cur = ex ? String(ex.shift || '').trim() : '';
      if (cur !== (f.from || '')) return;
      if (f.to) {
        if (ex) { ex.shift = f.to; ex.actualHours = 0; ex.isOT = false; delete ex.draft; }
        else appData.records.push(Object.assign(mkRec(f.name, f.day, f.to), { draft: false }));
      } else if (ex) {
        appData.records.splice(appData.records.indexOf(ex), 1);
      }
      leaveMoves.push({ name: f.name, day: f.day, from: cur, to: f.to || '' });
    });
    // ② 清掉草稿格（店長沒動過）＋勾選時清掉草稿開、沒人認領的待補
    var fixedKey = {}; (L.fixes || []).forEach(function (f) { fixedKey[f.name + '|' + f.day] = 1; });
    appData.records = appData.records.filter(function (r) {
      if (r.week !== week || !r.draft || fixedKey[r.name + '|' + r.day]) return true;
      if (String(r.name).startsWith('🆘')) {
        if (!asdIncludeGaps || r.supportEmp || r.approvalStatus) return true;
        return false;
      }
      if (r.shift === '特休' || r.shift === '補休') leaveMoves.push({ name: r.name, day: r.day, from: r.shift, to: '' });
      return false;
    });
    // 待補列名單同步：整列都被清空的草稿待補列拿掉
    virtualRowNames = virtualRowNames.filter(function (n) { return appData.records.some(function (r) { return r.week === week && r.name === n; }) || !(L.before || []).some(function (r) { return r.name === n && r.draft; }); });
  }
  L.res.cells.forEach(function (c) {
    var ex = findRec(c.name, c.day);
    if (ex && String(ex.shift || '').trim()) return; // 預覽之後店長又排了 → 以店長為準
    if (ex) Object.assign(ex, mkRec(c.name, c.day, c.shift)); else appData.records.push(mkRec(c.name, c.day, c.shift));
    filled++;
    if (c.shift === '補休') compCells.push(c);
    if (asIsWorkShift(c.shift)) holidayCells.push(c);
  });
  // 打勾的加班建議：那一格的班還是預覽時的班才改（之後店長又改過就以店長為準）
  var otDone = 0;
  ots.forEach(function (s) {
    var ex = findRec(s.name, s.tday);
    if (!ex || String(ex.shift || '').trim() !== s.fromShift) return;
    ex.shift = s.newShift; ex.actualHours = shiftTotalHours(s.newShift); ex.isOT = true;
    otDone++;
  });
  var gapRows = asdIncludeGaps ? asdGapRows(asdActiveGaps(L), asdExistingGapRows(week)) : [];
  var newRows = 0, gapCells = 0;
  gapRows.forEach(function (r) {
    var ds = Object.keys(r.days);
    if (!ds.length) return;
    if (r.isNew) { virtualRowNames.push(r.name); newRows++; }
    ds.forEach(function (d) {
      var ex = findRec(r.name, d);
      if (ex) Object.assign(ex, mkRec(r.name, d, r.days[d])); else appData.records.push(mkRec(r.name, d, r.days[d]));
      gapCells++;
    });
  });

  asdClose();
  renderSchedule();
  triggerAutoSave();
  skAutoFill(); // 會作帳、訂貨的人 → 寫進當天備註
  asdLogApply(store, week, L); // 採用率追蹤（不等它、失敗也不影響套用）

  // 特休／補休帳本：劃休修正與清掉的草稿格照實扣還；補休要扣帳本；國定假日上班要問補休——跟手動排班走同一套
  for (var k = 0; k < leaveMoves.length; k++) await deductLeave(leaveMoves[k].name, leaveMoves[k].day, week, leaveMoves[k].from, leaveMoves[k].to);
  for (var i = 0; i < compCells.length; i++) await deductLeave(compCells[i].name, compCells[i].day, week, '', '補休');
  var mon = asWeekMonday(week);
  for (var j = 0; j < holidayCells.length; j++) {
    var c = holidayCells[j];
    var emp = (appData.employees || []).find(function (e) { return e.name === c.name; });
    await checkHolidayCompOnSave(c.name, shiftDateAdd(mon, c.di), '', c.shift, emp);
  }
  showToast((L.mode === 'redraft' ? '✅ 已依最新劃休重排：修正 ' + leaveMoves.length + ' 格、' : '✅ ') + '已填入 ' + filled + ' 格' + (gapCells ? '、待補 ' + gapCells + ' 格' + (newRows ? '（新開 ' + newRows + ' 列）' : '（都放進現有待補列）') : '') + (otDone ? '、加班 ' + otDone + ' 格' : '') + '，可再手動調整');
}

// ───────── 預覽勾選（使用者 2026-11-28）：加班建議打勾套用、待補格逐格取消 ─────────
function asdPickedOts(L) { return (L.res.suggestions || []).filter(function (s, i) { return L.otPick[i] && s.newShift && s.fromShift; }); }
/** 這格待補有沒有被打勾的加班補掉 */
function asdGapCoveredByOt(L, gi) { return asdPickedOts(L).some(function (s) { return s.gapIdx === gi; }); }
/** 要開的待補：沒被取消、也沒被加班補掉的 */
function asdActiveGaps(L) { return L.res.gaps.filter(function (g, gi) { return !L.gapSkip[gi] && !asdGapCoveredByOt(L, gi); }); }
/** 某人某天打勾加班後的新班別（沒有就回空字串）；同一格多個建議取最後勾的 */
function asdOtShiftFor(L, name, day) { var x = ''; asdPickedOts(L).forEach(function (s) { if (s.name === name && s.tday === day) x = s.newShift; }); return x; }
function asdPickGap(gi, on) { if (!asdLast) return; if (on) delete asdLast.gapSkip[gi]; else asdLast.gapSkip[gi] = 1; asdShowPreview(); }
function asdPickOt(si, on) {
  if (!asdLast) return;
  var s = asdLast.res.suggestions[si];
  if (on) {
    // 同一個人同一格只能勾一個（不然兩個延長會互相蓋掉）
    asdLast.res.suggestions.forEach(function (o, oi) { if (oi !== si && o.name === s.name && o.tday === s.tday) delete asdLast.otPick[oi]; });
    asdLast.otPick[si] = 1;
  } else delete asdLast.otPick[si];
  asdShowPreview();
}
