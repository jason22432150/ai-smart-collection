# AUTH-08f2 — 部署主機網路診斷

部署主機使用 Node 22、Linux iproute2 的 ip -j、以及本機 Docker Unix socket。從專案根目錄執行下列指令（尚未部署時不必操作）。

```sh
node scripts/private-network-check.mjs
```

讀取已驗證的 .env.private，只解析設定內兩個 HTTPS host（使用系統 resolver，可能包含 /etc/hosts）、讀取 Docker IPAM 與 IPv4 路由表，檢查固定 ingress 172.30.239.0/28 是否重疊。已存在且名稱、Compose labels、內部 bridge 及 subnet 都符合的自家 ingress 與其精確 bridge 路由不視為衝突。其他 Docker subnet 或非預設路由重疊會列出 conflict；無法讀取 inventory 則拒絕報 ready。不更改網路、DNS、Docker 或防火牆，不掃描網路。

```sh
node scripts/private-network-check.mjs --live
```

在上述檢查外，從主機向已設定的兩個 HTTPS origin 的固定匿名路由送出 GET：API /api/v1/me 應 401、/health 應 404，Web / 應 200、/api/web/session 應 401 且 no-store。使用 Node 預設 TLS 信任及 hostname 驗證，不追蹤 redirect、不帶 cookie／Bearer／密碼、不讀取或輸出回應內容，不自動寄 SMTP 或呼叫 Google。每項連線設置 8 秒期限；系統 DNS 本身可能較慢。JSON ready 只代表此次指定檢查通過，非對外可用或正式發布許可；失敗結束碼 1。沒有自動啟動或公開服務。

限制：主機 DNS 可為 split-horizon，可能與手機或外部 DNS 不同；HTTPS 僅驗證主機實際選中的連線，不代表所有 A/AAAA、IPv6、NAT、防火牆、ACME 或公網可達性。路由檢查為當下 IPv4 主機與 Docker inventory，不涵蓋未連線 VPN 或其他主機，不檢查 80/443 可用性，仍需人工核對。預設 CA 信任受本機 Node 執行環境影響；不可設定不可信 CA 或關閉 TLS 驗證。SMTP、Google、實機、真正外部 DNS 與憑證尚未驗收。CI 使用注入的 fixture 驗證 CIDR、網路檢查、DNS 失敗、TLS 參數、精確路由及非預期回應拒絕；真實本機 CA/HTTPS 仍由既有 Compose integration 覆蓋，不接觸使用者真實網域。
