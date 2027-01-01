// 新功能「NEW」小標：在元素上寫 data-new="上線日"（例：<span data-new="2027-01-01"></span>），
// 從上線日起顯示 10 天（含當天），之後自己消失，不用再改程式。樣式在 tap.css。
const NEW_TAG_DAYS = 10;
function newTagOn(since, now) {
  const day = s => Date.parse(s + 'T00:00:00+08:00'), t = now == null ? Date.now() : now;
  return t >= day(since) && t < day(since) + NEW_TAG_DAYS * 864e5;
}
function newTagApply(root) {
  (root || document).querySelectorAll('[data-new]').forEach(el => {
    const on = newTagOn(el.dataset.new);
    el.textContent = on ? 'NEW' : '';
    el.classList.toggle('new-tag', on);
  });
}
newTagApply();
