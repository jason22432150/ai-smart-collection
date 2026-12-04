# SOURCE-04a2b — 私人 API 憑證與 Operator 分離

新增 private runtime 配置模式 PRIVATE_DB_MODE=runtime，要求獨立 64 位小寫 hex PRIVATE_API_DB_PASSWORD 與精確 DATABASE_URL=postgres://collection_api_runtime:<password>@postgres:5432/smart_collection。拒絕 PRIVATE_POSTGRES_PASSWORD、PRIVATE_OPERATOR_DB_PASSWORD、POSTGRES_PASSWORD、PGPASSWORD、SNAPSHOT_MAINTENANCE_DB_PASSWORD 同時存在（即使空字串），沿用既有 secret 重複性檢查、OAuth/Redis/SMTP/簽章設定檢查。API 在 NestJS 初始化／監聽前以獨立短時連線檢查實際 current_user/session_user、role flags、membership 與 public CREATE；失敗不啟動。此為 startup probe，非持續權限稽核，權限變更與既有 session 仍需要部署控制。

新增 private Compose 的 auth-operator opt-in profile：一次性本機管理容器，無 published port、無 API env_file、唯讀 root filesystem、cap_drop ALL、no-new-privileges，使用既有管理者 DB 密碼作為 PRIVATE_OPERATOR_DB_PASSWORD；不接收 Redis、JWT signing、SMTP 或 OAuth secret。獨立 operator 模式檢查管理者 URL、Google enable flag，禁止混用 API secret，runtime 模式拒絕 operator CLI。Google flag 來自同一份部署配置，非 OAuth 憑證驗證。維持既有 Docker/host 管理者信任邊界，不是新增遠端管理 API，不是 operator 最小權限角色。

待本輪 CI 通過與部署檢查後，可用原 private Compose env-file 啟動一次性管理命令，例如：
```sh
docker compose --env-file .env.private -f infra/compose.private.yaml --profile auth-operator run --rm --build auth-operator users 10
```
此命令建置並啟動獨立 operator 容器（及必要依賴），最多列出 10 個使用者的管理摘要，執行完移除容器，不刪除資料。其他管理命令具有原本的核准、撤銷等副作用。請妥善保護輸出；不要將使用者資料或秘密提交 GitHub。

CI 在既有 disposable private Compose 以隨機 SCRAM 密碼暫時啟用 runtime role，另啟動 port 3098 的 private API child，以明確 env allowlist 排除管理密碼，驗證 runtime 配置拒絕混用、真實 DB role 檢查，以及既有 private 登入、admission、收藏隔離、裝置撤銷、logout-all、Redis ACL suite；使用獨立 rate-limit key，fixture 仍透過原管理連線建立及清理。另啟動實際 auth-operator 容器確認無 API secrets 並執行唯讀 users 1。測試 child 與舊版 API 同容器只是相容性測試，不是安全隔離（同 UID 可能讀取其他 process 環境）。

本階段刻意保留 legacy private 模式及現行正式 API Compose env_file/管理者連線。尚未真正移除既有 API 容器中的管理者憑證。SOURCE-04a2c 需完成專用 runtime env-file/explicit allowlist、provision service 與真實獨立容器切換、所有 private gateway/web/CLI/recovery drills 及拒絕不安全配置；API 角色不是 tenant RLS、管理者仍有高權限，restore quarantine 不可直接部署。未修改實際伺服器或 iOS。
