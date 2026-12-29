// ===== line-notify.js（2026-10-16 從 index.js 拆出來；程式原文照搬、只加 require／exports 接線）=====
// 拆法：只有這個功能用到的放這裡，兩個以上功能用到的放 common.js。新增共用小函式請放 common.js。
const { getFirestore } = require("firebase-admin/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const crypto = require("crypto");
const { LINE_TOKEN, lineCall } = require("./common");
const LINE_SECRET = defineSecret("LINE_CHANNEL_SECRET");

async function lineReply(replyToken, text, token) {
  return lineCall("lineReply", "https://api.line.me/v2/bot/message/reply",
    { replyToken, messages: [{ type: "text", text }] }, token, null);
}

// 2026-12-30 起系統通知不走 LINE、不再收綁定碼；一對一訊息只回這句（reply 不計額度）
const LINE_OFF_TEXT = "莉學商行的系統通知已改用 App 推播，這個帳號不再發送通知。\n請到 App 左上角 ☰ →「系統」→「設定」→「通知設定」開啟。";

exports.lineWebhook = onRequest(
  { region: "asia-east1", secrets: [LINE_TOKEN, LINE_SECRET] },
  async (req, res) => {
    // 1. 驗證 X-Line-Signature（防偽造）
    const signature = req.get("x-line-signature") || "";
    const expected = crypto
      .createHmac("sha256", LINE_SECRET.value())
      .update(req.rawBody)
      .digest("base64");
    if (signature !== expected) {
      res.status(401).send("bad signature");
      return;
    }

    const token = LINE_TOKEN.value();
    const db = getFirestore();
    const events = (req.body && req.body.events) || [];

    // 關鍵字清單（群組完全相符自動回覆）— 一次讀取快取
    let _kwCache = null;
    const getKeywords = async () => {
      if (_kwCache) return _kwCache;
      const s = await db.collection("settings").doc("lineKeywords").get().catch(() => null);
      _kwCache = (s && s.exists && Array.isArray(s.data().list)) ? s.data().list : [];
      return _kwCache;
    };

    for (const ev of events) {
      const srcType = (ev.source && ev.source.type) || "user"; // user | group | room
      try {
        if (ev.type === "follow") {
          await lineReply(
            ev.replyToken,
            LINE_OFF_TEXT,
            token
          );
          continue;
        }
        // 群組/多人聊天室：只做關鍵字「完全相符」自動回覆，沒命中就完全不出聲（避免洗版）
        if (ev.type === "message" && ev.message && ev.message.type === "text" && srcType !== "user") {
          const text = (ev.message.text || "").trim();
          const kws = await getKeywords();
          // 一則回覆可對應多個關鍵字（keys 陣列）；相容舊格式 {k}
          const hit = kws.find((p) => {
            if (!p) return false;
            const keys = Array.isArray(p.keys) ? p.keys : (p.k != null ? [p.k] : []);
            return keys.some((k) => String(k || "").trim() === text);
          });
          if (hit && hit.r) await lineReply(ev.replyToken, String(hit.r), token);
          continue;
        }
        if (ev.type === "message" && ev.message && ev.message.type === "text") {
          await lineReply(ev.replyToken, LINE_OFF_TEXT, token);
          continue;
        }
      } catch (e) {
        console.error("lineWebhook 事件處理失敗", e);
      }
    }
    res.status(200).send("ok");
  }
);
