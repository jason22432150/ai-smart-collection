# AUTH-02e2 — Redis Client / SMTP transport adapters (Draft)

僅內部基礎元件，不增加 HTTP 路由、不寄送真實郵件、不啟用正式登入。

- 目標固定 @redis/client 6.4.0 與 nodemailer 10.6.1。此環境無法存取 npm Registry，暫由 Draft PR 的 read-only GitHub Actions 使用 npm 產生精確 lockfile 差異。完成後須將 manifest/lockfile 提交、移除暫時 workflow、整合正式 CI 與 Docker COPY；不能在目前狀態合併。
- Redis 禁止離線佇列、命令逾時 2s、連線逾時 3s、有界佇列、斷線 fail closed；預設要求 rediss，僅受信任隔離網路得明確設定 allowPlaintext。部署層需自行重建故障連線與健康監控，不能 fallback 至不限流。
- SMTP 僅允許設定好的 DNS host 與 465 implicit TLS / 587 mandatory STARTTLS，TLS 1.2+ 驗證伺服器憑證；必須認證。禁止外部附件、URL、任意郵件內容、debug、回傳原始錯誤。僅接受驗證／重設的內部 token envelope。
- 郵件採純文字碼，不自動點擊連結，不把 token 放進 URL、日誌、HTTP response 或 CI artifacts。SMTP acceptance 不代表送達，超時或中斷亦不代表未送達；不盲目重試。
- 下一步加入非同步寄信編排、防帳號列舉、密碼封鎖清單、正式配置與 HTTP 限流。真實 SMTP 憑證僅在部署時透過安全環境配置，不提交 Git。
