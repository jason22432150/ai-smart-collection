# M0 Android 獨立執行 QA APK

本工作流程使用 React Native + Expo CNG 產生內含 JavaScript 的 Android 測試 APK，讓實機 Sharesheet 和 SQLite 驗收不需要持續連接 Metro 開發伺服器。

- 工作流程：.github/workflows/native-qa.yml
- 觸發：本工作流程與本文修改的 PR，或使用 GitHub Actions 的 Run workflow 手動執行。避免每個 Mobile PR 重複編譯以節省額度。
- 步驟 npm ci：以根目錄 Lockfile 安裝依賴，確保版本固定。
- 步驟 npx expo prebuild --platform android --non-interactive --clean：以 Expo Config Plugins 產生原生工程，不預設自寫 Kotlin。
- 步驟 ./gradlew :app:assembleRelease --no-daemon --console=plain：輸出包含 JavaScript Bundle 的 APK；不是正式發布建置。
- 驗證：APK 內必須包含 assets/index.android.bundle 並通過 Android apksigner verify；成功後上傳 7 天 Artifact。

## 安全與實機限制

- **僅供 QA。** Gradle 可能預設使用 Debug Key 簽章；不可上架 Google Play，也不能宣稱此為正式安全簽章。
- 若不同 CI Run 的簽章不同，無法直接覆蓋安裝；卸載再裝會移除本機 SQLite 資料。請先驗收或備份離線資料，再更換 APK。
- Artifact 可能可供公開儲存庫的訪客取得，程式碼和建置中不得包含 API Token、秘密或正式用戶資料。
- 測試者在受信任的 Android 裝置安裝 APK，確認 Android Sharesheet 內出現本 App、貼文網址被接收、寫入 SQLite、離線保留並在復網後同步。
- 真機連線 API 要有可達的 HTTPS 位址；不得將 M0 Demo API 對公網當成正式服務。
- 產生 APK 的 CI 成功只代表可建置與簽章格式檢查，不能當作真機驗收成功。

官方參考：https://docs.expo.dev/guides/local-app-production/ 、https://docs.expo.dev/build-reference/apk/

## 最新 main 產物

每當 main 的 apps/mobile、Workspace package.json/package-lock.json 或 QA workflow 變動時，GitHub Actions 會重新建置獨立 QA APK。這是為了避免 QA 下載到舊 PR 的 App，漏掉已合併的新功能。純後端/文件變更則不觸發此資源較重的編譯。

請在 GitHub Actions 查看 Native QA 中 Android Standalone QA APK（standalone-qa job）的最新成功工作流程，下載對應 main Commit 的 Artifact。公開儲存庫的 APK 不含正式憑證，只適用於開發驗收。簽章可能隨建置變動，覆蓋安裝前先備份本機資料。
