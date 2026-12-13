# SELFHOST-ANDROID-01 · 自架 Android

使用新的乾淨 checkout，根目錄執行 `npm ci`。需求：macOS / Linux、Node 22.18+、JDK 17、Android SDK（設定 ANDROID_HOME，包含對應 Expo SDK 的平台及 Build Tools）、unzip。先確認手機透過 Wi-Fi 或 VPN 能解析並連線至自己的 API 網域，憑證鏈受手機信任。使用正式 HTTPS DNS origin，不包含 /api、結尾斜線、IP 或自訂連接埠。不要複製伺服器機密或 .env 到手機。

```sh
node --experimental-strip-types apps/mobile/scripts/selfhost-android.mjs https://api.your-domain.net 1 false
```

將範例網址換成自己的 API；1 是 versionCode，升級請遞增；false 代表關閉 Google，須與後端一致。建置時會下載所需 Gradle 相依套件。指令拒絕已有 android/ 的工作樹，不會清掉原生修改；中斷後用新的乾淨工作樹重試。它先核對 Expo 正式 JS，再產生 Android 專案，停用範本的 release 測試簽章，讓 Gradle 使用相同的正式環境。最後檢查 APK 的 package、versionCode、非 debuggable 及內嵌 JS 標記。這些靜態檢查不代表手機端連線成功。

只使用成功輸出路徑的 **未簽章 APK**，不可直接安裝。由管理者本機使用 SDK Build Tools 的 zipalign、apksigner，以自行保管並已備份的固定 release 金鑰簽署；勿提交金鑰、密碼或發佈 QA APK。以下假設工具在 PATH，私鑰存放在專案外；替換實際路徑，密碼只在互動提示輸入：

```sh
zipalign -P 16 -v 4 apps/mobile/android/app/build/outputs/apk/release/app-release-unsigned.apk "$HOME/collection-aligned.apk"
apksigner sign --ks "$HOME/keys/collection-release.jks" --out "$HOME/collection-private.apk" "$HOME/collection-aligned.apk"
apksigner verify --verbose --print-certs "$HOME/collection-private.apk"
```

核對憑證指紋後再由管理者決定是否安裝。勿直接在生成目錄重新跑 Gradle，否則可能遺失正式設定。更換 API 需重新建置，先同步待傳收藏並登出，避免裝置資料遺失。

真機驗收：首頁確認私人帳號及指定伺服器，以受邀 Email 登入。從瀏覽器分享一般 HTTPS 網址，確認帳號、保存到手機，回首頁上傳待同步收藏；在 Web 同帳號驗證。另從 Web 新增一筆，手機點下載，再關閉重開 App 驗證登入及原網址跳轉。未登入時不要自動保存至他人帳號。此流程不要求 iOS。
