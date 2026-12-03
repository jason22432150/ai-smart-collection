# AUTH-08f3 — Mobile 私人正式模式

新增編譯期公開設定（不是秘密），仍沿用 React Native + Expo、固定 HTTPS API、SecureStore、SQLite、既有原生分享及帳號同步。正式模式使用 EXPO_PUBLIC_AUTH_MODE=private、EXPO_PUBLIC_PRIVATE_API_ORIGIN（canonical HTTPS DNS origin，禁止尾斜線、自訂 port、IP、placeholder）、EXPO_PUBLIC_PRIVATE_GOOGLE=true/false，與原預覽變數不得混用。缺漏或錯誤配置選 invalid，首頁與分享都不回退 Demo；getRuntime 拒絕建立 client。無設定仍維持開發用 Demo，既有 preview 不變。Google=false 隱藏相關登入及連結 UI；若正式部署停用 Google，不能依賴 Google-only 帳號登入。Native Google 是否啟用須與正式 API 一致。

正式 SecureStore 使用 native-private-session-v1，SQLite 使用 smart-collection-private-accounts.db；舊測試與 Demo 不遷移、不刪除。既有 session origin 與 owner 檢查持續適用。此階段沒有 App 簽署、EAS 雲端建置、發布或真機測試；不能將預設 Demo QA APK 當作正式版本。正式 App 的建置需設定上述三個變數，並且不設定 EXPO_PUBLIC_AUTH_PREVIEW_ORIGIN。設定中的網址會存在 bundle，絕不能放 SMTP/Google client secret、JWT key 或 token。iOS 私人分發與簽署由後續實機驗收決定。CI 驗證配置矩陣、既有 client/session 測試、TypeScript、原生編譯；尚需以實際正式 HTTPS API 測試雙平台登入、分享、離線重啟及同步，Google/SMTP 亦需真實服務。沒有新 dependencies、schema 或 workflows。
