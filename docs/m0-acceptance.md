# Milestone 0：Share-to-Save 驗收清單

- [ ] Android Development Build 安裝、系統分享清單出現本 App。
- [ ] iOS Development Build 安裝、系統分享可進入本 App。
- [ ] Instagram、YouTube、Threads 所提供的分享網址可成功接收。
- [ ] 離線分享仍能寫入 SQLite，重啟後不遺失。
- [ ] 復網後能同步至 PostgreSQL；重試不重複插入。
- [ ] 收藏後可開啟原始 URL。
- [ ] Demo Token 缺失或錯誤時 API 拒絕存取。
- [ ] API 故障時只能顯示「本機已保存，待同步」。
- [x] M0 基礎 GitHub Actions、TypeScript、Expo 設定與 Docker Build 通過（仍需留意未來更新造成的 CI 回歸）。
- [x] API Docker Image 使用根目錄 Workspace Lockfile、root build context 與 `npm ci`（PR #12、CI 已通過）。
- [x] Android Debug APK 編譯成功，APK 分享宣告 CI 檢查通過（PR #13、#15）。
- [x] iOS Simulator `.app` 成功建置，包含內嵌 Expo Share Extension（PR #14）。
- [x] iOS Simulator CI 已驗證內嵌 Share Extension、執行檔、文字／網址／圖片接收宣告（PR #16，CI 通過）。
- [x] Android 獨立 QA APK 已經建置，驗證包含 JavaScript Bundle 和簽章（PR #19，CI 通過）。
- [x] Android Emulator ACTION_SEND → SQLite → 強制停止 App → 重啟後收藏仍顯示（PR #22，GitHub Actions Run 46152268090 成功；非實體手機驗收）。

## 尚未完成
Email / Google 私人邀請、正式 Auth Runtime、Web BFF、管理員與備份已有程式實作及隔離 CI；正式 DNS/TLS、SMTP、Google、Android/iOS 實機和私人部署仍未完成驗收。影音／留言擷取、AI、好友、BYOK 尚待開發。
## 風險
Expo Sharing 接收功能仍需在 Android/iOS 真機驗證，iOS 行為可能與理想的 Share Extension 不同。

## Private 發行驗收（尚待執行）
- [ ] Android 正式簽署 APK 安裝、Private identity 與獨立資料。
- [ ] iOS 真機簽署、App Groups 與 Share Extension 安裝。
- [ ] 正式 HTTPS DNS、Email SMTP、選用 Google OAuth。
- [ ] Android/iOS 真機分享、離線重啟、雙向同步、帳號隔離及撤銷。
詳見 [AUTH-08f4](architecture/auth-08f4-private-mobile-release.md)。CI production JS 匯出與既有 Debug/Simulator 不能替代上述驗收。
