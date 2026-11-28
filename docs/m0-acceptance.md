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
- [ ] API Docker Image 與本地 Workspace 使用相同 Lockfile 且使用 root context（本次 CI 驗證中）。

## 尚未完成
Email / Google / Apple 登入、影音／留言擷取、AI、好友、BYOK、正式授權及發布。
## 風險
Expo Sharing 接收功能仍需在 Android/iOS 真機驗證，iOS 行為可能與理想的 Share Extension 不同。
