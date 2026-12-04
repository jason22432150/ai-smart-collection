# SOURCE-04b2d3e — Broker / Egress 私有 IPC

source-egress-broker.cjs 持有受限 source_fetch_worker pool 與 lease instance。Broker 領取真實任務，透過 source-egress-ipc.cjs 的一次性雙向私有 stream 進行驗證，最後取消租約。Egress 不接觸 DB credential、JWT、owner/session/bookmark/job/lease ID。只有該次 canonical URL、隨機 IPC session UUID、絕對期限、逐步授權目標與 boolean 決策經管道傳送。URL 仍屬敏感資料，禁止記錄。沒有 TCP/Unix socket listener、公開 endpoint、共用密碼、使用者可指定的 pipe 路徑或 Docker socket。

協定使用 UTF-8 NDJSON（每 frame 最多 4096 bytes，單次讀入 chunk 上限 8192 bytes，每方向最多 16 frame），精確欄位、session ID、單調序號、單一 in-flight read/write；拒絕錯誤 ID、序號、額外欄位、無效 URL、不同 origin、逾期、斷線及過長 frame。JSON.parse 採標準最後鍵值語義，不將原始 JSON 交給另一 parser。Broker 從自己的 lease 決定 canonical URL，不接受 peer 宣告 lease/actor。每 hop 三次 check、最多三個 hop、完成前另由 Broker 對最後目標重驗。第一 hop 必須精確等於 canonical URL，每 hop 三次 target 一致；任何拒絕立即結束。IPC 檢查是額外的協定邊界，不取代 source-https 本身的 DNS/TLS/redirect/IP/內容限制；Broker 無法憑 peer 訊息證明實際網路動作或轉址真實性。只有可信啟動端及預期版本的 Egress 程序可使用私有管道。隨機 session ID 與 sequence 防止混淆/重送，不是密碼學 peer authentication。

每輪最多一筆任務；IPC 截止時間為剩餘租約與 12 秒較短者。取消、錯誤、EOF、逾時使 session 失敗；DB 查詢和取消本身依既有 pool/SQL timeout，不能保證整體 wall clock 恰好 12 秒。結束後 Broker 對原租約嘗試 cancel，不續租、不重派；取消失敗或逾期回傳 REJECTED，未清除租約等待既有 expiry。成功 ACK 只表示該次驗證流程，並非 DB 成功終態。Egress 僅回傳 aggregate VALIDATED，不跨 IPC 傳送正文，不持久化，不授權 AI。Buffer best-effort 清零，不是實體記憶體抹除。Broker 最後回傳固定 receipt，networkEnabled=false、persistentStorageAuthorized=false、aiProcessingAuthorized=false。沒有真正的內容解析、文章保存或正式擷取成功狀態。

CI 測試真實 Node 子程序與 stdin/stdout 私有管道，空環境（不傳入憑證）及合成 transport；測試跨程序成功、撤銷、錯誤訊息、超長/無效 UTF-8/截斷 frame、提前完成與中止。另在 disposable private Compose 使用真實受限 PostgreSQL pool 與合成 transport/PassThrough 驗證領取、重驗、IPC 完成與取消。沒有真實對外請求。本輪不提供正式 launch supervisor、跨容器 pipe 安裝或公網 worker，未修改正式 Compose、防火牆或部署。後續需把此協定接入已驗證的 Docker Egress 隔離、由可信 launcher 控制 immutable policy 和 peer lifecycle，限制 IPC 入口並處理真正的狀態/內容保存與授權。iOS 暫停。
