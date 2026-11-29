// node test/promo-draw.test.js —— 聖誕歡樂抽開獎演算法
const assert = require("assert");
const { runDraw, listHash, listText, maskName, normalizeSeed } = require("../promo-draw");
function mk(counts) { const e = []; let n = 1; counts.forEach((c, k) => { for (let j = 0; j < c; j++) e.push({ n: n++, p: "P" + String(k + 1).padStart(3, "0") }); }); return e; }
const plan = [{ rank: 1, name: "頭獎", count: 1 }, { rank: 2, name: "二獎", count: 3 }, { rank: 3, name: "三獎", count: 26 }];
const seed = "今彩539 115000307 03 12 25 31 38";
function check(label, entries) {
  const r = runDraw(entries, plan, seed, 1);
  const people = new Set(entries.map((e) => e.p)).size;
  const tickets = entries.length;
  assert.strictEqual(r.winners.length + r.undrawn, 30, label + " 總數");
  assert.strictEqual(r.winners.length, Math.min(30, tickets), label + " 開出數");
  assert.strictEqual(new Set(r.winners.map((w) => w.n)).size, r.winners.length, label + " 同一張券不重複");
  const wonCount = {}; r.winners.forEach((w) => { wonCount[w.p] = (wonCount[w.p] || 0) + 1; });
  // 第一輪：前 min(人數,30) 份各給不同人
  const firstK = r.winners.slice(0, Math.min(people, 30));
  assert.strictEqual(new Set(firstK.map((w) => w.p)).size, firstK.length, label + " 前面每人限1");
  if (people >= 30) assert.ok(Object.values(wonCount).every((c) => c === 1), label + " 人夠多時每人只中1");
  else assert.strictEqual(Object.keys(wonCount).length, people, label + " 人不夠時每人都中");
  assert.ok(r.winners.slice(people).every((w) => w.phase === 2), label + " 續抽標 phase2");
  // 重算一樣
  assert.deepStrictEqual(runDraw(entries, plan, "  " + seed.replace(/ /g, "  ") + " ", 1).winners, r.winners, label + " 同種子重算");
  // 換種子結果不同（人多時）
  if (tickets > 40) assert.notDeepStrictEqual(runDraw(entries, plan, seed + "x", 1).winners.map((w) => w.n), r.winners.map((w) => w.n));
  console.log("✓", label, `人${people} 券${tickets} 開出${r.winners.length} 未開出${r.undrawn}`);
}
check("5 人", mk([3, 1, 10, 2, 4]));
check("30 人", mk(Array.from({ length: 30 }, (_, k) => 1 + (k % 4))));
check("200 人", mk(Array.from({ length: 200 }, (_, k) => 1 + (k % 7))));
check("券少於30（25張）", mk([5, 5, 5, 5, 5]));
check("1 人 1 張", mk([1]));
check("0 張", []);
// 雜湊與名單格式
const e = mk([2, 1]);
assert.strictEqual(listText(e), "0001|P001\n0002|P001\n0003|P002");
assert.strictEqual(listHash(e), require("crypto").createHash("sha256").update("0001|P001\n0002|P001\n0003|P002").digest("hex"));
// 遮罩
assert.strictEqual(maskName("王小明"), "王○明");
assert.strictEqual(maskName("王明"), "王○");
assert.strictEqual(maskName("明"), "○");
assert.strictEqual(maskName("Andy"), "A**y");
assert.strictEqual(maskName("😀小🎄"), "😀○🎄");
assert.strictEqual(maskName("歐陽娜娜愛吃糖"), "歐○○○糖");
assert.strictEqual(maskName(""), "○");
assert.strictEqual(normalizeSeed(" 今彩539　0３ "), "今彩539 03");
// 空種子要擋
assert.throws(() => runDraw(e, plan, "   ", 1));
// 機率粗驗：券多的人中頭獎機率較高（P001 有 9 張、P002 1 張，種子 0..1999）
let a = 0; const ee = mk([9, 1]);
for (let s = 0; s < 2000; s++) if (runDraw(ee, [{ rank: 1, name: "x", count: 1 }], "s" + s, 1).winners[0].p === "P001") a++;
assert.ok(a > 1700 && a < 1900, "頭獎比例約 90%：" + a);
console.log("✓ 遮罩、雜湊、機率（P001 9/10 → " + (a / 20).toFixed(1) + "%）全部通過");
