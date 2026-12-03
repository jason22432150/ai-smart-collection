# AUTH-08e3 — 災難復原隔離演練與安全更新手冊

## 災難復原原則

備份時間點後的密碼變更、帳號停權、連結解除、邀請撤銷與資料刪除可能不在舊備份內。不可把舊 PostgreSQL 直接接上正在執行的 API。現階段只提供隔離演練，不提供自動正式 restore、切換資料卷、批次核准或自動回滾。

部署完成後可用以下指令（目前不需執行）：

```sh
node scripts/private-backup.mjs recovery-drill "/實際備份目錄"
```

作用：驗證備份，還原至無網路、無公開 port、無主機掛載的全新暫時 PostgreSQL 容器。再次驗證隔離容器標籤後，執行單一交易：
- 將所有非 SUSPENDED 帳號改為 SUSPENDED 並新增 ADMISSION_SUSPENDED 稽核；保留原帳號 status、帳號 ID 與身分連結。
- 撤銷所有尚未撤銷 Session，保留 Session 歷史；撤銷未兌換且未撤銷邀請，保留邀請歷史。
- 將未使用一次性 Token 標為已使用；清除待發郵件、OAuth 嘗試（含回呼密文）、邀請郵件驗證、重新驗證 grant 及 Email 連結 challenge。僅清除還原副本中的暫時授權資料，不觸及來源備份或正式 DB。
- 確認所有九類授權風險計數皆為零，確認帳號、身分、收藏、請求 ledger、Session、邀請筆數不變，既有 owner / audit constraints 保留且新增稽核數量符合。
- 輸出純計數報告，最後移除本次臨時容器與其匿名資料卷。沒有輸出可直接上線的還原 DB。

這不是完整的災難復原。若未來必須使用舊備份，先停止對外入口與所有寫入，保留目前可取得的資料與備份；在獨立環境比對最後可信的帳號、身分連結、停權、刪除及撤銷紀錄。所有帳號保持停權，逐一以獨立可信方式重新確認身分與最新憑證；不能只因舊密碼正確便重新核准。若無可靠歷史，保持封鎖；目前不提供離線憑證修復工具。輪換 JWT 簽署、OAuth state、mail encryption、Redis rate key 等秘密；依實際外洩或復原需要輪換 DB、Redis、SMTP、Google client credentials，重新發放邀請並要求新登入。不要將真實秘密放進 Git。Caddy/環境設定獨立加密備份，與 DB backup 分離。資料回溯可能造成收藏或帳號狀態損失，須人工驗收且獲明確核准後才允許切換。Redis 現有用途為限流，不恢復舊限流狀態；不得將來自未驗證的 archive 接入正式網路。

## 安全更新手冊（非自動執行）

1. 確認目標 Git commit 已完成必要 CI、閱讀 migration 與相容性變更，記錄目前 commit、image 與設定（不印秘密）。
2. 建立新的資料庫備份並 verify、drill 或 recovery-drill；保留獨立離線副本並確認可復原。若失敗停止更新。
3. 在獨立測試主機或專案驗證目標版本的 Compose、migration 與登入／收藏。不要在正式資料卷試跑。
4. 核准維護窗口後停止外部流量及寫入；再建立最後一次一致性備份。按部署所選三層 Compose 組合執行已審查的升級；不要使用 down --volumes、volume prune 或自動降級 schema。
5. 檢查 migration 完成、API/Web 健康、私人准入、登入及收藏讀寫，通過後才重新開放。保留舊版本 image 與設定，失敗時維持維護模式。
6. 只有證實新 schema 與舊程式相容才可回退程式版本；資料庫回復屬獨立災難復原作業，需要人工核准，不能把舊備份當作無條件 rollback。

CI 使用 disposable Compose DB 建立全部九類授權風險 fixture，備份、一般 restore、recovery-drill、來源筆數與 checksum 比對及篡改拒絕。沒有新 workflow、依賴或 migration。尚未驗證實際災難主機、跨主機還原、金鑰保管、實際更新及正式 cutover；不會執行真實環境的破壞性操作。
