// 自己的訊息／確認／輸入視窗，取代瀏覽器的 alert、confirm、prompt（2027-01-01 使用者）
//   await uiAlert('訊息')                → 按「知道了」後繼續
//   await uiConfirm('問題', 選項)         → true／false
//   await uiPrompt('要填什麼', 預設值)     → 文字；按取消是 null
// 訊息第一段（第一個空行或第一個換行以前）當標題，其餘是內文，換行照樣顯示；一律當文字，不吃 HTML。
// 選項：ok／cancel＝按鈕文字；danger＝紅色；must＝兩顆都是動作（點外面、Esc 不能關）；back＝多一顆「先不要」，回傳 null
// 同時叫好幾個會排隊，一個一個出現。⚠️ 這些會等使用者按完，呼叫的地方一定要 await。
var uiDlgQueue = Promise.resolve();
var UI_DLG_VERBS = ['永久刪除', '刪除', '移除', '清空', '撤銷', '撤回', '退回', '收回', '登出', '送出', '發布', '發佈', '發放', '遞延', '結算', '結清', '解除', '關閉', '啟用', '鎖定', '核可', '作廢'];
var UI_DLG_RED = /刪除|移除|清空|撤銷|解除|作廢/;
/** 從標題猜按鈕文字：「確定刪除…？」→ 刪除；取消某件事 → 確定取消／先不要；猜不出來就「確定」 */
function uiDlgLabels(title, o) {
  var t = String(title).replace(/^[^\u4e00-\u9fffA-Za-z0-9「]+/, '').replace(/^(確定|確認|即將)(要|將)?(立即)?/, ''), ok = '確定', cancel = '取消';
  if (/^取消/.test(t)) { ok = '確定取消'; cancel = '先不要'; }
  else UI_DLG_VERBS.some(function (v) { if (t.indexOf(v) === 0) { ok = v; return true; } return false; });
  return { ok: o.ok || ok, cancel: o.cancel || cancel, danger: o.danger != null ? o.danger : UI_DLG_RED.test(o.ok || ok) };
}
function uiDlgSplit(msg) {
  var s = String(msg == null ? '' : msg).trim(), i = s.indexOf('\n');
  var t = (i < 0 ? s : s.slice(0, i)).trim(), b = i < 0 ? '' : s.slice(i).replace(/^\s*\n/, '').replace(/\n{3,}/g, '\n\n').trim();
  var q = t.indexOf('？') + 1;   // 「確定退回薪資？退回後店長可重新修改。」→ 問句當標題，後面當內文
  if (q > 0 && q < t.length) { b = t.slice(q).trim() + (b ? '\n' + b : ''); t = t.slice(0, q); }
  return { title: t, body: b };
}
function uiDlgCss() {
  if (document.getElementById('uiDlgCss')) return;
  var c = document.createElement('style'); c.id = 'uiDlgCss';
  c.textContent = '.uid-mask{position:fixed;inset:0;z-index:100000;background:rgba(15,27,48,.5);display:flex;align-items:center;justify-content:center;padding:20px}' +
    '.uid-box{background:#fff;color:#1e293b;border-radius:20px;width:100%;max-width:360px;max-height:86vh;display:flex;flex-direction:column;padding:22px 20px 18px;box-shadow:0 20px 50px rgba(0,0,0,.28);font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;text-align:left;animation:uidIn .16s ease-out}' +
    '@keyframes uidIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}@media (prefers-reduced-motion:reduce){.uid-box{animation:none}}' +
    '.uid-t{font-size:17px;font-weight:900;line-height:1.5;overflow-wrap:anywhere}' +
    '.uid-b{margin-top:10px;font-size:14px;line-height:1.75;color:#475569;white-space:pre-line;overflow-wrap:anywhere;overflow-y:auto;min-height:0}' +
    '.uid-in{margin-top:14px;width:100%;padding:12px;border:1.5px solid #cbd5e1;border-radius:12px;font:inherit;font-size:16px;color:inherit;background:#f8fafc}.uid-in:focus{outline:none;border-color:#1a73e8;background:#fff}' +
    '.uid-a{display:flex;gap:10px;margin-top:20px;flex-shrink:0}.uid-a button{flex:1;min-height:48px;border:none;border-radius:13px;padding:8px 10px;font:inherit;font-size:15px;font-weight:800;line-height:1.3;cursor:pointer;touch-action:manipulation}' +
    '.uid-a .no{background:#eef2f7;color:#334155}.uid-a .yes{background:#1a73e8;color:#fff}.uid-a .yes.red{background:#d93025}.uid-a button:focus-visible{outline:3px solid #8ec5ff;outline-offset:2px}' +
    '.uid-back{margin-top:8px;min-height:44px;border:none;background:none;color:#64748b;font:inherit;font-size:14px;font-weight:700;cursor:pointer;flex-shrink:0}';
  document.head.appendChild(c);
}
function uiDlgOpen(kind, msg, def, o) {
  return new Promise(function (resolve) {
    uiDlgCss();
    var p = uiDlgSplit(msg), L = uiDlgLabels(p.title, o), last = document.activeElement, done = false;
    var el = function (tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    var mask = el('div', 'uid-mask'), box = el('div', 'uid-box'), t = el('div', 'uid-t', p.title), acts = el('div', 'uid-a'), input = null;
    box.setAttribute('role', kind === 'alert' ? 'alertdialog' : 'dialog'); box.setAttribute('aria-modal', 'true'); t.id = 'uidTitle'; box.setAttribute('aria-labelledby', 'uidTitle');
    box.appendChild(t); if (p.body) box.appendChild(el('div', 'uid-b', p.body));
    if (kind === 'prompt') {
      input = el('input', 'uid-in'); input.value = def == null ? '' : def; input.setAttribute('aria-labelledby', 'uidTitle');
      if (/^\d{4}-\d{2}-\d{2}$/.test(input.value)) input.type = 'date'; else if (/^\d+$/.test(input.value)) input.inputMode = 'numeric';
      box.appendChild(input);
    }
    var close = function (v) {
      if (done) return; done = true;
      document.removeEventListener('keydown', onKey, true); mask.remove();
      try { if (last && last.focus && document.contains(last)) last.focus({ preventScroll: true }); } catch (e) {}
      resolve(v);
    };
    var yes = el('button', 'yes' + (L.danger && kind !== 'alert' ? ' red' : ''), kind === 'alert' ? (o.ok || '知道了') : L.ok), no = null;
    yes.type = 'button'; yes.onclick = function () { close(kind === 'prompt' ? input.value : kind === 'alert' ? undefined : true); };
    var dismiss = function () { if (kind === 'alert') close(undefined); else if (o.back) close(null); else if (!o.must) close(kind === 'prompt' ? null : false); };
    if (kind !== 'alert') { no = el('button', 'no', L.cancel); no.type = 'button'; no.onclick = function () { close(kind === 'prompt' ? null : false); }; acts.appendChild(no); }
    acts.appendChild(yes); box.appendChild(acts);
    if (o.back) { var b = el('button', 'uid-back', o.back); b.type = 'button'; b.onclick = function () { close(null); }; box.appendChild(b); }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(); }
      else if (e.key === 'Enter' && input && document.activeElement === input && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); yes.click(); }   // 注音選字的 Enter 不算送出
      else if (e.key === 'Tab') {
        var f = box.querySelectorAll('button,input'), i = [].indexOf.call(f, document.activeElement);
        e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
      }
    }
    document.addEventListener('keydown', onKey, true);
    mask.addEventListener('click', function (e) { e.stopPropagation(); if (e.target === mask && kind !== 'prompt') dismiss(); });   // 輸入中點到外面不關，免得白打
    mask.appendChild(box); document.body.appendChild(mask);
    (input || (L.danger && no) || yes).focus({ preventScroll: true }); if (input && input.type !== 'date') input.select();
  });
}
function uiDlgAsk(kind, msg, def, o) {
  var r = uiDlgQueue.then(function () { return uiDlgOpen(kind, msg, def, o || {}); });
  uiDlgQueue = r.then(function () {}, function () {});
  return r;
}
function uiAlert(msg, o) { return uiDlgAsk('alert', msg, null, o); }
function uiConfirm(msg, o) { return uiDlgAsk('confirm', msg, null, o); }
function uiPrompt(msg, def, o) { return uiDlgAsk('prompt', msg, def, o); }
