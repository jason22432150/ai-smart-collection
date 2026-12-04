# SOURCE-04b2d3a — 租約與 HTTPS 傳輸安全整合驗證

本階段只建立內部驗證組合，不啟用正式擷取。source-egress-validation.cjs 強制可信測試組合端注入 resolveHost 與 send，不使用實際 DNS/socket 預設，也沒有 CLI、公開 API、正式 Worker 或對外網路配置。內部使用 source-fetch-lease 領取並驗證一筆真實任務；只接受該 instance 原生 lease。每個 instance 同時最多一輪。呼叫端不能指定來源 URL、跳過授權或注入任務。既有 source-https 仍是通用內部 transport（舊介面可省略 beforeRequest）；新 harness 永遠提供權利 callback，不能將其他呼叫端視為已授權。

Transport 每個 hop 在 DNS 前、DNS 後及收完回應後檢查授權；同源轉址另重新檢查。沿用既有 public IP deny ranges、拒絕混合私網 DNS、pin 單一 IP、TLS hostname/rejectUnauthorized、response peer IP 比對、最多兩次 redirect、12 秒全程 timeout、1 MiB body 上限、純文字/HTML、禁止壓縮及 cookies/Authorization。新增外部 AbortSignal 與 response 後檢查。TLS 連線 IP 比對目前在 response 階段，不是送出 HTTP 前的額外 socket gate。DNS/DB 既有等待可能無法真正取消底層工作；AbortSignal 主要終止等待及 HTTP request，不能撤回已發出封包。

Harness 以剩餘租約期限與 12 秒中較短者作為 validation deadline，檢查 final URL、離線解析文章，再驗證一次。成功僅回傳 VALIDATED aggregate receipt，不回傳正文、網址、token、租約或 hash，且 networkEnabled=false、persistentStorageAuthorized=false、aiProcessingAuthorized=false。失敗 REJECTED，沒有任務 IDLE；所有已領取的測試 lease 最後嘗試取消，不重派、不保存快照、無成功擷取終態。如果取消失敗或租約到期，結果拒絕；未取消租約等到 expiry。回應 Buffer best-effort 清零，不代表 JavaScript 字串、parser tree、stream chunk 或記憶體實體抹除。不能將此 harness 作正式 Worker；它會消耗並取消任務。注入 resolver/send 是可信測試邊界，不應接受使用者控制，也不保證任意注入實作遵守安全約束。

CI 增加 synthetic DNS/HTTPS fixture：成功/拒絕、DNS 前後及回應後撤銷、同源 redirect 每跳、混合私有地址、DNS rebinding、peer mismatch、外部 abort、固定 receipt 與 lease cancellation。既有 disposable private PostgreSQL 集成測試新增真實受限角色 claim/recheck/cancel 搭配合成 HTTPS 回應，無真實公網請求。尚未證明真實 socket/TLS 憑證拒絕、實際 Docker egress 路由/防火牆、host/LAN/metadata/DNS egress 封鎖或多帳號長期負載；SOURCE-04b2d3b 將處理隔離的真實 TLS 測試與 Egress 部署邊界。正式權利核發介面/authorizer、正式 fetch worker、成功/重試狀態、快照權限亦未開放。iOS 暫停，未操作正式主機。
