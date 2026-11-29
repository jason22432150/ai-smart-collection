# AUTH-02e1 — Redis 分散式限流（內部元件）

此階段不增加 npm 相依、不開放 HTTP API，不實作 SMTP。createAuthRateLimiter 接受 Redis EVAL 適配函數 (script, keys, args)，以單一 Lua script 針對 IP、subject、operation-global 與郵件重寄 cooldown 原子檢查及遞增。CI 使用現有一次性 Redis 容器的 redis-cli 驗證；正式 API 必須接入成熟 Redis client、連線逾時及 fail-closed HTTP 映射，不可在正式程式使用 shell。

## 預設政策（首次允許請求起算固定視窗）

| 操作 | IP | Subject | 全域 | 冷卻 |
|---|---|---|---|---|
| register | 8/h | 3/h | 120/min | 無 |
| verifyResend | 10/h | 3/h | 120/min | 60s |
| passwordForgot | 10/h | 3/h | 120/min | 60s |
| activate | 20/15min | 5/15min | 120/min | 無 |
| passwordReset | 20/15min | 5/15min | 120/min | 無 |
| login | 40/15min | 10/15min | 180/min | 無 |

Subject 對註冊、重寄、忘記密碼及登入使用正規化 Email；啟用／重設使用 Token hash。所有識別字串均使用 HMAC-SHA256 + 私有金鑰，不在 Redis key 暴露 Email/IP。IP 由可信伺服器連線資訊取得，禁止直接信任使用者提交 X-Forwarded-For；IPv4-mapped IPv6 正規化至 IPv4，IPv6 聚合 /64。金鑰至少 32 bytes，各實例相同，不提交至 Git。操作範圍獨立，固定 TTL；拒絕不遞增任何計數或建立新 key，Redis 錯誤或不合理結果一律 fail closed。

## 安全界線

- 這是內部限流元件而非已啟用 HTTP 防護。公開路由必須在帳號查詢與 KDF 之前執行，不能根據是否有帳號採不同政策。
- Redis 並非永久安全紀錄；重啟、eviction 及金鑰輪替可能重設計數。正式部署需專用 namespace、合理 memory 上限、noeviction、受限 ACL、連線 timeout、監控及 HTTPS；固定視窗允許邊界 burst，subject 限制也可能被第三人消耗，需後續評估 CAPTCHA/風險控制、可信 proxy 與全域流量保護。
- 對郵件請求需統一 HTTP 回應並將寄信移出同步回應，避免 timing enumeration；本階段未實作郵件排程、SMTP、密碼封鎖清單。
- CI 測試只清理隨機 namespace 的測試 keys，不刪正式 Redis 資料。
