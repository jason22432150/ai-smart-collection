# AUTH-03b — Access Token（Draft）

內部 JWT 服務，採 jose 6.2.18、ES256 / P-256、15 分鐘上限（不得超過 Session 剩餘效期）。只允許固定 issuer、單一 audience、typ at+jwt、指定 kid、固定簽章演算法；驗證 sub/sid/jti UUID、iat/exp、拒絕外部 jku/x5u 等額外 header。不接受外部 key lookup，不在 token 儲存 Email 或角色。金鑰由受信任部署配置提供，簽章私鑰須對應 activeKid 公鑰，最多 8 把驗證公鑰。輪替先部署新舊公鑰，再切換 activeKid，最後移除舊公鑰；未實作自動部署輪替。

每次驗證必須查詢 PostgreSQL 對應的未撤銷、未過期 Session 和 ACTIVE 帳號及合格 identity，不允許 positive cache。Refresh 旋轉後舊 sid 即刻失效；重設密碼/登出/replay 撤銷亦生效。這是驗證當下的資料庫狀態，不保證已執行中的業務交易可中止；未來 ACL 必須另處理交易內授權。Refresh 新增 IP/hashed-token/global 限流，Redis 故障不放行。login/refresh 先完成原有 Session 交易後才簽發 JWT；若簽章或 DB 查詢失敗可能留下未交付 Session，絕不回傳不完整 token pair，後續 session 管理/清理需處理。不開放 HTTP 路由或正式金鑰，不部署。

本 Draft 先用 read-only GitHub Actions 取得 Registry 產生的精確 lockfile 差異、驗證真實 disposable PostgreSQL。後續提交 manifest/lockfile，移除暫時 workflow，整合 Docker 與正式 CI，再驗收合併。
