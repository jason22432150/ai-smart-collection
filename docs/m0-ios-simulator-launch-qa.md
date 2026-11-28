# M0 iOS Simulator 安裝與啟動 Smoke Test

狀態：GitHub Actions 原生自動化驗證；不代表 iPhone 真機驗收完成。

## 工作流程

GitHub Actions 使用 macOS 26 Runner、Node.js 22 以及 React Native + Expo SDK 58，從已提交的 package-lock.json 安裝依賴，再以 Expo CNG 產生原生 iOS 專案，使用 Xcode 編譯 Simulator App。

在既有 Share Extension 靜態檢查通過後，新增：

1. 讀取 xcrun simctl list devices available -j：查看 Runner 已有的 iPhone Simulator，避免自行假設裝置名稱。
2. xcrun simctl boot 與 bootstatus：啟動並等待模擬器可用，避免過早安裝 App。
3. xcrun simctl install：將已編譯的 unsigned-for-device Simulator .app 安裝至該模擬器，確認產物可安裝。
4. xcrun simctl launch：使用 App 的 CFBundleIdentifier 啟動 App，確認啟動指令成功。
5. xcrun simctl io screenshot：保存一張匿名測試畫面，供失敗排查與後續比對。

此流程不需 Apple Developer 憑證。若成功，會上傳保留 3 天的 Simulator 畫面 Artifact。

## 限制

- Debug Development Build 可能進入 Expo Dev Client 畫面，需要 Metro 才會載入完整 React Native JS；此 Smoke Test 只驗證原生 App 可安裝與啟動，**沒有宣稱收藏 UI 或 Sharesheet 已完成 iOS 端到端驗收**。
- iOS Simulator 產物不能直接安裝到實體 iPhone；真機需要合法的 Apple 開發者簽章及實際來源 App 分享。
- 仍應在 iPhone 上驗證 Instagram、YouTube、Threads 分享、SQLite 保存、離線重啟和 PostgreSQL 同步。
- CI Runner 沒有可用的 iPhone Simulator Runtime 時，測試應失敗並保留清楚的環境錯誤，不得跳過卻標示為通過。
