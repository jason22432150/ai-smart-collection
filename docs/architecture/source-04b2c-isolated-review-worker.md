# SOURCE-04b2c — 獨立離線審查 Worker

私人 Compose 增加 opt-in source-review profile。source-review-provision 使用既有管理連線設定 source_review_worker 的獨立 SCRAM 密碼，拒絕與管理者、API、維護、Redis 共用；Worker 只接收專用密碼、deny-only 模式與輪詢秒數（5–300，預設 10）。主機 preflight 同步驗證模式及跨服務 secret 重複；預設不啟用，不需要新增 secret。Provisioning 容器仍持有管理憑證，屬可信部署管理邊界。停止 Worker 不會自動撤銷 DB login，停用或輪換需由管理者先停止並撤銷舊登入與現有連線，不提供自動正式變更。

Worker 使用非 root node、唯讀 rootfs、cap_drop ALL、no-new-privileges、init、45 秒停止寬限、0.5 CPU、192 MiB RAM、64 PID 上限、restart no，沒有 port publish、host mount 或 API env_file。獨立 source-review-db internal bridge 僅連接 PostgreSQL、provision 與 review worker；PostgreSQL 同時保留既有 backend 網路（即使 profile 未啟用也會多一個 DB internal network）。API、Redis、Gateway 不加入 review network。此為 Docker 網路分段，不是完整 host/LAN/metadata 封鎖保證：宿主機、Docker 管理者、DB 及特殊路由仍為信任邊界；不證明所有 DNS 外送、host gateway、跨平台或任意防火牆配置皆被阻斷。未新增對外連線或 egress proxy。

Runner 以固定 postgres 主機/port/database/role 啟動，驗證真實 DB session 角色及旗標，不允許同時注入管理者/API secret。不載入擷取傳輸模組；每輪最多領取一筆 offline review lease，重驗後僅能 POLICY_DENIED。沒有核准、網址、本文、快照或 AI 路徑。--once idle/denied 回傳 0，其他結果回傳 1；idle 不代表佇列已清空。loop 失敗使用最多 300 秒的退避，停止時不再領取，未結束 lease 由逾期機制取消；不續租、不重新執行。日誌僅固定事件與結果、不輸出 ID、lease、secret。DB pool 使用 1 連線、連線及 SQL timeout；容器停止寬限為上限，並非所有故障可保證 graceful completion。

注意：deny-only 模式會將有效等待意圖終止為 POLICY_DENIED，只用於離線生命週期驗證，**不應在正式使用者任務佇列啟用**。正式外網擷取仍待可信 transient rights policy、專用 egress/SSRF 邊界及獨立擷取執行權。沒有切換 API 或公開 endpoint，也沒有修改正式主機。現有標準 Demo Compose 不增加此 profile。

CI 使用 disposable private Compose 真正 provisioning、獨立容器一次與 loop、拒絕重複管理密碼、檢查資源及容器網路設定、worker 實際 DB login、api/redis DNS 不可見與已知 CI API IP 跨網段連線拒絕，驗證停止及 NOLOGIN 清理。沒有真實公網探測，未將此測試視為完整 SSRF 防護。單元測試涵蓋配置、停止、單次結果、退避及固定日誌。iOS 維持暫停。
