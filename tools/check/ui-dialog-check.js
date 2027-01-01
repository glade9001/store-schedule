// 自己的確認視窗（ui-dialog.js，2027-01-01）：不准再用瀏覽器的 alert／confirm／prompt；確認、輸入一定要 await；用到的頁面都要載入；按鈕文字
const fs = require('fs'), path = require('path'), vm = require('vm'), { execFileSync } = require('child_process'), { ROOT, ok, bad, done } = require('./lib');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.js', '*.html'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n').filter(f => !/^(tools|functions|docs)\//.test(f) && fs.existsSync(path.join(ROOT, f)));
const src = {}; files.forEach(f => { src[f] = fs.readFileSync(path.join(ROOT, f), 'utf8'); });
// 客人的頁面（LIFF）不載入這支，只有複製連結失敗的備援用到 prompt
const code = f => src[f].split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\/\/|\*|\/\*)/.test(l));
const find = (re, skip) => files.filter(f => !skip.test(f)).flatMap(f => code(f).filter(([, l]) => re.test(l.replace(/\/\/ .*$/, ''))).map(([n]) => f + ':' + n));
let r = find(/(^|[^.\w$])(window\.)?(alert|confirm|prompt)\(/, /^(ui-dialog|liff-page)\.js$/); t('沒有用瀏覽器的彈窗', !r.length, r.join('、'));
r = find(/(^|[^.\w$])ui(Confirm|Prompt)\(/, /^ui-dialog\.js$/).filter(x => { const [f, n] = x.split(':'); return !/await ui(Confirm|Prompt)\(/.test(src[f].split('\n')[n - 1]); }); t('確認與輸入都有等使用者按完（await）', !r.length, r.join('、'));
const users = files.filter(f => f.endsWith('.js') && f !== 'ui-dialog.js' && /\bui(Alert|Confirm|Prompt)\(/.test(src[f]));
r = files.filter(f => f.endsWith('.html') && !/ui-dialog\.js/.test(src[f]) && f !== 'liff.html' && (/\bui(Alert|Confirm|Prompt)\(/.test(src[f]) || users.some(u => new RegExp('src="' + u.replace(/[.]/g, '\\.') + '[?"]').test(src[f])))); t('用到的頁面都有載入 ui-dialog.js', !r.length, r.join('、'));
const c = { Promise, document: {} }; vm.createContext(c); vm.runInContext(src['ui-dialog.js'], c);
const L = (m, o) => { const p = c.uiDlgSplit(m), l = c.uiDlgLabels(p.title, o || {}); return [l.ok, l.cancel, l.danger].join(); };
t('刪除＝紅色「刪除」', L('確定刪除「某班」？') === '刪除,取消,true', L('確定刪除「某班」？')); t('取消發布：按鈕不會兩個都是取消', L('確定要取消發布嗎？員工將看不到班表。') === '確定取消,先不要,false');
t('送出薪資', L('確定送出 2026 年 12 月 薪資？\n\n說明') === '送出,取消,false'); t('猜不出來用確定', L('客單價算出來是 9 元，數字確定沒打錯嗎？') === '確定,取消,false'); t('指定的按鈕優先', L('x', { ok: '填休後發布', cancel: '空白照發布' }) === '填休後發布,空白照發布,false');
const p = c.uiDlgSplit('確定退回薪資？退回後店長可重新修改。'); t('問句當標題、說明當內文', p.title === '確定退回薪資？' && p.body === '退回後店長可重新修改。');
done();
