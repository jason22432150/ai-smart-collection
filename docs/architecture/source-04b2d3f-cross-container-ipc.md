# SOURCE-04b2d3f — 跨容器 IPC 與啟動管理驗證

沿用 SOURCE-04b2d3d 的 disposable Docker namespace、隔離 HTTPS peer 與 nftables 規則。新增獨立 broker-validation image（只含 broker/lease/IPC 及固定合成 pool fixture，無 pg client 或真實憑證）；egress-validation image 新增 IPC 模組。Broker network=none，Egress 共用已套用防火牆的 anchor namespace；兩者不共享容器檔案系統或可互通的 IP 網路。執行程序 UID/GID 1000、cap-drop ALL、no-new-privileges、read-only rootfs、資源限制同前階段。沒有 Docker socket、API/JWT/DB secrets；Egress 只掛載臨時公開測試 CA。

CI 可信宿主端先建立固定映像與容器、確認 namespace 及規則，接著由 source-egress-docker-relay.cjs 檢查完整 container ID、created 狀態、非 root、非 privileged、TTY disabled、stdin open、log driver none、唯讀、cap-drop 與 network mode。以 docker start -a -i 啟動兩個程序，Node pipe 對接雙向 stdin/stdout；無公開 listener、任意 shell command 或共享 volume。兩端 protocol Docker log driver 設為 none；relay 不輸出 URL/協定 frame，僅固定測試結果。信任宿主 Docker daemon 與 CI launcher，不宣稱阻止可信宿主觀察內容或替換映像。Relay 最長等待 25 秒，既有 IPC 最長 12 秒；逾時或失敗退出，外層 shell trap 強制移除容器和暫存檔。檢查兩端容器 ExitCode、OOMKilled 與 Error，而非僅信任 Docker CLI 退出狀態。

測試三種情境：允許（真實 TLS 請求恰好一筆、Broker 四次 check 與一次取消）、第二次授權拒絕（零 HTTP 請求、租約取消）、Egress 收到 start 後斷線（零 HTTP 請求、租約取消）。隔離 peer 計數驗證實際 HTTP 請求數，所有情境前後比較 nftables table。這是合成 lease/DB pool 加上真實跨容器 pipe 與 TLS 的 CI 驗證；前一階段另有真實 PostgreSQL 與 IPC 合成傳輸測試。兩者尚未形成正式端到端 production pipeline。沒有將內容跨 IPC 傳回、沒有成功擷取終態、沒有持久化或 AI 授權。

未新增正式 Docker Compose worker、正式 DB 登入、任意來源、host/LAN 公網路由或 NAT 配置。不得把 CI relay 當作 production launcher 或向不可信人員開放 Docker API。正式啟動仍需固定映像及 policy 核驗、可信管理端權利來源、真實 Broker 隔離與受控部署、完成狀態及安全保存。iOS 暫停。
