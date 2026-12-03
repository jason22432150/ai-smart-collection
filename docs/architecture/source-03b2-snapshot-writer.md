# SOURCE-03b2 — 內部交易式快照寫入

僅建立未接線的 createWebArticleSnapshotWriter factory，延續一次性 ARTICLE grant、真實擷取、獨立保存政策及 draft 驗證。不可由 HTTP/queue 傳入 draft、proof、writer 或政策。既有 transient 與 draft factory 契約保持不變。消耗 grant 的內部 proof 增加原授權期限；對外 consume decision 不變。

寫入前重新驗證 live grant；同一 PostgreSQL transaction 中以 owner/bookmark/canonical URL/session/grant deadline/retention 重新驗證 ACTIVE APPROVED 及 identity eligibility，並鎖定 user、session、bookmark。必須注入可信 transactionRightsPolicy，使用同一 transaction 查核並鎖定權利紀錄，不做網路 I/O 或使用另一個 pool。權利 status、basis、reference 必須一致，新的期限只可縮短，不可延長。每次寫入使用參數化 SQL。相同 owner/bookmark/hash/parser version 以 ON CONFLICT DO NOTHING 去重；只接受仍有效且相同權利、來源、期限未超過當前授權的舊快照，不更新期限、不跨帳號去重、不復活逾期資料。其他衝突拒絕並 rollback。返回 ID 與 CREATED/UNCHANGED，不回傳本文、token 或新的保存/AI 授權。

目前測試使用真實 grant/transport/parser 與假 transaction client 驗證 SQL 參數、拒絕、rollback、重複、縮短期限及最小 receipt；既有 PostgreSQL schema CI 仍執行。尚未驗證 writer 對真實 PostgreSQL 的 SQL、併發鎖與 commit 不確定性，尚無正式持久權利紀錄及 policy。權利撤銷與 identity 變更的完整鎖協議、交易 timeout、到期清除、備份還原、配額、ACL 與真實 DB 整合必須完成才能啟用。DB transaction 不保證外部權利狀態與提交絕對原子。不得作為正式服務接線；無新 HTTP route、排程、AI 或 iOS 改動。
