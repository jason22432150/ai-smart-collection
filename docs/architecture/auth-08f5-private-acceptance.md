# AUTH-08f5 — 私人部署整合驗收（唯讀）

本階段不啟動或停止容器、不部署、不執行 migration、不修改 DNS、不簽署 App。使用既有 AUTH-08f1 固定 local Docker socket、Compose project、設定檔權限檢查，以及 AUTH-08f2 網路及匿名 HTTPS 探測。

在已經由管理者啟動正式服務的 Linux 主機、已審查的 checkout 執行：

```sh
node scripts/private-acceptance.mjs
node scripts/private-acceptance.mjs --live
```

第一個命令驗證 .env.private、Compose config --quiet、七個服務的狀態（postgres/redis/api/web 健康、migrate 與 api-runtime-provision 已退出且 exit 0、gateway 正在執行）、唯一容器與固定 project、僅 gateway 可公開指定的 TCP 80/443、API/Web/Gateway 的公開模式及來源設定是否相符、路由與 DNS。Gateway 本身未定義 healthcheck，因此只檢查 running。第二個命令額外向設定中的 HTTPS API/Web 發送四個固定匿名 GET，不帶憑證、不跟隨 redirect、維持 TLS 驗證；只證明執行主機所觀察的契約。兩者均不執行 Docker exec、不讀取容器 log、不使用 Docker 遠端 context。

JSON 報告含檢查模式、emailDelivery（smtp／manual）及布林結果；不輸出實際網域、IP、container ID、帳密、Token 或錯誤原文。API 與 Web 的郵件模式必須與設定一致。容器 inspect 只請求列出的非敏感環境變數；不比較秘密內容或驗證全部執行期設定。localChecksPassed 代表本機預檢；technicalChecksPassed 必須另外通過 --live。失敗時 exit 1。報告是非原子的當下快照，若服務或設定在檢查期間變動，請重新執行；不得視為持續監控。

productionAccepted 永遠為 false。外部網路、SMTP 或手動啟用（manualActivation）、選用 Google、簽署 Android（iOS 暫停）、實機分享、授權及收藏雙向同步、備份還原均需人工提供實際證據。Mobile 仍需使用 AUTH-08f4 的 production export-check 與實機檢查；伺服器匿名 API 探測不是手機連線驗收。

既有 Baseline CI 執行離線 fixture 測試，涵蓋 JSON/JSON lines、缺失／重複容器、不健康狀態、migration exit、異常 port、設定不一致、探測失敗及報告去識別。正式 Docker 主機上的整合驗收仍待執行。無新依賴、migration 或 workflow。
