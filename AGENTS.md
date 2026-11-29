# AI Agent 開發規則

1. 開發前完整閱讀 `docs/PRD-v1.9.1.md`、`README.md`、`docs/m0-acceptance.md`。
2. Mobile 固定 **React Native + Expo**；以 Expo SDK / Config Plugins 為優先，不擅自改成 Kotlin/Swift 自寫模組或 Capacitor。
3. 優先完成 M0 Share-to-Save：Android/iOS share → SQLite → API → PostgreSQL → 列表 → 原網址跳轉。
4. 現有 PoC 的 Demo Token 並非正式身份驗證，禁止將此模式上線。未來要建立 Email/Google 安全登入及物件層授權。
5. 收藏與 AI 工作獨立，分析失敗不能刪除收藏；不虛構貼文、影片、留言內容。
6. 沒有使用者核准，不得自主更新外部來源或查詢最新資訊。
7. 需保留內容授權、快照、來源覆蓋狀態；私人筆記不得因好友分享外洩。
8. GitHub Actions 必須能檢查 TypeScript、測試及基本 Expo 設定。不可在未觀察到 CI 成功時宣稱成功。
9. 新增 API/Schema 同步補測試、OpenAPI 規格和 README；避免未授權的網路下載與 SSRF。
10. 各開發步驟清楚區分已完成、待驗證、阻礙與需要人為介入的部分。
11. 私人限定使用，不規劃商店上架；禁止公開自助註冊，正式登入前須完成受邀／管理者准入。移除 Sign in with Apple；保留 iOS 平台與既有歷史 schema 相容性，不刪除歷史資料。
