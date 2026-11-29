# AUTH-02b：Email 密碼及註冊內部核心

此階段沒有新增 HTTP endpoint、Mailer 或發放 Session。禁止公開部署。

- 固定 node-argon2 0.44.0、Argon2id v19、64 MiB、3 iterations、parallelism 1、16-byte CSPRNG salt、32-byte hash。PHC 格式保留參數；目前只接受固定政策，升級時須增加明確允許版本及重新雜湊策略。
- 密碼 15–128 Unicode code points，最多 512 UTF-8 bytes，不截斷或正規化；不接受未配對 surrogate 或 NUL。未設強制字元組合。每程序同時最多兩次 KDF，超過回傳內部 busy；不是 HTTP 速率限制，後續仍須實作跨程序及 IP/帳號的限流。
- Email 支援常見 ASCII dot-atom + DNS domain（國際化域名使用 Punycode），大小寫統一；不移除 plus tag 或 dot。username 3–40 ASCII 英數或底線。後續可擴充 EAI/IDN，不將不同信箱擅自合併。
- 單交易建立 auth_users + EMAIL identity，唯一衝突回滾，不按 primary_email 自動連結 Google/Apple。
- 未知帳號使用有效 dummy PHC 執行 KDF；錯誤密碼、未驗證、鎖定、地址不一致一律拒絕。這不是經過量測的完整 HTTP timing 防列舉。
- 慢速 KDF 後重查目前 hash 與帳號狀態；未來發放 Session 須在同一交易重查，避免重設密碼競態。此階段不發放任何 Token。
- 修正 AUTH-02a 使用者先鎖、Token 後鎖的順序，並加入不同驗證 Token 並行消耗的 PostgreSQL 測試。
- 防止 pre-account takeover：後續公開驗證流程不能只憑驗證連結啟用他人預先指定的密碼；必須同時證明原密碼或由已驗證郵箱重新設定密碼。未驗證帳號需有可安全回收的流程，未完成前不得開放註冊。
- 密碼重設、撤銷 Session、郵件服務、速率限制、通用 HTTP 回應、ACL、登入 UI 仍未實作。

CI：既有 npm ci / Docker build 加上一次性 PostgreSQL 容器中的 tests/auth-email-password.integration.cjs，驗證真實 Argon2id、Salt、並發註冊、帳號隔離與拒絕分支。不應在正式資料庫執行。

依賴：Node 22 保留，從上游 v0.44.0 lockfile 選取直接依賴及其傳遞依賴；以 npm ci 與 Docker build 驗證。參考 https://github.com/ranisalt/node-argon2/tree/v0.44.0 與 https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html 。
