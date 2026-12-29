# ShuttleStep AI 架構與測試紀錄

> 這是當時的本機實驗紀錄。封存資料、解壓方式與重跑步驟請見[模擬資料索引](README.md)。

桌面 ShuttleStep-AI 的 main 版本 527c4024bfa46252636e7de367e5f1adec3f3989 與 GitHub HEAD 一致。59 個追蹤檔案。測試使用旁邊 sandbox 副本。

## 架構

firmware/foot_node 左右腳 MPU6050 以 100Hz 取樣，透過 ESP-NOW 傳給 firmware/usb_receiver。接收端廣播同步訊號並用 921600 baud 串流至瀏覽器。web/src/lib/serial/webSerialClient.ts 與 biomechanics/protocol.ts 負責接收、驗碼、濾波與雙腳對齊。

內建 simulator.ts 直接提供雙腳樣本。orientation.ts 校正與姿態估測 → stepDetector.ts 分段 → features.ts 提取 24 維特徵 → 物理規則或 mlClassifier.ts → sessionMetrics.ts 摘要與離線報告。indexedDb.ts 管理場次、標記與模型。app/api/coach/route.ts 提供線上教練分析。ml/train_classifier.py 離線訓練隨機森林。

## 實測

Vitest 23 項與 Python unittest 4 項通過。Node 執行專案模組，使用四種劇本、左右慣用手。單類採集劇本展開五類。共 16 場、118 筆事件。六點、腳踝、疲勞劇本各手分別 10、9、10 筆。腳踝劇本右手場 5 筆 high_ankle_roll。單類採集每類每手 6 筆。

使用右手劇本目標作為假標籤，匯出 30 筆，純 Python 20 棵樹訓練，五折結果 100%。模型經前端驗證後預測左手劇本 30 筆全符合目標。兩組共享生成規則，結果只驗證軟體流程。實機同步、真實辨識率、瀏覽器儲存與線上 Gemini 待驗。

## 必補程式

1. web/src/app/page.tsx 第 519 行與 simulator.ts 第 280 行。將實際模式及模型傳入模擬分析器，分段前設定自訓模型。缺模型時同步回退模式與名稱。驗收時逐筆核對事件來源、摘要及場次。現況可重現摘要 custom_ml、事件 physics。
2. mlClassifier.ts 第 55 行。匯入時檢查樹的循環、可達葉節點、深度上限與機率總和。推論遇到無效路徑應回報錯誤。把每棵樹根節點的左右子節點設為根本身後，驗證仍通過，預測機率總和為 0。
3. types/badminton.ts、MlStudioView.tsx、storage/indexedDb.ts 與 ml/train_classifier.py。標記與匯出加入參與者代碼、場次、來源及事件時間，保留舊資料讀取。訓練先依人與場次分組再建立重疊窗，分組不足時標示無法估計。現有 _make_stratified_folds 按單筆分配，同場六筆會分散至不同折。

## 重跑

在本資料夾執行 node replay.mjs，接著執行 python -B sandbox/ml/train_classifier.py --input dataset.json --output model.json --trees 20，再執行 node replay.mjs。raw-0 至 raw-15 對應 runs.json 的陣列順序。predictions.json 保存左手預測，replay.log 保存模式及循環測試。安裝依賴時 npm 提示 ESLint 10 與部分外掛版本範圍不符。
