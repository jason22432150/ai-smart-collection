# AUTH-08d — 私人正式環境管理員操作

僅供有 Docker 主機管理權限的人員使用，不提供公網 Admin API、獨立管理員帳密或開放註冊。正式部署仍未完成，以下指令為部署後的操作手冊，不必現在執行。從 repository 根目錄執行，預設固定 ai-smart-collection-private 專案與 .env.private；自訂 Compose project 的管理者須使用相同 project 名稱手動 exec。CLI 本身仍保留舊開發測試入口；正式 wrapper 強制驗證 private runtime 與 DB URL，使用一次性管理容器，不啟動相依服務、不修改 Compose、不執行 migration，也不會回退到 Demo。

| 指令（前綴 bash scripts/private-operator.sh） | 目的與效果 |
|---|---|
| help | 查看可用命令，不修改資料 |
| invite MANUAL friend@example.com 900 | [免 SMTP 模式](auth-08f1-private-deploy.md#manual)專用，僅此次回傳啟用連結，預設 15 分鐘，允許 60–3600 秒；Email 僅是登入識別碼 |
| invite EMAIL friend@example.com 86400 | 產生綁定信箱的單次邀請，24 小時失效，stdout 僅此次回傳秘密 |
| invite GOOGLE friend@example.com 86400 | Google 邀請，正式 Google 未啟用時拒絕 |
| invitations 50 | 查看邀請狀態，不含秘密／hash |
| revoke-invite UUID | 撤銷尚未使用的邀請，不刪帳號 |
| users 50 | 查詢帳號與准入狀態 |
| user UUID | 查詢指定帳號、Email、已連結方式與有效裝置數量；不回傳 Token |
| revoke-sessions UUID | 撤銷當下所有未撤銷 Session，維持帳號准入狀態與收藏；允許重新登入 |
| suspend UUID | 停權並撤銷 Session；保留收藏 |
| approve UUID | 核准或恢復符合資格的帳號，舊 Session 不恢復 |
 
UUID 請取自 users / invitations 輸出，不要把真實 Email、邀請碼、輸出貼到公開 Issue 或聊天。EMAIL／GOOGLE 邀請 TTL 60 秒至 7 天，預設 24 小時。list 回傳 nextCursor 時可接續 `users 50 UUID` 或 `invitations 50 UUID`。退出碼 0 成功、2 拒絕、1 暫時不可用。停權與核准皆保留既有帳號鎖及稽核機制；新增 revoke-sessions 使用相同帳號鎖，交易中撤銷並新增 OPERATOR_SESSIONS_REVOKED 事件（有實際更新才記錄），不寫入秘密。Migration 022 只擴充稽核 CHECK constraint，不刪資料、不修改歷史 migration。需先完成 migration；沒有發生實際撤銷時回傳 0。撤銷數為 Session 資料列，不等於裝置數。

CI 在可丟棄的 PostgreSQL 與正式 private Compose 測試邀請、查詢、撤銷、停權／恢復與原收藏保留；正式 SMTP/Google、實機與備份仍未驗收。備份與還原操作下一階段；不要自行在正式環境執行 prune 或刪除 volumes。
