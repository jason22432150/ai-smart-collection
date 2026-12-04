# SOURCE-04b2b — 離線政策審查租約

Migration 030 延伸既有 capture intent，增加 POLICY_REVIEW、POLICY_DENIED、CANCELLED 狀態與 lease_id / lease_until 一致性約束。只有 AWAITING_POLICY 可被領取；沒有 READY、RUNNING、成功擷取或儲存狀態。source_review_worker 專用 cluster role 預設 NOLOGIN，無直接 public table/column 權限、無角色成員關係與高權限旗標。僅允許兩個受限 SECURITY DEFINER 函式，固定 search_path、session_user 檢查、撤銷 PUBLIC EXECUTE。API 不能領取任務，維護角色不能領取，Worker 不能入列或清除快照。沒有正式 Worker 密碼、Compose service、程序 loop 或網路權限。

claim_source_review() 使用與入列共用的非阻塞 transaction advisory lock，最多清理 100 筆逾期租約與 100 筆過期任務，依建立順序選擇未過期的等待意圖。鎖定帳號、Session、收藏與 restore guard，重新驗證 active/approved、身分資格、Session 未撤銷且未過期、交付確認、所有權、URL 雜湊與原意圖期限。只回傳 job UUID、隨機 lease UUID、最長 30 秒且不得超過原意圖期限的 lease_until。無原始 URL、Token、正文、權利證據或網路授權。無工作／競爭忙碌／選中失效意圖均可能回傳空；不得解讀為所有任務完成。失效意圖取消；租約逾期不重新派送。不同 request ID 的同一收藏仍可有多筆意圖。

check_source_review(job,lease,finish) 每次使用相同鎖與 live recheck，僅回傳 boolean；錯誤租約、撤銷、過期、終態重送都不可取得權限。唯一結束操作為 POLICY_DENIED；不提供批准路徑。JavaScript client 使用短交易、lock/statement timeout，commit 不確定時棄置連線；不自行重試。租約不是獨立身分憑證，也不構成跨交易外部 I/O 的原子授權。全域 lock 會限制 throughput；cleanup 及 FK cascade 可能競爭，timeout/rollback 保守拒絕。未加入自動排程清除、續租、真正的擷取工作、全域活躍執行配額或跨程序來源權利審核。現有 API enqueue 對同 request ID 回傳原任務狀態及期限，但仍須重新驗證 Session；不可透過重送續租。

兩套還原工具同步強化：snapshot-backup-restore.sh 隔離輸出前關閉 guard、清除快照與全部 source_capture_jobs（包括 lease）；private-backup.mjs recovery-drill 在既有帳號/Session 安全復原交易內關閉 guard、清除來源任務與快照，附上來源復原前後數量。guard-aware 舊備份若無 queue 可相容；若含來源資料表但缺少有效 guard，private recovery-drill 拒絕。普通 drill 仍是隔離且銷毀容器的唯讀還原驗證，不會輸出可部署資料庫。原始備份仍保留敏感資料；非實體抹除、非正式資料庫復原或權利重開機制。

CI 於 disposable private Compose 暫時設定專用 Worker 密碼，以實際登入驗證禁止直接表操作、並行 claim 不重複、錯誤 lease、終態 replay、領取後撤銷 Session、逾期 lease 不重派與 migration repeatability；管理者檢查狀態並關閉測試登入。兩套隔離復原測試 seed 既有 lease 並確認清除，來源不變。未測試正式伺服器、多主機長期 Worker、外網擷取或來源權利核准。iOS 維持暫停。
