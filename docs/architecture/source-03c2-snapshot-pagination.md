# SOURCE-03c2 — 私人快照版本列表

新增內部 createPrivateSnapshotLister，沿用真實 JWT、account-first lock、live Session、ACTIVE/APPROVED 與 identity eligibility。以本人 bookmark 為範圍；不存在或他人 bookmark 統一拒絕。每頁預設 20 筆、最多 50 筆；依 captured_at DESC,id DESC 排序。after 是上一頁最後一筆已授權 snapshot ID，必須重新確認本人 bookmark、未過期與讀取權利，使用 PostgreSQL 原始 timestamp text 作為 keyset，避免 JS Date 毫秒精度導致漏列或重複。不存在、過期、跨收藏或失去權利的游標拒絕，客戶端須由第一頁重新開始。

逐筆使用同一 transaction 的可信 transactionReadPolicy；明確 READ_DENIED 才略過，其他錯誤、非預期回傳、失效的 READ_APPROVED 或不匹配的權利 reference/basis 均拒絕整頁。取得額外一筆已授權資料才回傳 nextCursor；不使用未授權資料作游標、不回傳總筆數。查詢最多 101 筆候選並檢查最多 100 筆（另可檢查游標）；若無法在預算內確認下一頁或尾頁，fail closed。此限制可能使大量被拒絕版本的收藏暫時無法翻頁，未來需權利感知索引與配額。此為動態 keyset 而非跨頁固定 snapshot；資料新增、刪除、權利變化可影響後續結果。

只回傳 ID、擷取方式、parser version、擷取與保存期限、coverage、contentTrust、truncated；無本文、標題、來源 URL、hash、權利 reference、帳號或 Session。交易釋出前重新檢查有效期與帳號，分享及 AI 旗標固定 false。政策 callback 必須只讀、使用同一 client 鎖定權利記錄且不連外；SQL timeout 不等同整個請求的 deadline。此功能未接正式 HTTP 或 Docker startup。

Disposable PostgreSQL CI 加入微秒與相同時間排序、拒讀資料略過、游標 ACL、無效輸入、空頁、過期與掃描上限測試。正式持久權利 provider、撤銷鎖協議、到期清理、備份還原、配額、完整 cancellation 與交付競態仍待完成。iOS 暫停。
