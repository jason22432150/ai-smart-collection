# SOURCE-01a — 來源 Resolver 與平台能力規劃（Issue 011）

依 PRD 2.1、5.1、5.2 及 Issue 011，本階段先提供離線可測試的來源分類與擷取規劃契約。既有收藏仍只保存 URL，不接入收藏寫入流程，不連外、不建立資料庫快照。

## 契約

`planSource(storedUrl, operation)` 只接收已由未來服務端 ACL 確認的收藏 URL 及 INITIAL_CAPTURE / REFRESH_SOURCE。回傳 platform、候選 adapter、候選階段、授權需求、權利狀態及覆蓋狀態。它不是 ACL 或授權驗證器；不接收客戶端自稱 consent=true。重新分析既有快照不是重抓來源，不屬於本介面。所有結果 networkEnabled=false、providerCapabilityVerified=false、snapshot=null，未擷取／未分析，不虛構資料。

| 來源 | 候選路由 | 尚待驗證 |
|---|---|---|
| 一般 HTTPS 網頁 | PUBLIC_WEB | 公開可讀、robots/權利、SSRF 安全傳輸、Metadata/Article |
| YouTube / youtu.be | YOUTUBE_OFFICIAL | 官方 API 實際授權、Metadata/Media/Comments，字幕與留言取得不保證 |
| Instagram、Threads、TikTok、Facebook、X | PLATFORM_SPECIFIC | 各平台正式政策、API 授權與可讀範圍；禁止通用 HTML fallback 自動規避限制 |

矩陣只代表未來候選路由，不是已驗證的官方 API 能力。精確 DNS label 邊界匹配，未知來源只列為一般網頁候選，不代表可擷取。拒絕 IP literal、區域名稱、非標準 port、HTTP、帳密 URL 等擷取規劃；不因此刪除既有收藏。初次擷取需獨立授權，重新抓取需逐次明確核准，不能由先前授權推導。即便已獲同意，仍需來源權利及安全傳輸；先保留 URL，允許未來使用者提供文字或截圖（仍待實作）。

## 後續安全 Gate

下一階段先建立服務端 bookmark/owner 綁定的授權記錄及公開 HTTPS 安全傳輸：DNS 所有地址檢查、拒絕非公網與保留 IP、連線固定至已驗證地址、每次 redirect 重驗與來源政策、限制 body/時間/轉址、禁用憑證與代理繞過、無任意媒體下載。再實作網頁快照、來源權利與各階段獨立狀態、背景工作。不得把目前 URL 分類當 SSRF 完整防護；不得將 raw URL、query、私人筆記交給外部 AI 或記錄至 log。

既有 Baseline CI 執行離線 fixture 測試，不需第三方 API、帳密或網路。沒有新 HTTP API、schema、migration、依賴或 workflow，沒有變更正式執行行為；無須更新 OpenAPI 或啟用任何服務。M0 真機 Gate 及正式部署仍需管理者完成。
