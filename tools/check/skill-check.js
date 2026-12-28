// 職能維度（schedule-skill.js）：假資料，不連線
const { loadFront, ok, bad, done } = require('./lib');
const t = (n, c, d) => c ? ok(n) : bad(n, d);
const c = loadFront(['shift-utils.js', 'auto-schedule-core.js', 'schedule-skill.js']);
const [ZH, XS, JM, RP] = c.skList(), all = { [ZH]: 'ok', [XS]: 'ok', [JM]: 'ok', [RP]: 'ok' };
const cfg = { can: { 甲: all, 乙: { [ZH]: 'learn' } } };
const r = (name, day, shift, x) => Object.assign({ name, day, shift, location: '本店' }, x);
t('四項名稱跟備註快捷鈕同字', c.skList().join() === '作帳,訂鮮食,訂捷盟,訂乳品18度C');
const mine = (n, g = cfg) => (c.skMineHtml(g, n).match(/<b>[^<]+/g) || []).map(x => x.slice(3)).join();
t('員工技能表：四項都列，會／學習中／不會', mine('甲') === '會,會,會,會' && mine('乙') === '學習中,不會,不會,不會' && mine('丙') === '不會,不會,不會,不會', mine('乙'));
t('員工技能表：不出現別人的名字', !/甲|乙/.test(c.skMineHtml(cfg, '丙')));
t('整間店 0 人標注 → 不顯示', [null, {}, { can: {} }, { can: { 甲: {} } }].every(g => c.skMineHtml(g, '甲') === '' && !c.skAny(g)));
const f = c.skFromNotes({ a: [r('甲', '週一', '7-15', { note: '作帳 訂鮮食' }), r('乙', '週一', '7-15', { note: '作帳' })], b: [r('甲', '週二', '7-15', { note: '作帳' })] }, ['甲', '乙'], 2);
t('備註帶入：同一項 2 次以上才算', JSON.stringify(f) === '{"甲":{"作帳":"ok"}}', JSON.stringify(f));
done();
