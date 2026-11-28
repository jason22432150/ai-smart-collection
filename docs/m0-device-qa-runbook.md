# M0 真機驗收工作手冊（Android / iOS）

本手冊是從「CI 可以編譯」進入「實際來源 App 分享 → 本機 SQLite → 重啟 → 可選 API 同步」的操作清單。**目前尚未完成真機驗收。** 請不要把此手冊視為通過紀錄。

## A. Android：使用 GitHub Actions QA APK

1. 開啟 [Android Standalone QA APK Actions](https://github.com/jason22432150/ai-smart-collection/actions/workflows/android-standalone-qa.yml)，選擇 **main 分支最新且成功**的 Run，在 Artifacts 下載 QA APK ZIP。  
   原因：這是包含 JavaScript Bundle 的 APK，不需一直連著 Metro；選擇 main 可避免測試舊程式。
2. 從 ZIP 解壓出 app-release.apk，以受信任的方式傳到測試手機，開啟並安裝。  
   原因：驗證 Expo 原生分享接收及本機 SQLite。Android 可能要求授權此來源安裝；請僅針對自己信任的檔案操作。
3. **先不登入 API／不填 Token**，從 Android 系統分享或來源 App（Instagram、YouTube、Threads）分享一個公開網址，選擇 AI Smart Collection。  
   原因：驗證不依賴網路／後端的 Share-to-Save。記錄來源 App 是否提供分享入口、是否切換主 App、分享後提示內容。
4. 開啟本 App 的收藏列表，確認網址及「已存本機，待同步」。強制停止 App、重新開啟並再次確認；再開飛航模式重做一次。  
   原因：檢查本機持久化，防止看起來收藏成功卻未寫入 SQLite。
5. 連接**自己管理的、可達的 HTTPS 開發 API**，在 App 設定中儲存 API URL 和 Demo Token；手動點同步。  
   原因：驗證 API → PostgreSQL，不把 Demo Token 放入公開 GitHub。M0 API 仍缺正式登入，請勿公開給不受信任網路。
6. 重新啟動 App 並再次同步，檢查 PostgreSQL 沒有同一擁有者的重複收藏；測試「前景自動重試」需要明確啟用。  
   原因：驗證重試冪等性及前景同步設定；App 完全關閉時**不保證背景同步**。

注意：不同 GitHub Actions Run 的 QA APK 可能使用不同測試簽章。不要在驗證離線資料保存前卸載／重新安裝，因為卸載會刪除 SQLite。此 APK 不是商店發行版。

## B. iOS：限制與驗收

1. GitHub Actions 的 iOS Simulator Artifact **不能直接安裝到實體 iPhone**。它只有 Simulator 架構，不是簽章 IPA。
2. 真機需要對應 Xcode / Apple Development Signing 進行 Development Build；不能用 Expo Go 當 Share Extension 驗收依據。
3. 安裝後使用 Safari、YouTube、Instagram、Threads 等來源的分享功能，記錄 App 出現方式、分享內容、可否回到來源與 SQLite 是否成功保存。
4. 斷網後重啟並確認仍存在；復網使用受信任 HTTPS API 完成同步、驗證回傳 ID 和列表。
5. 若 Expo Sharing 只能打開主 App、不能在原來源頁面完成體驗，留下重現證據並先提出 Expo SDK／Config Plugin 方案；**不擅自改成手寫 Swift Extension**。

## C. 測試紀錄格式

| 欄位 | 說明 |
|---|---|
| OS / 版本 | Android 版本／iOS 版本 |
| 裝置型號 | 真實裝置型號，不需要序號或識別碼 |
| App Commit / Artifact | Git Commit SHA、Workflow Run URL、Artifact 名稱 |
| 來源 App | YouTube／Instagram／Threads／Safari 等，附版本（能查到時） |
| 分享輸入 | 測試 URL（避免私人內容或認證網址） |
| 預期 | 分享入口 → URL 保存 → 重啟後仍可見 →（若有 API）同步 |
| 實際結果 | 成功／失敗、提示、是否離開原 App |
| 證據 | 遮蔽 Token、私訊、個資的截圖或錄影，不公開上傳真實秘密 |
| 問題追蹤 | 對應 GitHub Issue 編號、是否可重現 |

## D. 驗收定義

- CI 編譯和靜態 Share Intent/Share Extension 檢查不等於真機測試。
- Android Emulator 的系統 Intent 測試不能替代 Instagram、YouTube、Threads 的實際分享功能。
- M0 僅在**兩平台真機**完成分享、本機重啟、網路恢復及後端讀回證據後可宣告完成。
- 由使用者確認的安全 HTTPS API 應避免把 M0 Demo Token 暴露在公開 GitHub、日志或發行檔內。
