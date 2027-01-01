// 新功能「NEW」小標：放在按鈕裡，寫 data-new="上線日" data-new-id="代號"
//   例：<button>整週<span data-new="2027-01-01" data-new-id="week"></span></button>
// 點過那顆按鈕（或程式呼叫 newTagSeen('代號')）就消失，記在這支手機；一直沒點的，上線滿 10 天也會自己消失。
// 樣式在 tap.css。2027-01-01 使用者：原本固定 10 天，改成點開或用過就消失。
const NEW_TAG_DAYS = 10;
function newTagOn(since, now) {
  const day = s => Date.parse(s + 'T00:00:00+08:00'), t = now == null ? Date.now() : now;
  return t >= day(since) && t < day(since) + NEW_TAG_DAYS * 864e5;
}
function newTagWasSeen(id) { try { return localStorage.getItem('newSeen:' + id) === '1'; } catch (e) { return false; } }
function newTagSeen(id) { try { localStorage.setItem('newSeen:' + id, '1'); } catch (e) {} newTagApply(id); }
/** hideId：剛點過的那個，就算這支手機存不了也先收掉 */
function newTagApply(hideId) {
  document.querySelectorAll('[data-new]').forEach(el => {
    const id = el.dataset.newId, on = newTagOn(el.dataset.new) && id !== hideId && !newTagWasSeen(id);
    if (!on && !el.textContent) return;
    el.textContent = on ? 'NEW' : '';
    el.classList.toggle('new-tag', on);
  });
}
document.addEventListener('click', e => {
  const host = e.target.closest && e.target.closest('button, a, [onclick]'), tag = host && host.querySelector('.new-tag[data-new-id]');
  if (tag) newTagSeen(tag.dataset.newId);
}, true);
newTagApply();
