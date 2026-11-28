# Milestone 0 — iOS Simulator CI

## 技術決策
- 保持 **React Native + Expo（SDK 58）**，不自行編寫 Swift／Kotlin 分享接收模組。
- GitHub Actions 採 `macos-26` 的 Xcode，由 Expo CNG 執行 `expo prebuild --platform ios --clean`。
- 使用 `xcodebuild` 編譯 `iphonesimulator`，關閉 Code Signing，**不需要 Apple Developer 簽章或登入憑證**。
- 成功則提供 `*.app` 的 ZIP Artifact，保留 3 天，以降低存放成本。

## 驗證與限制
1. Workflow 的 `npm ci` 會使用已提交的 Lockfile。理由：避免 CI 浮動依賴造成不可重現的失敗。
2. `expo prebuild` 會從 Expo 設定生成原生 iOS 工程及分享相關 Extension。理由：檢查 Config Plugin 在 Apple 工具鏈中可用。
3. `xcodebuild -sdk iphonesimulator ... CODE_SIGNING_ALLOWED=NO build` 會編譯 iOS Simulator 版。理由：在不要求 Apple 開發者憑證的前提下檢查原生整合。
4. `ditto -c -k` 會封裝產生的 `.app`；Actions Artifact 可以下載以供後續 Simulator 檢查。

**重要：iOS Simulator 的 .app 無法直接安裝在實體 iPhone 上。** 也無法代表 Instagram 等 App 的真機 Sharesheet 行為已獲驗證；iPhone 真機需要另行處理裝置簽章、實際 App 分享與授權。

若 CI 失敗，應檢查 `expo prebuild`、CocoaPods、Xcode Swift 編譯、SDK 版本相容性，而不要直接刪除分享接收 Plugin 來讓編譯變綠。

觸發條件：行動 App／Lockfile 相關 PR 或 GitHub Actions 手動執行。若調整頻繁可暫時縮減 Mac Runner 的重複編譯，以控制資源。

## 編譯產物的分享擴充驗證

CI 在封裝產物前執行 `python3 scripts/verify_ios_share_extension.py <app-path>`，檢查 Expo 產生的內嵌 `.appex`、執行檔、`com.apple.share-services`、文字、網址、圖片的 Activation Rule。

這是一項**原生構件靜態測試**，不會操控 Sharesheet，也不會證明 SQLite 已收到資料；真機及 App 生命週期測試仍要單獨執行。
