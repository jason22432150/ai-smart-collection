# AUTH-08f4 — 私人 Mobile 建置及部署驗收

## 建置邊界

正式模式以 AUTH-08f3 為基礎，另用 com.jason22432150.aismartcollection（Android package、iOS bundle ID）與 aismartcollectionprivate scheme。這是本專案選定的暫定正式識別碼，實際 Apple Developer 註冊可用性尚未驗證；在第一個正式版本安裝前確認，後續不任意變更。開發版仍保留既有 com.example.aismartcollection，兩者獨立安裝，不會遷移 Demo/Preview 收藏。Share Extension 與 App Group 由既有 Expo plugin 產生，必須檢查生成結果及簽署權限。沒有上架或 EAS 雲端建置。

在乾淨、已審查 commit 的本機 checkout 安裝 Node 22 和所需平台 SDK，先執行 npm ci（依根鎖檔安裝套件，不更新版本）。下列範例以 https://api.your-domain.net 代替實際 API origin，false 代表伺服器停用 Google，若啟用則改 true。網址和布林值會進入 App bundle，不是密鑰。

```sh
node --experimental-strip-types scripts/private-mobile-build.mjs config android https://api.your-domain.net false
node --experimental-strip-types scripts/private-mobile-build.mjs export-check android https://api.your-domain.net false
node --experimental-strip-types scripts/private-mobile-build.mjs prepare android https://api.your-domain.net false
```

config 驗證 HTTPS origin 與 Expo 公開設定；export-check 產生臨時 production JS，核對 API origin 與 private SecureStore/SQLite 標記後清除，不是 APK、IPA 或可分發檔；prepare 在沒有 android/ 的乾淨 checkout 生成 CNG 專案，不清除既有原生檔、不安裝 Pods、不簽署。iOS 使用相同命令，平台改 ios，prepare 需要 macOS。工具固定 private 模式，移除繼承的 EXPO_PUBLIC_*，禁用 dotenv 自動讀取，拒絕錯誤或缺漏設定。不必把伺服器 .env.private 複製到手機建置機。

## Android 私人安裝

使用 Android Studio / Gradle release 建置，正式簽署使用由管理者自行建立與備份的專用 keystore。不要將 Expo 範本的 debug key 或 CI standalone QA APK 作為正式分發；不需 Play Console。簽署前確認 package ID、versionCode、release build、嵌入的正式 bundle，並在執行實際 release bundle/Gradle 命令的同一環境設定：

```sh
export EXPO_NO_DOTENV=1
export EXPO_PUBLIC_AUTH_MODE=private
export EXPO_PUBLIC_PRIVATE_API_ORIGIN=https://api.your-domain.net
export EXPO_PUBLIC_PRIVATE_GOOGLE=false
unset EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN EXPO_NO_CLIENT_ENV_VARS
```

這些 export/unset 只調整目前 Shell 的建置環境，避免正式 bundle 退回 Demo。不可在未帶設定的其他 GUI/IDE 程序重新 bundle；確保 IDE build process 也取得同一環境，否則改用設定後的終端機 Gradle。用 Android Studio 產生 signed APK、在本機保護簽署密碼；以 SDK apksigner verify --verbose --print-certs 核對簽章及預期憑證指紋，再透過私人管道交給指定人員。ADB install -r 僅於已確認 APK、設備與簽署後執行，可安裝/更新而保留相同 package ID 的資料。不要為解決簽章不一致直接卸載舊版（會遺失本機資料）。尚無正式 APK 或簽署金鑰。

## iOS 私人安裝

使用 Mac、完整 Xcode、CocoaPods；prepare 後在 apps/mobile/ios 執行 pod install 安裝原生相依，使用生成的 workspace。實際 release 建置必須由設定上述 Expo 環境的程序執行，核對 App、Share Extension 的 bundle ID、同一 Apple team、App Groups entitlement、provisioning profile、簽署及真機支援。Xcode 可使用開發簽署安裝自己的設備；其他指定人員優先評估 Apple Developer Program 的 registered-device / Ad Hoc 分發（不需 App Store 上架）。免費 Personal Team 有能力及重新簽署限制，不能保證 Share Extension / App Groups 可用；不要移除 App Groups 來掩蓋分享功能失敗。若不使用適當的 Apple 簽署/分發資格，先使用 Web 版本，待實機方案確認。不可提交 .p12、profile、私鑰或 Apple 帳密。尚未簽署任何 iOS 真機 App。

官方參考：
- Expo 環境變數：https://docs.expo.dev/guides/environment-variables/
- Expo 本機編譯：https://docs.expo.dev/guides/local-app-development/
- Android 簽署：https://developer.android.com/studio/publish/app-signing
- Apple 能力：https://developer.apple.com/help/account/reference/supported-capabilities-ios
- Apple 分發與帳號：https://developer.apple.com/help/account/membership/programs-overview

## 正式部署與實機驗收順序（均待實際環境）

1. 使用 AUTH-08f1 的 private-deploy init/check；填真實 DNS、SMTP，依需求設定 Google；備份設定至獨立加密儲存。
2. AUTH-08f2 網路檢查，核對 Docker ingress、DNS、NAT/防火牆及公開方式；僅經管理者核准啟動服務。live 檢查與手機實際網路 HTTPS 都需通過。
3. 建立 Email 邀請並用受邀信箱測試註冊、郵件驗證、核准、登入、密碼重設；Google 啟用時再測試兩個 callback 與連結/解除。
4. 在實機安裝已簽署 private build；驗證沒有 Demo 資料、未登入不能存取私人收藏、切換帳號隔離。
5. Android/iOS 從 YouTube、Instagram、Threads 分享實際 URL，離線保存、強制停止、重開、復網同步與不重複寫入；原網址可跳轉。登入 Web 核對同帳號收藏。測試遠端撤銷、停權與舊 Session 失效。
6. 記錄 commit、平台版本、App ID、版本、簽章指紋與每項 PASS/FAIL（不含帳密、Token、邀請秘密或私人收藏）；僅全部必要項目完成後才宣告正式驗收。

CI 新增兩平台 production JS export-check（使用無真實服務的 fixture origin，不發布 bundle），現有 Native QA 繼續驗證開發模式及分享契約。JS 匯出與靜態 identity 驗證不等同 private native 簽署、安裝、App Groups entitlement 或實際分享成功。正式私有簽署、設備、實際 DNS/TLS/SMTP/Google 與外部網路仍需人工驗收；不阻擋不依賴這些資源的後續收藏與 AI 功能開發。無新依賴、migration、workflow。
