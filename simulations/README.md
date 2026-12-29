# ShuttleStep AI 模擬與驗證資料

這裡收錄 2026 年 12 月 26 至 27 日三輪測試的輸入、逐場結果、模型、重播程式、瀏覽器截圖和韌體驗證紀錄。原始基準為 [527c402](https://github.com/thtznz-tech/ShuttleStep-AI/commit/527c4024bfa46252636e7de367e5f1adec3f3989)。報告中提到的桌面路徑與發佈狀態以當時為準。

**所有步伐資料均由電腦合成。** 同一動作計畫的原始及鏡像波形分別判對 1,596／1,600 和 1,599／1,600 步，不能合併為兩批獨立受試者。模擬 USB 丟包率 10% 時只判對 218／232 步。真人跨場表現、雙鞋實體同步精度和長時間運作仍待實測。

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

[清單](manifest.csv)列出 52 個大型 JSON 的檔名、所屬 [ZIP 檔](archives/)、解壓後大小及 SHA-256。每個 ZIP 可獨立解壓。其餘 120 份較小的檔案可以直接閱讀。日誌中的本機使用者路徑已遮蔽，重複的瀏覽器匯出檔只保留一份。未收錄依賴快取與編譯產物。

| ZIP 檔名前綴 | 內容 |
| --- | --- |
| `imu-` | 16 組感測器模擬波形和逐場輸出 |
| `usb-` | 封包延遲、重送、丟失及時鐘偏移模擬 |
| `motion-`、`round3-motion-` | 開發集、保留集與鏡像訊號的逐步比對 |
| `round3-stress-` | 第三輪修改前的程式快照、挑戰組與各版結果 |

從專案根目錄執行 `python simulations/restore.py` 可只驗證壓縮資料。下列指令另建一個資料夾，解壓、驗證並複製重播程式和小型資料。為保護既有實驗結果，目標資料夾必須尚未存在。

## 重跑第三輪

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

用 `round3-verify-holdout.json` 對照 `round3-final-r3-holdout.json` 的 `stats` 和 `dataSha256`，再用 `field-verify.csv` 對照 [field-final-r3.csv](field-final-r3.csv)。原始封存檔保留在專案的 `simulations/archives`。

重播時可先比對 `dataSha256`、`runs` 及各類統計。`sourceHashes` 依程式檔案的原始位元組計算，Git 把 LF 轉為 CRLF 時雜湊會改變。本次用 Windows 重新匯出的程式驗證過，兩組步伐測試的輸入與逐場結果均與封存資料一致。
