# M0 — Deterministic API Docker Build

## 決策
- 使用已提交的根目錄 `package-lock.json` 作為唯一相依版本來源。
- 將 Docker build context 改成 Repository Root，讓 Dockerfile 可以讀取 Workspace Manifest + Lockfile。
- Build / Runtime 兩個階段都使用 `npm ci --workspace @smart-collection/api --include-workspace-root`；Runtime 再加 `--omit=dev`。
- 在 Runtime 使用 non-root `node` 使用者執行 NestJS。
- Root `.dockerignore` 排除 `.env`、Git、node_modules、dist 等內容。

## 驗證
1. `npm run check`：執行結構、安全、Docker 設定及單元測試；不修改環境。
2. `docker build -f apps/api/Dockerfile .`：以 Lockfile 建置 API Image；本機需要 Docker、可下載 npm 套件及基礎映像。
3. `docker compose --env-file .env -f infra/compose.yaml up --build -d`：建立並啟動 PostgreSQL/Redis/API；需要先設置本機 `.env`，勿用佔位密碼。
4. `node --test tests/api.integration.test.cjs`：對真實 NestJS + PostgreSQL 驗證新增、去重、登入守衛與查詢；需要 API 正常啟動、環境 Token 正確。

以上 2–4 由 GitHub Actions 執行驗證；API Docker Build 不代表 Android/iOS 原生分享已驗收。

## 安全
此 API 仍為 Demo Token PoC，不可對公網提供正式服務。
