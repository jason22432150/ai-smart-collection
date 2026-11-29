# AUTH-02e4 — 離線弱密碼檢查

- 保留 15–128 Unicode code points、最多 512 bytes、拒絕 NUL 與未配對 surrogate 的既有格式政策。新設定密碼另查封鎖清單、簡單重複、序列、常見根字及數字裝飾、完整帳號名稱/Email/local-part。僅用 NFKC、trim、lowercase 進行拒絕比對；實際 Argon2id hashing/verification 保留原字串，不做正規化或截斷。
- 封鎖資料來源：[SecLists NCSC 100k common passwords](https://github.com/danielmiessler/SecLists/blob/ba0ab4140247b1a1d31bd829053fe70df2d40bbd/Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt)，blob 38eb37702244f55fda75cab281eb2145cd7685b6。從該檔過濾至少 15 code points 的原始項目，NFKC、trim、lowercase 後去重排序，共 329 筆；以衍生精簡清單入庫，保留 SecLists repository MIT notice（docs/third-party/SecLists-LICENSE.txt）。沒有下載或傳出任何使用者密碼。
- 註冊、帳號啟用、密碼重設共用新密碼政策；帳號名稱/Email 相關檢查在交易鎖內使用現行欄位。被拒絕的重設或啟用不得消耗 Token；既有登入僅檢查格式、驗證原 hash，不因更新清單而鎖定既有帳號。
- 此清單不是完整外洩密碼資料庫或 entropy estimator。無網路查詢、不要求固定大小寫/數字/特殊字元組合、不以包含任一普通單字為由拒絕整句密碼。正式公開前應擴充與定期維護資料、評估更完整離線 breach corpus、顯示可理解的拒絕原因且避免帳號列舉。尚未提供公開 HTTP 路由。
- CI unit tests 驗證清單、Unicode、重複、序列、帳號相似與強 passphrase；PostgreSQL integration 驗證三條新密碼路徑、Token 不消耗及 legacy credential 相容性。
