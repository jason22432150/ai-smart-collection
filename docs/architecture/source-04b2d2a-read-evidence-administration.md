# SOURCE-04b2d2a — 來源讀取權利管理與任務取消

Migration 032 新增 source_rights_operator NOLOGIN 角色，禁止直接資料表/欄位權限、角色成員關係、高權限旗標及 public schema CREATE；僅授權 issue_source_read_evidence 與 revoke_source_read_evidence 兩個受限 SECURITY DEFINER 函式。固定 search_path、session_user 驗證及 PUBLIC EXECUTE 撤銷。API、維護、離線審查與 fetch 角色不得核發或撤銷；operator 不得入列、領取、審查、查詢來源權利或維護快照。DBA 與函式 owner 仍是可信高權限方，並非欄位級或跨租戶 RLS 保證。

source-read-evidence-admin.cjs 是內部服務組合工廠。可信服務端注入 authorizeMutation，需自行驗證真實權利文件、管理者身分及操作授權。沒有預設批准、HTTP route、CLI、正式密碼或容器 provisioning；使用者不得自行提交 approved。Adapter 驗證精確 HTTPS WEB URL、同源及必要欄位，SQL 參數只傳 SHA-256、UUID、操作、basis、opaque reference 與期限。函式信任受限 operator 帳號及摘要，不自行驗證 URL 字串、真實法律權利或人員身分；持有 operator 憑證者可直接呼叫函式。短交易與 timeout；commit 不確定時棄置連線。尚無獨立人員 audit ledger，證據 reference 與時戳不能替代完整稽核；尚未實作真正的可信 authorizer。

核發：取得與 queue 共用的 try-advisory transaction lock，鎖定 owner 並驗證 active/approved 身分、現有 canonical bookmark 與開啟 restore guard。原始來源必須先獲准；redirect 有效期限不得超過原始權利。最多 720 小時，完全相同且仍有效的資料回傳 UNCHANGED，拒絕延長、修改或重新核發過期/撤銷的同鍵證據。管理服務不持有真正執行權，也沒有向網路傳送資料。

撤銷：即使帳號已停權或 restore guard 已關閉，仍允許撤銷既有權利。取得相同鎖後，在同一交易內寫入不可逆撤銷時戳並取消相同 owner/canonical digest/operation 的 AWAITING_POLICY/POLICY_REVIEW 任務，清除 lease_id/lease_until。即使只撤銷單一 redirect 也保守取消該來源同操作的所有待執行任務；另一操作不受影響。重送回傳 ALREADY_REVOKED 並清除其後可能新建的同 scope inert intents。新入列仍可能保存 inert intent，不代表獲准；既有 evidence check 會拒絕被撤銷的 target。對已發出的外部 HTTP I/O 不能原子撤回；目前沒有外部 I/O 或正式 fetch lease。

CI 使用 disposable private Compose 的暫時獨立 SCRAM 帳號，測試真實 adapter、拒絕 caller flag/跨帳號/跨來源、原始證據缺失時拒絕 redirect、核發重送、拒絕更改期限及 reference、直接資料操作與角色提升拒絕、API/fetch 無法核發、撤銷後 lease 失效、不同 operation 隔離與撤銷重送。管理端驗證狀態及 migration 032 重跑，停用測試角色。未部署正式主機或修改 iOS。

下一階段 SOURCE-04b2d2b 將獨立設計可執行 fetch lease 與權利 recheck、取消和 fencing；離線 POLICY_REVIEW 不可當作正式執行權。SOURCE-04b2d3 處理 Egress 與受控 DNS/TLS/SSRF 整合，完成前保持 networkEnabled=false。
