# M0 Demo API 啟動安全保護

## 原因

M0 的 `DEMO_BEARER_TOKEN` 僅對固定 Demo Owner 認證，並無實際個別帳號、ACL 或 OAuth。若拿來部署公開服務，即使 Token 很長，只要外洩，所有使用者都會共用同一份收藏資料。

## 強制規則

- API 啟動必須同時具備 `ALLOW_DEMO_AUTH=true` 和 `NODE_ENV=development`（或 CI 的 `test`）。預設與未知環境都拒絕啟動。
- `NODE_ENV=production` 一律拒絕啟用 Demo API，即使設置 `ALLOW_DEMO_AUTH=true`。
- Demo Token 仍須至少 20 字元且不得使用預設佔位值。
- Docker Compose 將 API 限制在主機 `127.0.0.1:3000`，並明確使用 `NODE_ENV=development`；是否啟用取決於本機 `.env` 的選項。
- 建置好的 Docker Image 預設 `NODE_ENV=production`，即使有人帶入 Demo Token，也不會不小心直接啟動這個單使用者模式。

## 本機使用

1. `cp .env.example .env`：複製不含私人密碼的設定範本供本機使用，不會更動 Git 儲存庫的範例。
2. 修改 `.env` 中的密碼、Demo Token，並將 `ALLOW_DEMO_AUTH=false` 改成 `true`：只在你控制的本機 PoC 明確啟用測試身份；**不能對外網提供公開服務**。
3. `docker compose --env-file .env -f infra/compose.yaml up -d --build`：建立容器並啟動本機資料庫與 API。API 會先執行啟動檢查，不符合規則便失敗關閉。
4. `npm run test:unit`：執行不需 Docker 的保護規則單元測試，不會接觸真實資料庫。

本改動**不是**正式多使用者登入功能。未來仍須實作 Email/Google/Apple OIDC、Session、ACL 與帳號切換後的 SQLite 資料隔離。
