# AUTH-08f1 — 正式部署統一入口

適用 Node 22 與 Linux 本機 Docker Unix socket (/var/run/docker.sock)。固定 ai-smart-collection-private 專案、根目錄 .env.private、三層已驗收 Compose 檔。拒絕不明變數、重複 key、preview/demo、任意 Caddyfile 與 port 覆寫；不繼承外部 Compose/Docker context。Docker CLI、主機及 HOME 設定仍屬可信範圍。Docker Desktop/rootless/遠端 socket 尚未驗證。以下為未來部署指令，目前不用執行：

| 指令 | 作用 |
|---|---|
| node scripts/private-deploy.mjs init | 以 0600 獨占建立 .env.private，產生獨立 DB、Redis、JWT、rate、mail secrets，不覆寫既有檔案、不印秘密 |
| node scripts/private-deploy.mjs init --manual | 同上，但免 SMTP，不產生 SMTP 欄位；僅限新安裝 |
| node scripts/private-deploy.mjs check | 驗證 env 格式、正式設定及 Compose config --quiet，不啟動服務 |
| node scripts/private-deploy.mjs status | 查詢容器狀態 |
| node scripts/private-deploy.mjs start | 建置並啟動三層 Compose、等待容器健康；可能執行 migration、重建容器及 ACME，不是升級工具 |
| node scripts/private-deploy.mjs stop | 停止 Gateway/Web/API，保留 DB、Redis 與資料卷 |

預設 SMTP 模式（未指定或 AUTH_PRIVATE_EMAIL_DELIVERY=smtp）：init 後編輯 .env.private，填兩個不同真實 HTTPS DNS origin、SMTP 資料（587 STARTTLS 或 465 implicit TLS）。Google 可先停用；啟用時解除六個 profile 變數的註解並填正確資料。採嚴格單行 KEY=value 字元集合（英數及 _ @ . + : / = , ! % ~ ^ -），不支援空格、引號、反斜線、美元符號或多行；若郵件密碼不符，請使用相容的應用程式密碼。不要貼出真實設定。範例網域拒絕啟動。

預設 127.0.0.1:80/443；公開綁定需要設定 PRIVATE_GATEWAY_BIND=0.0.0.0 並明確使用 start --allow-public。現在不應開放，先確認 ingress 172.30.239.0/28 與 LAN/VPN 不重疊、DNS、80/443、防火牆、ACME、TLS、SMTP（僅 smtp 模式）。check 不驗證這些實際連線，容器健康不等於正式 HTTPS 或登入可用。start 不會自動執行備份，不可當作無風險更新命令；既有部署遵循 AUTH-08e3 更新手冊。CLI 不提供 down、prune、volume 刪除、正式 restore 或自動升級。錯誤只輸出一般錯誤碼，詳細 Docker 診斷由管理者在本機查閱。

本輪 CI 測試設定產生、固定 Compose 參數、拒絕外部覆寫、權限、覆寫保護及公開 bind 確認；實際三層 Compose 啟動仍使用既有隔離 CI。尚未直接執行正式啟動、網路檢查、真實憑證或實機驗收。管理員 CLI 已固定本機 socket；備份 CLI 尚未統一 local socket 限制，操作時應確認同一個本機 Docker。

網路及 HTTPS 實際主機檢查請參考 [AUTH-08f2](auth-08f2-private-network.md)。

<a id="manual"></a>

## 免 SMTP：管理員親自交付啟用連結

適用於管理員能自行確認身分的小群組。不需郵件帳密或假 SMTP 服務。Email 僅是登入識別碼，未驗證信箱所有權；不提供寄信驗證、忘記密碼寄信或 Google 登入。先確認現有使用者不依賴這些功能，特別是只有 Google 登入的帳號。請用密碼管理器保存密碼。

手動帳號以已兌換的 MANUAL 邀請作為准入依據。可使用一般收藏、裝置管理及修改密碼；來源擷取、來源快照／分析查詢及依賴該授權的 AI 工作仍需已驗證的信箱或符合規則的 Google 帳號。

1. **全新安裝**執行 `node scripts/private-deploy.mjs init --manual`。**已有 .env.private** 不執行 init；先安全保存原設定和資料庫備份，依[安全更新手冊](auth-08e3-private-recovery.md)做還原演練及隔離驗證。保留原本 DB、Redis、簽章、rate 和 mail 金鑰，包含 `AUTH_PRIVATE_MAIL_KEY_B64`。不要重建資料卷或貼出金鑰。
2. 在權限 0600 的 `.env.private` 設定如下（既有項目請替換，不要重複新增）。移除全部 `AUTH_PRIVATE_SMTP_*`，包含主機、連接埠、模式、帳密和寄件者；不填範例值。移除 Google 的兩組 OAuth 參數。手動模式需明確指定；缺少 SMTP 設定不會自動降級。

   ```dotenv
   AUTH_PRIVATE_EMAIL_DELIVERY=manual
   AUTH_PRIVATE_GOOGLE=false
   ALLOW_DEMO_AUTH=false
   ```

3. 設定兩個不同的 HTTPS DNS 網域（`PRIVATE_API_ORIGIN`、`PRIVATE_WEB_ORIGIN`）。不可填 IP、http 或使用範例網域。區網可讓內部 DNS 將兩個網域解析至服務主機；仍需可達的 Gateway 與裝置信任的憑證。預設 loopback 不會讓其他裝置直接連入。此功能不修改 Caddy、DNS 或防火牆。
4. 在專案根目錄執行 `node scripts/private-deploy.mjs check`，確認 `emailDelivery` 是 `manual`。全新安裝在網路及憑證就緒後才執行 `node scripts/private-deploy.mjs start`；既有部署須先安排維護窗口，暫停流量和寫入，備份後才更新 API、Web 及管理工具。Compose 的 migrate 會套用 041，擴充邀請種類及期限限制。不要直接在正式資料庫手動改表。執行 `node scripts/private-acceptance.mjs --live` 確認 API 和 Web 模式一致，並確認網路及 HTTPS 檢查通過。這不會自動建立帳號。
5. 在可信主機執行 `bash scripts/private-operator.sh invite MANUAL friend@example.com 900`，將範例 Email 換成受邀人的登入識別碼。核對輸出 `activationUrl` 的 HTTPS 網域，確認對方身分後私下交付完整連結（含 # 後的內容）。預設 900 秒，可指定 60–3600 秒。不得把連結或輸出貼到公開位置、日誌或 Issue。洩漏時用 `bash scripts/private-operator.sh revoke-invite UUID` 撤銷尚未使用的邀請。
6. 受邀人用瀏覽器開啟，輸入相同 Email、使用者名稱（3–40 個英數字或底線）及自己設定的強密碼（15–128 個字元）。啟用後另行登入並驗證收藏讀寫。用測試帳號確認連結不可重用，過期、撤銷或 Email 不符時無法建立帳號。報告的 `manualActivation` 需人工驗證。

**切回 SMTP**：先撤銷未使用的手動邀請，保留帳號及邀請紀錄。將模式設為 `smtp`，恢復完整 SMTP 設定，按同一維護流程預檢、更新、驗證。手動帳號可繼續用密碼登入，切換不代表信箱已驗證，仍不能用郵件重設密碼或連結 Google。若升級失敗，保持維護狀態，確認相容性後才考慮回退，不要刪除資料卷或自動降版 schema。
