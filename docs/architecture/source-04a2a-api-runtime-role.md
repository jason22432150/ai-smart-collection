# SOURCE-04a2a — API Runtime 角色基準

Migration 028 準備獨立 collection_api_runtime NOLOGIN 角色，無 superuser、createdb、createrole、inherit、replication、bypassrls 或角色成員資格。使用明列既有 auth/bookmark tables 的 DML grants，不使用 ALL TABLES / future default privileges。禁止 source snapshots、source rights、restore guard 及 maintenance function；拒絕不安全角色、public CREATE、未列舉 public tables/views、TRUNCATE/REFERENCES/TRIGGER、刪除 auth_users/invitations/security_events、直接建立 invitation 或修改 audit event。權限基準有意保留部分寬鬆的 auth/bookmark DML，尚未證明逐欄最小權限或所有 private API 流程相容；並非 tenant-level RLS，跨帳號隔離仍由服務 ACL 實施。既有 superuser 與可修改 DDL 的 DBA 不在防護範圍。未全面審核其他 schema、database、PUBLIC functions 或 extensions。

本階段不變更標準/私人 Compose API 連線或登入預設值。原因：現有 private auth-mode/config 將 PRIVATE_POSTGRES_PASSWORD 與管理者 DATABASE_URL 綁定，且 operator CLI 及 CI fixture 共用 API 容器；直接更換 DB role 仍會暴露管理者密碼，或破壞管理/測試功能。下一階段需獨立 provisioning、移除 API 管理者 secret、拆出 operator 管理流程、逐一驗證完整 private auth flows、啟動前確認實際 DB role，再切換 Compose runtime。此階段不得手動啟用正式 runtime role。

CI 在 disposable DB 暫時以隨機 SCRAM 密碼開啟專用 role，測試實際登入、基本資料交易、拒絕 snapshot/audit/DDL/role escalation 等操作，另在既有 API 容器內啟動一個獨立 demo NestJS process，僅傳入 runtime connection credential，驗證 bookmark create/list/idempotency 和未授權拒絕，清理測試收藏及 process，最後 role NOLOGIN PASSWORD NULL。既有 private Compose 回歸測試仍使用原本管理者帳號。備份不含 cluster roles 或 ACL，仍禁止將隔離還原產物直接部署。iOS 維持暫停。
