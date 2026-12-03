# SOURCE-02b — 內部網頁擷取協調器

本階段將單次 ARTICLE grant、PUBLIC_WEB HTTPS transport、UTF-8 article parser 串接成可注入測試的內部服務。沒有 HTTP route、真實 worker、排程、AI 或資料庫寫入。必須明確注入可信的 transport 及 rightsPolicy；不提供預設允許的權利政策，不採信 request URL 或權利宣告。只允許 ARTICLE grant，依服務端 bookmark canonical_url 取得目標。grant 消耗後保留內部 recheck closure，重新驗證 JWT、Session、帳號資格、URL 雜湊及原 grant 期限；既有 consume 回傳契約不變。

每跳在 DNS 前後驗證 live authorization 及來源讀取政策，重新導向需同源且逐 URL 確認權利。結果釋出前與解析後再次檢查。權利 callback 必須明確回 true 才允許短暫讀取，不代表有永久保存／分享／AI 使用權。結果保留 UNKNOWN rightsStatus、來源未驗證、PARTIAL/NONE coverage 及原始 Buffer SHA256；不回傳原始 HTML/URL，沒有快照或永久保存。錯誤回固定分類，不泄漏底層細節。單次授權失敗不恢復。

傳輸保留單一可選 charset（UTF-8/UTF8，含雙引號形式），拒絕不支援、重複或額外參數；解析器仍檢查 UTF-8 位元組及 HTML metadata charset。保守規則可能拒絕合法網頁。

離線 fixtures 使用實際 grant/transport/parser 程式配合假的 JWT、DB、DNS、HTTPS；不連外。測試拒絕、成功、重播、DNS 期間撤銷或 URL 變更、redirect 權利拒絕、charset 與結果釋出前撤銷。

剩餘安全邊界：真實 JWT/PostgreSQL/TLS/DNS 整合、部署 egress 隔離、持久 consent 與來源權利政策、解析程序 CPU/記憶體隔離、服務級配額、政策 callback 期限與取消、撤銷與 I/O 間非原子競態。不得把此內部協調器當作正式可用的網頁擷取服務；SOURCE-03 快照須另行建立保存權利與 ACL。iOS 暫停，沒有原生修改、相依變更或新 workflow。
