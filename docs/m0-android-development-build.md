# M0 — Android Development Build（GitHub Actions）

## 目的
使用 Expo SDK 58 的 Continuous Native Generation（CNG）從設定檔產生 Android 原生專案，再經 Gradle 編譯可安裝的 **Debug APK**。

此工作流程 **不使用 EAS Cloud、Expo Token、Google Play 簽章金鑰或人工修改 Kotlin 模組**，符合目前 React Native + Expo 的既定架構。

## GitHub Actions
檔案：`.github/workflows/android-development-build.yml`

- 修改 Mobile / Workspace Lockfile 或工作流程的 PR 時觸發。
- 也可在 GitHub Actions 頁面選擇 **Android Development Build → Run workflow**。
- 安裝 Node.js 22、JDK 17、Android SDK，執行 `npm ci`。
- `npx expo prebuild --platform android --non-interactive --clean` 會依 Expo Config Plugins 產生原生工程。
- `./gradlew :app:assembleDebug --no-daemon --console=plain` 會編譯 Android Debug APK。
- 成功後在該次 Workflow Run 的 **Artifacts** 下載 `ai-smart-collection-android-debug`（保留 7 天）。

## 手機驗收邊界
CI 編譯通過 ≠ 已驗證 Instagram / YouTube / Threads 的原生分享能力。

要實際驗證：
1. 在受信任的 Android 裝置下載 Debug APK 並安裝（需要允許該來源安裝）。
2. 啟動開發環境的 Metro bundler（`npm run mobile:start`，原因：Development Build 的 JavaScript 需要由 Metro 提供；它不會替你部署 API）。
3. 在手機的 Instagram、YouTube、Threads 選擇「分享」並尋找本 App。
4. 確認 URL 進入本地 SQLite，重新開啟 App 後仍存在。
5. 使用受信任的開發 API，完成復網同步與後端查詢。

如果 Android/Expo 原生分享接收未顯示在系統分享清單，記錄手機 Android 版本、來源 App 版本、操作方式、日誌與影片，而不是宣告已驗收。

## 提醒
APK 含 Debug 功能，**不得作為正式發布版本**。不含任何 API Key 或正式使用者資料。公開儲存庫的 Artifact 可以被其他人取得。
