#!/bin/zsh
# 上線前檢查：① 語法與載入 ② 權限規則（模擬器，改到 firestore.rules 或加 --full 才跑）③ 畫面試算 ④ 資料健檢 ⑤ 薪資驗算
# 用法：zsh tools/check/run.sh [--full]    任何一項 ❌ 就 exit 1（tools/deploy.sh 會停止上線）
HERE=${0:A:h}; ROOT=${HERE:h:h}; cd "$ROOT"
fail=0
node tools/check/syntax.js || fail=1
echo
if [[ "$1" == "--full" ]] || ! git diff --quiet HEAD -- firestore.rules || git diff --name-only HEAD~1 HEAD 2>/dev/null | grep -q firestore.rules; then
  zsh tools/check/rules-test.sh || fail=1; echo
fi
node tools/check/smoke.js || fail=1
echo
node tools/check/data-health.js || fail=1
echo
echo "⑤ 薪資驗算（已發布月份用現在的公式重算，要跟基準一樣）"
node tools/check/salary-golden.js --compare || fail=1
echo
echo "⑥ 部分工時月薪公式（合約情境手算對照）"
node tools/check/ptm-check.js || fail=1
echo
echo "⑥-2 投保級距表依薪資月份套用"
node tools/check/ins-grades-check.js || fail=1
echo
echo "⑥-3 自動排班學店長的修改"
node tools/check/sched-learn-check.js || fail=1
echo
echo "⑥-3b 技能表"
node tools/check/skill-check.js || fail=1
echo
echo "⑥-3c 國調看對年度"
node tools/check/holswap-year-check.js || fail=1
echo
echo "⑥-3d 即期品檢查表"
node tools/check/shelf-check.js || fail=1
echo
echo "⑥-3e 補休年底遞延與結算"
node tools/check/comp-settle-check.js || fail=1
echo
echo "⑥-4 例休國標示、應休天數、連續上班"
node tools/check/rest-check.js || fail=1
echo
echo "⑥-5 預先登記離職：離職日前仍算在職"
node tools/check/emp-gone-check.js || fail=1
echo
echo "⑥-6 國定假日時數（整班算）與聯鑫元旦特例"
node tools/check/holiday-hours-check.js || fail=1
echo
echo "⑥-7 工讀滿年度不提醒特休"
node tools/check/pt-annual-remind-check.js || fail=1
echo
echo "⑥-8 加盟主薪資發布提醒"
node tools/check/pay-due-check.js || fail=1
echo
echo "⑥-9 薪資發布防誤按"
node tools/check/publish-guard-check.js || fail=1
echo

echo "⑥-10 排班整週檢視・NEW 小標"
node tools/check/week-view-check.js || fail=1
echo

echo "⑥-11 保費按天數 × 健保未投保"
node tools/check/ins-days-check.js || fail=1
node tools/check/insp-ins-check.js || fail=1
echo

echo "⑥-12 自己的確認視窗"
node tools/check/ui-dialog-check.js || fail=1
echo

echo "⑥-13 到職日兩個日期與異動時間軸"
node tools/check/emp-timeline-check.js || fail=1
echo
# ⑦ 更新紀錄：設定頁直接讀 README「## 更新紀錄」底下的「### 日期」（2026-12-27：曾寫在標題上面 → 畫面兩週沒更新）
logd=$(awk '/^## 更新紀錄/{f=1} f&&/^### [0-9]/{print substr($2,1,10); exit}' README.md)
if git diff --quiet HEAD -- '*.js' '*.html' ':!tools' ':!functions/test'; then coded=$(git log -1 --format=%ad --date=format:%Y-%m-%d -- '*.js' '*.html' ':!tools' ':!functions/test'); else coded=$(date +%F); fi
if [[ "$logd" < "$coded" ]]; then echo "❌ ⑦ 更新紀錄停在 $logd，程式 $coded 有改：請在 README「## 更新紀錄」下面加「### $coded（星期）」"; fail=1; else echo "✅ ⑦ 更新紀錄 $logd"; fi
echo
(( fail )) && echo "❌ 上線前檢查沒過，先修好再上線" || echo "✅ 上線前檢查全部通過"
exit $fail
