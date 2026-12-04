# SOURCE-04a1 — 維護服務最小權限

Migration 027 建立 cluster-level snapshot_maintenance NOLOGIN role，無 superuser、createdb、createrole、inherit、replication、bypassrls 或角色成員關係。拒絕既有不安全角色、public CREATE 或直接 public table/column 權限。僅授予 public schema USAGE 與 public.run_snapshot_maintenance(text,integer) EXECUTE；函式撤銷 PUBLIC EXECUTE，固定 search_path、schema-qualified tables、驗證 session_user、類型與批次上限（1–1000）。SECURITY DEFINER 函式使用原 306 advisory transaction lock、SKIP LOCKED 與精確 expired/revoked 條件；只回傳 outcome/deleted，不回傳資料。維護 Worker 使用專用角色執行參數化函式，保留既有退避與停止邏輯；原內部 retention helper 仍供測試，不用於正式 worker。

標準/私人 Compose 新增 snapshot-maintenance-provision 選用服務，必須等 migration 完成，使用管理者連線及不同的 64 位小寫 hex 密碼設定專用 LOGIN（SCRAM）。worker 不再接收管理者密碼。profile 未啟用時不需要維護密碼。既有部署啟用前需在相應 env file 安全新增 SNAPSHOT_MAINTENANCE_DB_PASSWORD，可使用 openssl rand -hex 32 產生隨機值（僅產生新密碼，不連線資料庫），不可共用 POSTGRES_PASSWORD 或公開提交。停止既有舊版 worker，再於完成備份及部署驗證後執行既有 profile 啟動指令；provision 會設定或更新專用登入密碼。若變更密碼，需重新執行 provision 並重建 worker。勿在正常部署未驗證前啟用。

CI 使用一次性隨機密碼，測試真實受限登入、直接 SELECT/DELETE/UPDATE/CREATE/ALTER ROLE/SET ROLE 被拒、無效函式參數被拒，並保留實際容器清除、有效快照保留及 graceful shutdown 測試。備份不包含 cluster roles 或 ACL（pg_dump --no-acl）；隔離復原產物不可直接部署，未建立角色時函式仍有 session_user 限制。

限制：目前 API、migration 與 provisioning 仍使用既有高權限 DB 帳號；尚未完成 API runtime 與 migration owner 分離、跨 schema/DB 或任意第三方擴充套件的全面 ACL 稽核、連線網路隔離、資料庫端不可被角色修改的資源配額。SECURITY DEFINER owner 仍為 migration 帳號；可信管理者可修改權限/DDL，故不能視為對 DBA 的防護。維護角色仍可執行 PostgreSQL 一般允許的操作，亦可能造成資源耗用；應依正式部署限制網路及連線。密碼由環境提供，DB/容器管理者仍可存取；正式日誌與 secret 管理需獨立審核。未操作正式伺服器或 iOS。
