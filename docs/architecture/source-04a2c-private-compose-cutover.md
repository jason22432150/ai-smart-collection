# SOURCE-04a2c — 私人 Compose Runtime 切換

私人 Compose 的 API 固定使用 collection_api_runtime，初始化服務 api-runtime-provision 於 migration 028 完成後，以管理者連線設定專用角色的 SCRAM 密碼並啟用登入；API 依賴初始化成功，啟動前再驗證實際資料庫角色。API 改用明確環境變數白名單，不再載入整份私人 env_file。Google 停用時只允許六個明確的空 OAuth 欄位。Operator 使用獨立一次性容器；維護服務保持 opt-in。標準 Demo Compose 不在本次切換範圍。

## 已有配置升級前置（尚不必執行）

先備份並驗證還原演練，停止對外入口及 API；確認設定檔權限 0600。保留既有 PostgreSQL 管理密碼、Redis 密碼、簽章及其他憑證，僅新增一個獨立的 PRIVATE_API_DB_PASSWORD。可在可信主機用 openssl rand -hex 32 產生 64 字元隨機值，手動寫入私人設定檔，不貼入聊天或提交。不得覆寫舊設定檔，init 只用於全新設定。以 node scripts/private-deploy.mjs check 進行離線設定及 Compose 預檢；不會啟動服務。實際啟動及容器重建須依既有備份更新程序另行批准，不是本次 CI 的實際部署。密碼輪換需停止 API、重新執行 provisioning 並重建 API；不可視為無停機輪換。

## 驗證範圍

CI 使用新建可丟棄的私人 Compose 專案，檢查 Runtime 身分、拒絕管理者憑證、登入與 ACL、Session 撤銷、Gateway/Web BFF、獨立 Operator 及原有備份／隔離復原演練。管理端清理精確 fixture ID，不授予 API 刪除帳號權限。預檢及部署、驗收工具同步更新。未測試正式資料卷升級、真實 SMTP/Google、正式 DNS/TLS 或實機。

安全邊界：資料庫及 Docker 主機管理者仍是可信方；初始化容器需要管理者密碼，API 仍持有其正常操作所需的 JWT/Redis/SMTP/OAuth 憑證。Runtime 角色不是每租戶 RLS，亦不代表資料庫內所有欄位級權限皆已隔離。原始 legacy 程式設定仍供舊測試及相容性用途，私人 Compose 不使用它。快照讀寫權限未開放，另待 SOURCE-04b。沒有修改 iOS。
