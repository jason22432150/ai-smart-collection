# 私人自架：Android、Web 與 API

限受邀使用者。以下分成準備與日後管理者操作，**準備階段不啟動服務**。不要用根目錄的 Demo 設定，也不要將主機的 `.env.private` 交給 App、Web、Git 或 CI。iOS 暫停，不需建置。來源擷取、AI、GPU 與額外防火牆設定都不是手動收藏的前提。

## 一、離線檢查與設定

在乾淨的 Linux 工作目錄、Node 22.18+ 與本機 Docker Engine、Compose v2 下操作。從專案根目錄執行：

```sh
npm ci --workspace @smart-collection/api --include-workspace-root --no-audit --no-fund
npm run build --workspace @smart-collection/api
node --test tests/private-deploy.test.mjs tests/private-deployment-preflight.test.cjs tests/auth-private-gateway.test.cjs
```

首次安裝套件需要網路。建置包含執行 `dist/main.js` 的負向測試：在空目錄、不傳入環境秘密時，private 必須拒絕啟動。這不是資料庫或登入成功的證明。正式環境使用下面的 Compose 入口，不直接讓 API 讀取主機管理者設定檔。

1. 僅新環境執行 `node scripts/private-deploy.mjs init`，建立權限 0600 的 `.env.private`，不覆寫現有設定。保管加密備份；不要重新產生既有資料庫的密碼。
2. 填入兩個不同的 HTTPS 來源（不含路徑）：`PRIVATE_API_ORIGIN` 給 Android、`PRIVATE_WEB_ORIGIN` 給瀏覽器。填妥 SMTP 寄件地址、帳密及 587/starttls 或 465/implicit。保留 `AUTH_PRIVATE_GOOGLE=false`、`ALLOW_DEMO_AUTH=false`、`PRIVATE_GATEWAY_BIND=127.0.0.1`。
3. 執行 `node scripts/private-deploy.mjs check`，只驗證設定與 Compose。預設 loopback **不能讓手機直接連入**。管理者須另行確認可達的私人入口、DNS、可信 TLS 憑證與續期、SMTP 及網段不衝突；僅改 DNS 不會讓 loopback 可達。未確認前停在此處。[網路檢查](architecture/auth-08f2-private-network.md)

## 二、日後經核准的新環境

以下動作會改變主機或資料，**不是準備步驟**。已存在的環境先看[備份](architecture/auth-08e1-private-backup.md)及[還原與升級](architecture/auth-08e3-private-recovery.md)。

- 新機才用 `node scripts/private-deploy.mjs start`。它會建置、啟動三層 Compose、初始化 PostgreSQL、執行 migration 並配置 API 受限角色，可能申請憑證。用 `node scripts/private-deploy.mjs status` 查看狀態。一次性遷移及角色設定程序應成功退出；失敗時勿刪除資料卷，勿改用管理員身分跑 API。
- 確定 Docker context 是同一台本機後，執行 `bash scripts/private-operator.sh invite EMAIL friend@example.com 86400`（換成受邀信箱）。一次性邀請只顯示一次，請私下交付，不貼到日誌。Web 在「使用私人邀請」輸入邀請與信箱，完成郵件驗證及設定密碼，再登入。[管理員手冊](architecture/auth-08d-private-operator.md)
- Android 依[建置手冊](../apps/mobile/SELFHOST-ANDROID.md)在獨立乾淨工作樹完成完整依賴安裝後執行 `node --experimental-strip-types apps/mobile/scripts/selfhost-android.mjs https://api.your-domain.net 1 false`。換成同一個 API 來源並遞增 versionCode。產物未簽署，須先由管理者本地簽署再安裝。
- 用同一受邀帳號從 Android 分享一個網址，確認同步後 Web 重新登入可見；反向從 Web 新增另一個網址，在 Android 重新整理。驗證相同網址重送不重複、另一受邀帳號看不到、離線後恢復網路會同步。若任一項失敗，不標記可交付。[正式驗收](architecture/auth-08f5-private-acceptance.md)
- 需中止入口時用 `node scripts/private-deploy.mjs stop`。只停止 Gateway、Web、API，保留 PostgreSQL、Redis 及資料；不會回復已完成的 migration。[部署限制](architecture/auth-08f1-private-deploy.md)
