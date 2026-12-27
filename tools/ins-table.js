// 放新年度的投保級距表（唯一入口；App 與資料庫規則都不能改級距表）。
// 用法：node tools/ins-table.js <表.json>         只驗，不寫
//       node tools/ins-table.js <表.json> --put   驗過才寫進 settings/insuranceGrades_{年}；已經有那一年就拒絕（不覆蓋）
// 放之前先跟勞保局「保險費分擔金額表」、健保署「負擔金額表」、勞退「月提繳分級表」逐級核對。
const fs = require('fs'), { loadFront, token, getDoc, PROJECT } = require('./check/lib');
(async () => {
  const t = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), I = loadFront(['ins-grades.js']).InsGrades;
  const e = I.check(t); if (e.length) { console.log(`❌ 不能放，${e.length} 個問題：\n` + e.slice(0, 20).join('\n')); process.exit(1); }
  console.log(`✅ ${t.year} 年 ${t.grades.length} 列驗過`);
  if (process.argv[3] !== '--put') return;
  const P = `projects/${PROJECT}/databases/(default)/documents`;
  const v = x => x === null ? { nullValue: null } : Array.isArray(x) ? { arrayValue: { values: x.map(v) } } : typeof x === 'object' ? { mapValue: { fields: f(x) } } : typeof x === 'number' ? (Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x }) : typeof x === 'boolean' ? { booleanValue: x } : { stringValue: String(x) };
  const f = o => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, v(x)]));
  const r = await fetch(`https://firestore.googleapis.com/v1/${P}:commit`, { method: 'POST', headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: [{ update: { name: `${P}/settings/insuranceGrades_${t.year}`, fields: f(t) }, currentDocument: { exists: false } }] }) });
  if (!r.ok) { console.log('❌ 沒寫入', r.status, (await r.text()).slice(0, 300)); process.exit(1); }
  console.log('已寫入，讀回驗證：', I.check((await getDoc('settings/insuranceGrades_' + t.year)).data).length ? '❌ 有問題' : '✅');
})().catch(e => { console.error(e.message); process.exit(1); });
