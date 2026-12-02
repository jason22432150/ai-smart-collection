# AUTH-08a — 私人正式部署設定契約（預檢，不啟用）

正式部署使用獨立 AUTH_MODE=private / NODE_ENV=production；此階段只定義並驗證設定契約，不修改現有 API 啟動 gate。禁止 demo、preview 參數混用。獨立 API 與 Web HTTPS DNS origin；固定 Google native/Web callback、獨立 OAuth client 與 state key，SMTP 僅 465 implicit 或 587 STARTTLS，獨立 P-256 signing key、32-byte rate/mail/state key 與 DB/Redis 密碼。Google 可先不啟用；Email 邀請及恢復仍需 SMTP。預檢不連外、不印秘密、不產生資料、不啟動服務，並非真實網路、郵件、DNS 或憑證可用性驗證。

本輪建立 Web multi-stage Dockerfile，使用獨立 lockfile、非 root runtime、預設關閉 Web auth preview。既有 CI 增加容器建置與 27 個預設停用路由 smoke、純設定測試。現有 PoC Compose 不變，不能對外部署。下一輪才接正式 auth runtime、TLS gateway、網路隔離、Redis ACL、資料卷及備份／還原；不以 NODE_ENV=test 變通，不允許公開註冊。採 PRD 的 Caddy 方向，單實例 API/Web，Web 記憶體 Session 重啟需重新登入；後續需真實裝置驗收。

## 預檢（等完整部署文件後執行，不必現在操作）

- `umask 077; cp infra/private.env.example .env.private`：建立僅供本機的設定副本，限制新建檔案權限。不要覆蓋已有設定。
- `openssl rand -hex 32`：各執行一次產生獨立 DB、Redis 密碼；不寫入 Git。
- `openssl rand -base64 32`：每個 rate/mail/state key 分別執行，不重用。
- `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 | openssl base64 -A`：產生獨立 JWT 簽署私鑰的 Base64 表示。僅在可信主機生成並保密。
- `node --env-file=.env.private scripts/private-deployment-preflight.cjs`：離線驗證格式與隔離設定，只顯示布林狀態。即使成功仍不會啟動 API；實際部署尚待完成。
