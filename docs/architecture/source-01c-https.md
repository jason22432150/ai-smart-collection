# SOURCE-01c — 公開網頁 HTTPS 安全傳輸

內部 transport 模組，未連接任何 HTTP route、收藏流程、Worker 或 AI。必須由後續可信服務端完成 SOURCE-01b 授權、來源政策及權利判斷，才可調用。此模組不授予使用者權限，也不是完整 SSRF 安全邊界。

- 僅允許 Resolver 判定為 WEB 的 HTTPS 標準 port DNS 名稱；拒絕 IP literal、帳密、區域名稱、社群專屬候選路由、控制字元與反斜線。
- DNS 使用系統 lookup all；所有回傳地址均須通過保守 IPv4/IPv6 政策。拒絕 private、loopback、link-local、CGNAT、保留／文件／benchmark／multicast、IPv6 mapped、ULA、轉換或特殊網段。IPv6 僅接受 2000::/3 中未列入拒絕清單的地址。保守規則可能拒絕合法服務，禁止為此放寬至私人網路。
- 選擇單一已驗證地址（優先 IPv4），以 HTTPS lookup callback 固定地址、關閉 autoSelectFamily 與連線池；保留原 hostname/SNI、TLS 預設信任與憑證驗證。檢查回應 socket peer，無 fallback IP、無外部 proxy agent。
- GET 固定匿名 headers，無 Cookie、Authorization、Referer、任意自訂 header。重新導向至多 2 次、同源 HTTPS，每一跳重新驗證 target 和 DNS；跨域一律拒絕，未來如需允許必須另設來源與授權政策。
- 每次總期限 12 秒（含 DNS 及 redirect）、每 instance 同時 4 個請求；系統 DNS lookup 已啟動時無法保證被取消，逾期結果不會再發出 HTTP。回應最多 1 MiB、header 上限 16 KiB，只接受 200 與 HTML/XHTML/plain text，拒絕壓縮、超限、不完整回應及非文字內容。沒有下載附件、執行 JS 或持久化。
- 固定錯誤代碼，不傳出底層 DNS/TLS/HTTP 例外；成功 body 及 finalUrl 是內部可能敏感資料，不得直接記錄或回傳給未授權使用者。

DNS/地址分類不能防止主機特殊路由、透明代理或所有未來特殊用途地址變更。正式啟用前必須建立獨立 Worker egress 防火牆／網路隔離（拒絕 LAN、主機、metadata、Docker 網段），補實際受控 TLS/DNS/timeout 測試、授權與來源權利檢查、全域工作配額。現階段只有離線注入 DNS/HTTPS fixtures，沒有真實外網擷取或部署。

沿用既有 Baseline CI 獨立 step，不改 package.json / lockfile，以免純後端測試新增觸發 Native QA。無新依賴、migration、API、workflow 或原生變更。
