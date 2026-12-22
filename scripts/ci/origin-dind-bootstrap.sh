#!/bin/sh
# Origin CI 的 docker:*-dind 映像只有 Docker daemon，沒有 Node 與 bash。
# 這裡安裝 CI 腳本需要的工具，並放入固定版本的 Node 22（musl，對齊 Alpine dind）。
set -eu

NODE_VERSION="22.23.4"
NODE_DIST="node-v${NODE_VERSION}-linux-x64-musl"
NODE_SHA256="38355b952f0392b91703d38a0d9af84eb0ff77d69828ca4bc8cc3bc3af80a720"
PREFIX="/tmp/node-v${NODE_VERSION}"

if command -v apk >/dev/null 2>&1; then
  apk add --no-cache bash sudo nftables iproute2 openssl curl tar xz python3 coreutils
elif command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    bash sudo nftables iproute2 openssl curl tar xz-utils ca-certificates
fi

ready=0
i=0
while [ "$i" -lt 60 ]; do
  if docker info >/dev/null 2>&1; then
    ready=1
    break
  fi
  i=$((i + 1))
  sleep 1
done
test "$ready" -eq 1
docker compose version >/dev/null
command -v nft >/dev/null
command -v openssl >/dev/null
command -v bash >/dev/null

need_node=1
if command -v node >/dev/null 2>&1; then
  if [ "$(node -p 'process.versions.node.split(".")[0]')" = "22" ]; then
    need_node=0
  fi
fi

if [ "$need_node" -eq 1 ]; then
  archive="/tmp/${NODE_DIST}.tar.xz"
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/${NODE_DIST}.tar.xz" -o "$archive"
  echo "${NODE_SHA256}  ${archive}" | sha256sum -c -
  rm -rf "$PREFIX"
  mkdir -p "$PREFIX"
  tar -xJf "$archive" -C "$PREFIX" --strip-components=1
  PATH="$PREFIX/bin:$PATH"
  export PATH
  if [ -n "${ORIGIN_CI_PATH:-}" ]; then
    printf '%s\n' "$PREFIX/bin" >> "$ORIGIN_CI_PATH"
  fi
fi

node -e 'const major=process.versions.node.split(".")[0]; if(major!=="22") process.exit(1)'
npm -v >/dev/null
echo "Origin DinD bootstrap ready: $(node -v)"
