# AUTH-02e2 — Redis Client / SMTP transport adapters

內部基礎元件，不增加 HTTP 路由、不寄送真實郵件、不啟用正式登入。

- 固定 @redis/client 6.4.0 與 nodemailer 10.6.1。從 CI 46225808011 實際 npm 產生的 lockfile 差異提交 manifest/lockfile；以正式 npm ci、Docker build 與整合測試驗證。
- Redis 禁止離線佇列、命令逾時 2s、連線逾時 3s、有界佇列、斷線 fail closed；預設要求 rediss，僅受信任隔離網路得明確設定 allowPlaintext。部署層需自行重建故障連線與健康監控，不能 fallback 至不限流。
- SMTP 預設 465 implicit TLS / 587 mandatory STARTTLS；其他 port 必須明確指定 implicit 或 starttls，無 plaintext 模式。TLS 1.2+ 驗證伺服器憑證；必須認證。僅允許設定好的 DNS host、固定模板與單一收件人，禁止外部附件、URL、任意郵件內容、debug、回傳原始錯誤。
- 連線、SMTP greeting 及 socket inactivity 分別設 5s、5s、10s timeout，每程序最多四個進行中寄信。移除未經證實的 sendMail signal 選項；目前不宣稱具備 15s 硬性總逾時，後續郵件 worker 必須處理 deadline 與不確定投遞結果，避免重複寄送。
- 郵件採純文字碼，不自動點擊連結，不把 token 放進 URL、日誌、HTTP response 或 CI artifacts。SMTP acceptance 不代表送達，超時或中斷亦不代表未送達；不盲目重試。
- CI SMTP fixture 採 127.0.0.1 + OS 配發高位 port，不使用 root 或調整 Runner 系統權限；測試可信憑證、不受信憑證、禁止 plaintext fallback、模板及輸入。Redis 使用 disposable service container。全部憑證與帳密為 CI 臨時測試資料。
- 後續加入非同步寄信編排、防帳號列舉、密碼封鎖清單、正式配置與 HTTP 限流。真實 SMTP 憑證僅在部署時透過安全環境配置，不提交 Git。

- SMTP fixture 驗收依 MIME Content-Transfer-Encoding 解碼 UTF-8 純文字（Base64 / Quoted-Printable / 7bit / 8bit），核對唯一完整 Token、用途、期限及安全提示，而非直接比對傳輸編碼文字。此解析器僅限測試 fixture，不用於正式入站郵件。
