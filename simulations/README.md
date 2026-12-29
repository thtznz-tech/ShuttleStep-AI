# ShuttleStep AI 模擬與驗證資料

這裡收錄 2026 年 12 月 26 至 27 日三輪測試的輸入、逐場結果、模型、重播程式、瀏覽器截圖和韌體驗證紀錄。原始基準為 [527c402](https://github.com/thtznz-tech/ShuttleStep-AI/commit/527c4024bfa46252636e7de367e5f1adec3f3989)。報告中提到的桌面路徑與發佈狀態以當時為準。

**所有步伐資料均由電腦合成。** 同一動作計畫的原始及鏡像波形分別判對 1,596／1,600 和 1,599／1,600 步，不能合併為兩批獨立受試者。模擬 USB 丟包率 10% 時只判對 218／232 步。真人跨場表現、雙鞋實體同步精度和長時間運作仍待實測。

## 整合 GitHub 傾角修正後的重跑結果

[三輪測試原版](https://github.com/thtznz-tech/ShuttleStep-AI/tree/db426b7f758e4743ac9e658e381fca7d6eac3ea2)保留當時的程式、資料和操作說明。合併 [877ef05](https://github.com/thtznz-tech/ShuttleStep-AI/commit/877ef05969bcf9dc810f4df8db43d3c97ff521b9) 的右手座標修正時，模擬器也調整了 X、Z 軸角速度，並新增左右腳弓箭步的回歸測試。整合後通過 53 項網頁測試、9 項 Python 測試、TypeScript 檢查及正式建置。

| 合成測試 | 第三輪原版 | 合併後 |
| --- | ---: | ---: |
| 五類步伐原始波形 | 1,596／1,600 | 1,596／1,600 |
| 五類步伐鏡像波形 | 1,599／1,600 | 1,599／1,600 |
| USB 正常串流 | 232／232 | 232／232 |
| USB 丟包 10% | 218／232 | 220／232 |
| USB 雜訊、丟包及延遲混合 | 222／232 | 218／232 |
| 900 回合動作偵測步數 | 5,387／5,400 | 5,391／5,400 |
| 偵測到的步伐中分類符合率 | 99.37% | 99.28% |
| 3,300 回合靜止及故障誤計步數 | 0 | 0 |

原始波形及挑戰組沿用固定輸入，挑戰組各類統計相同。鏡像波形、USB 與壓力測試會使用當版模擬器，輸入隨座標修正而變動，因此表格差異無法單獨歸因於分類規則。詳見[合併後逐場資料](archives/merged-01.zip)、[USB 統計](merged-field.csv)及[壓力測試紀錄](merged-mc.log)。

## 閱讀報告

| 內容 | 相關檔案 |
| --- | --- |
| 第三輪測試與無硬體操作 | [完整報告](round3-report.md) · [選擇劇本](round3-select.png) · [報告截圖](round3-score.png) |
| 五類步伐判斷與模型比較 | [準確性報告](accuracy-report.md) · [模型比較](model-comparison.json) · [v2 樣本](v2-dataset.json) · [v2 模型](v2-model.json) |
| 歷次診斷 | [初始架構](review.md) · [第一輪修改](after-review.md) · [雙腳序列](field-notes.md) |
| USB 與故障模擬 | [原始對照](field-baseline.csv) · [第三輪結果](field-final-r3.csv) · [4,200 回合紀錄](round3-final-mc.log) |
| 編譯與封包檢查 | [鞋端](sync-check/shoes/verified-boards.json) · [接收器](sync-check/receiver/receiver-core2.log) · [封包序號](sync-check/seq-test.log) |

舊版模型與故意損壞的輸入用於相容性和拒收測試。請勿將這些資料當成正式訓練模型。早期失敗的編譯日誌一併保留，可由上表查找最後一次驗證結果。

## 讀取原始資料

[清單](manifest.csv)列出 56 個大型 JSON（原始三輪 52 個、合併驗證 4 個） 的檔名、所屬 [ZIP 檔](archives/)、解壓後大小及 SHA-256。每個 ZIP 可獨立解壓。另有 120 份原始檔案和 2 份合併驗證檔案可直接閱讀。日誌中的本機使用者路徑已遮蔽，重複的瀏覽器匯出檔只保留一份。未收錄依賴快取與編譯產物。

| ZIP 檔名前綴 | 內容 |
| --- | --- |
| `imu-` | 16 組感測器模擬波形和逐場輸出 |
| `usb-` | 封包延遲、重送、丟失及時鐘偏移模擬 |
| `motion-`、`round3-motion-` | 開發集、保留集與鏡像訊號的逐步比對 |
| `round3-stress-` | 第三輪修改前的程式快照、挑戰組與各版結果 |
| `merged-` | 合併後的五類波形、USB 和挑戰組結果 |

從專案根目錄執行 `python simulations/restore.py` 可只驗證壓縮資料。下列指令另建一個資料夾，解壓、驗證並複製重播程式和小型資料。為保護既有實驗結果，目標資料夾必須尚未存在。

## 用目前的程式重跑第三輪

使用完整 Git 歷史、Python 3.10 以上與 Node.js 22 以上。以下為 PowerShell 範例，專案資料夾名稱須為 `ShuttleStep-AI`。重播工具會在同層的工作目錄內寫入結果。重複執行相同劇本會更新該目錄中的同名檔案。

```powershell
python simulations/restore.py ../ShuttleStep-AI-replay
npm ci --prefix web
Set-Location ../ShuttleStep-AI-replay
git clone --no-checkout ../ShuttleStep-AI sandbox
git -C sandbox checkout --detach 527c4024bfa46252636e7de367e5f1adec3f3989
npm ci --prefix sandbox/web
node round3-stress.mjs current holdout verify
node round3-field.mjs ../ShuttleStep-AI verify
node round3-motion.mjs holdout
node round3-motion.mjs holdout paired revised-signal
```

用 `round3-verify-holdout.json` 對照 `merged-stress-holdout.json` 的 `stats` 和 `dataSha256`，再用 `field-verify.csv` 對照 [merged-field.csv](merged-field.csv)。原始封存檔保留在專案的 `simulations/archives`。

重播時可先比對 `dataSha256`、`runs` 及各類統計。`sourceHashes` 依程式檔案的原始位元組計算，Git 把 LF 轉為 CRLF 時雜湊會改變。若要還原合併前的數字，請在另一個目錄取出上方連結中的三輪測試原版，使用該版本的重跑說明。
