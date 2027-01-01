// 排班頁之七：手機「整週」檢視（2027-01-01）——一個畫面看完 7 天；「放大」＝原本的大格子。
// 預設「放大」，記住上次用的（這支手機）。電腦寬度不受影響。
// 只換「格子裡怎麼畫」與欄寬，格子按鈕本身（dataset、點下去、存檔）跟放大完全同一顆。
const WK_KEY = 'scheduleWeekFit';
const wkMq = window.matchMedia('(max-width:700px)');
function wkOn() { return wkMq.matches && localStorage.getItem(WK_KEY) === '1'; }
function wkEsc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/** 班別字 → 最多兩行（半點班、兩頭班太長才分行） */
function wkShiftHtml(s, late) {
  const end = z => late ? `<span class="ot-text">${wkEsc(z)}</span>` : wkEsc(z);
  if(s.includes(',')) return `<span class="wk-sm">${s.split(',').map(wkEsc).join('<br>')}</span>`;
  const p = s.split('-');
  if(p.length !== 2) return s.length > 3 ? `<span class="wk-sm">${wkEsc(s)}</span>` : wkEsc(s);
  return s.length > 5 ? `${wkEsc(p[0])}-<br>${end(p[1])}` : `${wkEsc(p[0])}-${end(p[1])}`;
}
/** 班別本身的時數（15-23 → 8）；算不出來回 null */
function wkSpan(s) {
  const m = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(s);
  return m ? ((+m[2] - +m[1] + 24) % 24 || 24) : null;
}
/** 格子下方那一行小字：只放最要緊的一個，其餘用圓點表示「點開還有」 */
function wkTags(d, cls, extra) {
  const s = d.shift || '', off = ['排休', '指休', '特休', '補休'].includes(s), out = [];
  const add = (t, c, click) => out.push({ t, c, click });
  if(extra.pending) add('🔔申請', '#c2410c', extra.pending);
  if(cls.contains('conflict')) add('衝突', '#d93025');
  if(cls.contains('wish-worked')) add('想休', '#b45309');
  if(d.support) add(getDisplayName(d.support.split('-')[1] || d.support), d.approval === 'pending' ? '#c2410c' : '#1a73e8');
  if(extra.support) add(extra.support.t, '#0369a1', extra.support.click);
  if(d.loc && d.loc !== '本店' && !d.emp.startsWith('🆘')) add(d.loc.replace('支援', '支'), '#0369a1');
  if(cls.contains('wish-open')) add('想休', '#1a73e8');
  if(d.lawoverrides) add('放行', '#c2410c');
  if(d.hourly === 'true') add(`時${d.hours || 0}h`, '#7c3aed');
  const h = parseFloat(d.hours) || 0, span = wkSpan(s);
  if(s && !off && h && span !== null && Math.abs(h - span) >= 0.5 && d.hourly !== 'true') add(`${Math.round(h * 10) / 10}h`, '#475569');
  return out;
}
function wkDrawCell(btn, extraHtml) {
  const d = btn.dataset, s = d.shift || '';
  const box = document.createElement('div'); box.innerHTML = extraHtml || '';
  const pend = box.querySelector('.support-pending'), sup = [...box.children].find(e => e !== pend && !e.classList.contains('support-pending'));
  const extra = { pending: pend && pend.getAttribute('onclick'),
    support: sup && { t: (sup.textContent.match(/支援(\S+)/) || ['', ''])[1].replace(/^/, '支'), click: sup.getAttribute('onclick') } };
  const swap = d.holswap && btn.innerHTML.includes('國調');
  let main = swap ? '國調' : s === '指休' || s === '排休' ? '休' : s ? wkShiftHtml(s, (parseFloat(d.hours) || 0) > 8) : '+';
  if(d.ot === 'true') main = `<span class="ot-text">${main}</span>`;
  const tags = wkTags(d, btn.classList, extra);
  if(swap) tags.unshift({ t: hsMd(d.holswap), c: '#b91c1c' });
  const t = tags[0];
  btn.innerHTML = `<span class="wk-main${s ? '' : ' wk-empty'}">${main}</span>`
    + (t ? `<span class="wk-tag" style="color:${t.c}"${t.click ? ` onclick="${wkEsc(t.click)}"` : ''}>${wkEsc(t.t)}</span>` : '')
    + (d.note || tags.length > 1 ? '<i class="wk-dot" aria-label="還有備註"></i>' : '');
}

/** 切換：不重畫整張表（備註列可能正在打字還沒存），只重畫每顆格子的內容 */
function wkApply() {
  const wrap = document.querySelector('.table-wrap'); if(!wrap) return;
  const on = wkOn(), was = wrap.classList.contains('wk');
  const tg = document.getElementById('wkToggle');
  if(tg) {
    tg.style.display = wkMq.matches && scheduleViewMode === 'classic' ? '' : 'none';
    tg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.wk === '1') === on)));
  }
  wrap.classList.toggle('wk', on);
  const sp = document.getElementById('wkTotal'); if(sp) sp.colSpan = on ? 8 : 9;
  if(on === was) return;
  document.querySelectorAll('#tableBody .cell-btn:not(.locked-off)').forEach(b => updateCellUI(b, b.dataset.badges || ''));
  document.querySelectorAll('#tableBody .note-input').forEach(autoResizeNote);
  wrap.scrollLeft = 0;
}
function wkSet(v) { localStorage.setItem(WK_KEY, v ? '1' : '0'); wkApply(); }

/** 點員工名字 → 本週統計（整週檢視把右邊的統計欄收起來了） */
function wkOpenSum(tr) {
  const idx = [...tr.parentNode.children].indexOf(tr), src = document.getElementById(`sum-${idx}`), name = tr.querySelector('.emp-cell');
  if(!src || !name || name.textContent.startsWith('🆘')) return;
  const can = tr.querySelector('.sk-can');
  document.getElementById('wkSumTitle').textContent = `${name.textContent}　本週統計`;
  const fill = () => {
    document.getElementById('wkSumBody').innerHTML = src.innerHTML.replace(/ id="[^"]*"/g, '') + (can ? `<div class="wk-can">${can.innerHTML}</div>` : '');
  };
  fill();
  document.getElementById('wkSumModal').classList.add('active');
  const b = tr.querySelector('.cell-btn');   // 特補休天數是背景讀的，讀到再補上
  if(b) fetchLeaveSum(b.dataset.emp).then(() => setTimeout(fill, 50)).catch(() => {});
}
document.getElementById('tableBody').addEventListener('click', e => {
  if(!wkOn() || e.target.closest('[onclick]')) return;
  const td = e.target.closest('td');
  if(td && td.cellIndex === 0) wkOpenSum(td.parentNode);
});
if(wkMq.addEventListener) wkMq.addEventListener('change', wkApply); else wkMq.addListener(wkApply);
wkApply();
