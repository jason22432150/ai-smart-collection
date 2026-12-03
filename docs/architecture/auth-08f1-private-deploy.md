# AUTH-08f1 — 正式部署統一入口

適用 Node 22 與 Linux 本機 Docker Unix socket (/var/run/docker.sock)。固定 ai-smart-collection-private 專案、根目錄 .env.private、三層已驗收 Compose 檔。拒絕不明變數、重複 key、preview/demo、任意 Caddyfile 與 port 覆寫；不繼承外部 Compose/Docker context。Docker CLI、主機及 HOME 設定仍屬可信範圍。Docker Desktop/rootless/遠端 socket 尚未驗證。以下為未來部署指令，目前不用執行：

| 指令 | 作用 |
|---|---|
| node scripts/private-deploy.mjs init | 以 0600 獨占建立 .env.private，產生獨立 DB、Redis、JWT、rate、mail secrets，不覆寫既有檔案、不印秘密 |
| node scripts/private-deploy.mjs check | 驗證 env 格式、正式設定及 Compose config --quiet，不啟動服務 |
| node scripts/private-deploy.mjs status | 查詢容器狀態 |
| node scripts/private-deploy.mjs start | 建置並啟動三層 Compose、等待容器健康；可能執行 migration、重建容器及 ACME，不是升級工具 |
| node scripts/private-deploy.mjs stop | 停止 Gateway/Web/API，保留 DB、Redis 與資料卷 |

init 後編輯 .env.private，填兩個不同真實 HTTPS DNS origin、SMTP 資料（587 STARTTLS 或 465 implicit TLS）。Google 可先停用；啟用時解除六個 profile 變數的註解並填正確資料。採嚴格單行 KEY=value 字元集合（英數及 _ @ . + : / = , ! % ~ ^ -），不支援空格、引號、反斜線、美元符號或多行；若郵件密碼不符，請使用相容的應用程式密碼。不要貼出真實設定。範例網域拒絕啟動。

預設 127.0.0.1:80/443；公開綁定需要設定 PRIVATE_GATEWAY_BIND=0.0.0.0 並明確使用 start --allow-public。現在不應開放，先確認 ingress 172.30.239.0/28 與 LAN/VPN 不重疊、DNS、80/443、防火牆、ACME、TLS、SMTP。check 不驗證這些實際連線，容器健康不等於正式 HTTPS 或登入可用。start 不會自動執行備份，不可當作無風險更新命令；既有部署遵循 AUTH-08e3 更新手冊。CLI 不提供 down、prune、volume 刪除、正式 restore 或自動升級。錯誤只輸出一般錯誤碼，詳細 Docker 診斷由管理者在本機查閱。

本輪 CI 測試設定產生、固定 Compose 參數、拒絕外部覆寫、權限、覆寫保護及公開 bind 確認；實際三層 Compose 啟動仍使用既有隔離 CI。尚未直接執行正式啟動、網路檢查、真實憑證或實機驗收。既有管理員及備份 CLI 尚未統一 local socket 限制，操作時應確認同一個本機 Docker。

網路及 HTTPS 實際主機檢查請參考 [AUTH-08f2](auth-08f2-private-network.md)。
