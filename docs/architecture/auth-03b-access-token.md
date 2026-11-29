# AUTH-03b — Access Token

內部 JWT 服務，採 jose 6.2.18、ES256 / P-256、15 分鐘上限（不得超過 Session 剩餘效期）。只允許固定 issuer、單一 audience、typ at+jwt、指定 kid、固定簽章演算法；驗證 sub/sid/jti UUID、iat/exp、拒絕外部 jku/x5u 等額外 header。不接受外部 key lookup，不在 token 儲存 Email 或角色。金鑰由受信任部署配置提供，簽章私鑰須對應 activeKid 公鑰，最多 8 把驗證公鑰。輪替先部署新舊公鑰，再切換 activeKid，最後移除舊公鑰；未實作自動部署輪替。

每次驗證必須查詢 PostgreSQL 對應的未撤銷、未過期 Session 和 ACTIVE 帳號及合格 identity，不允許 positive cache。Refresh 旋轉後舊 sid 即刻失效；重設密碼/登出/replay 撤銷亦生效。這是驗證當下的資料庫狀態，不保證已執行中的業務交易可中止；未來 ACL 必須另處理交易內授權。Refresh 新增 IP/hashed-token/global 限流，Redis 故障不放行。AUTH-03c5a 改為 login/refresh 在同一 Session 交易內簽發 JWT，交易提交後才回傳完整 token pair；簽發失敗回滾。HTTP 交付或 COMMIT 回覆遺失仍有不確定性，另見 auth-03c5a-token-issuance.md。不開放 HTTP 路由或正式金鑰，不部署。

依 CI 46235485493 實際產生的 npm Registry lockfile 差異固定 jose 6.2.18，移除暫時 workflow，正式 CI 在 production-like API Docker image 中執行 JWT/Session 整合測試。
