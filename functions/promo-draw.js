// 聖誕歡樂抽：開獎演算法（純計算，沒有讀寫資料庫，方便測試與公開重算）
// ─────────────────────────────────────────────────────────────
// 輸入：
//   entries：有效摸彩券 [{ n: 券號(整數), p: 參加者代號("P001"…) }]，依 n 由小到大
//   plan：摸彩獎計畫 [{ rank, name, count }]，大獎在前
//   seedText：種子＝12/25 公開號碼（例「今彩539 115000307 03 12 25 31 38」），先經 normalizeSeed
//   perUserLimit：每個參加者限中幾獎（預設 1）
// 規則：
//   1. 依獎項順序一份一份抽，第 i 份（從 0 起算）用 SHA256(seed + ":" + i) 轉整數 mod 候選池大小
//   2. 候選池＝「還沒中過的券」中，所屬參加者中獎數 < 上限的那些
//   3. 候選池空了（所有參加者都達上限）→ 改成「全部還沒中過的券」，可重複中獎
//   4. 同一張券不會中兩次；券抽完了剩下的獎不開出
// 公開名單只有「券號｜參加者代號」，沒有 LINE ID／名稱，任何人拿名單＋種子都能重算一樣的結果。
const crypto = require("crypto");

function normalizeSeed(s) { return String(s || "").normalize("NFKC").trim().replace(/\s+/g, " "); }

function pad(n, w) { return String(n).padStart(w, "0"); }

/** 公開名單文字：一行一張「0001|P001」，依券號排序；雜湊＝這段文字的 SHA256 */
function listText(entries) { return entries.map((e) => pad(e.n, 4) + "|" + e.p).join("\n"); }
function listHash(entries) { return crypto.createHash("sha256").update(listText(entries), "utf8").digest("hex"); }

function pickIndex(seed, i, size) {
  const h = crypto.createHash("sha256").update(seed + ":" + i, "utf8").digest("hex");
  return Number(BigInt("0x" + h) % BigInt(size));
}

function runDraw(entries, plan, seedText, perUserLimit) {
  const seed = normalizeSeed(seedText);
  if (!seed) throw new Error("種子不可空白");
  const limit = Number(perUserLimit) > 0 ? Number(perUserLimit) : 1;
  const sorted = [...entries].sort((a, b) => a.n - b.n);
  const usedTicket = new Set();
  const wonBy = {};
  const winners = [];
  let i = 0, undrawn = 0;
  for (const prize of plan) {
    for (let k = 0; k < prize.count; k++) {
      let pool = sorted.filter((e) => !usedTicket.has(e.n) && (wonBy[e.p] || 0) < limit);
      let phase = 1;
      if (!pool.length) { pool = sorted.filter((e) => !usedTicket.has(e.n)); phase = 2; }
      if (!pool.length) { undrawn++; continue; }
      const idx = pickIndex(seed, i, pool.length);
      const e = pool[idx];
      winners.push({ i, rank: prize.rank, name: prize.name, n: e.n, p: e.p, phase, poolSize: pool.length, idx });
      usedTicket.add(e.n);
      wonBy[e.p] = (wonBy[e.p] || 0) + 1;
      i++;
    }
  }
  return { seed, winners, undrawn };
}

/** 名稱遮罩：按字元切（emoji 不會切壞）。1 字→○、2 字→首○、3 字以上→首＋中間○…＋尾；英數用 * */
function maskName(name) {
  const ch = Array.from(String(name || "").trim());
  if (!ch.length) return "○";
  const isLatin = /^[\x20-\x7e]+$/.test(ch.join(""));
  const m = isLatin ? "*" : "○";
  if (ch.length === 1) return m;
  if (ch.length === 2) return ch[0] + m;
  return ch[0] + m.repeat(Math.min(ch.length - 2, 3)) + ch[ch.length - 1];
}

module.exports = { normalizeSeed, listText, listHash, runDraw, maskName, pad };
