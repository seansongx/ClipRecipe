#!/usr/bin/env bash
#
# 安装或更新服务器上的官网部署环境（root 执行，只在首次和这个目录的脚本有改动时执行）。
# 在本机仓库根目录（Git Bash）运行，经 ssh 以 root 在服务器上执行：
#
#   INSTALL_HOST=root@121.199.68.115 \
#   IMAGE_REPOSITORY=<ACR VPC 地址>/seansongx/cliprecipe-site \
#   bash deploy/site/install.sh
#
# 可选：DEPLOY_PUBKEY='ssh-ed25519 AAAA… cliprecipe-deploy'  把这把公钥加给 deploy 用户，并限定只能部署 cliprecipe
#
# 前提：服务器上已有其他项目建好的 deploy 用户（在 docker 组里）和共用的 /usr/local/bin/deploy-gate。
# 本脚本只检查它们，不改：deploy-gate 归各项目共用，不能被某一个仓库里的副本覆盖。
#
# 在服务器上做的事（都可以重复执行）：
#   - /opt/cliprecipe：归 deploy，放发布锁；/opt/cliprecipe/bin 放发布脚本和镜像仓库地址，归 root，deploy 只能执行不能改
#   - 站点目录 /www/wwwroot/cliprecipe.xiaofany.com：归 deploy，各版本在 releases/<版本>/，current 链接指向线上版本。
#     第一次执行时把目录里原有的网站文件复制成 releases/initial 并让 current 指向它，改 Caddy 时网站不中断
# 脚本改了以后要重新执行一次，Actions 不会更新它们。
#
# Caddy（/opt/caddy/conf/Caddyfile，不在本仓库）里这个站点的根目录要指向 current：
#   root * /www/wwwroot/cliprecipe.xiaofany.com/current
# Caddy 容器把站点目录原样只读挂载在同一路径，current 是相对链接，在容器里也能解析。
#
# 发布流程：main 上 website/ 有改动 → GitHub Actions（.github/workflows/deploy-site.yml）把 website/ 打成镜像推到 ACR
#   → SSH 以 deploy 登录执行 deploy <版本号> <镜像摘要> → release.sh 按摘要拉镜像、解出文件、切换 current；保留 5 个版本
#
# GitHub 仓库的 Actions 变量和密钥：
#   变量 ACR_REGISTRY（ACR 公网地址，不带 -vpc）、ACR_NAMESPACE；可选 ACR_REPOSITORY（默认 cliprecipe-site）、
#        DEPLOY_PORT（默认 22）、SITE_URL（默认 https://cliprecipe.xiaofany.com）
#   密钥 ACR_USERNAME、ACR_PASSWORD、DEPLOY_HOST、DEPLOY_SSH_KEY（部署私钥，设完删掉本机那份）、
#        DEPLOY_KNOWN_HOSTS（服务器的主机公钥记录，每行「主机 类型 公钥」）
# 生成部署密钥：ssh-keygen -t ed25519 -N '' -C cliprecipe-deploy -f cliprecipe-deploy，公钥经 DEPLOY_PUBKEY 传给本脚本
#
# 运维（在服务器上以 root 登录后，用 deploy 的身份执行，免得留下 root 所有的文件）：
#   sudo -u deploy bash /opt/cliprecipe/bin/release.sh rollback   # 切回上一个版本
#   readlink /www/wwwroot/cliprecipe.xiaofany.com/current          # 线上是哪个版本
# 作废部署密钥：删掉 /home/deploy/.ssh/authorized_keys 里 deploy-gate cliprecipe 那一行。

set -Eeuo pipefail

APP=cliprecipe
SITE=cliprecipe.xiaofany.com
FILES=(deploy-entry release.sh install.sh)

# ---------------- 本机：打包脚本，传到服务器执行 ----------------
if [[ "${1:-}" != --on-server ]]; then
    HOST="${INSTALL_HOST:?请设置 INSTALL_HOST，如 root@1.2.3.4}"
    REPO="${IMAGE_REPOSITORY:?请设置 IMAGE_REPOSITORY，如 crpi-xxx-vpc.cn-hangzhou.personal.cr.aliyuncs.com/seansongx/cliprecipe-site}"
    cd "$(dirname "$(readlink -f "$0")")"
    # 参数用 base64 传，避免远端 shell 解析空格和括号
    key_b64="$(printf '%s' "${DEPLOY_PUBKEY:-}" | base64 -w0)"
    tar -cf - "${FILES[@]}" | ssh "$HOST" \
        "set -e; d=\$(mktemp -d); trap 'rm -rf \"\$d\"' EXIT; tar -xf - -C \"\$d\"; bash \"\$d/install.sh\" --on-server '$REPO' '$key_b64'"
    exit
fi

# ---------------- 服务器：root 执行 ----------------
REPO="$2"
PUBKEY="$(base64 -d <<< "${3:-}")"
SRC="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
APP_HOME="/opt/$APP"
SITE_ROOT="/www/wwwroot/$SITE"

fail() {
    printf '安装失败：%s\n' "$*" >&2
    exit 1
}

[[ "$(id -u)" == 0 ]] || fail "需要 root"
[[ "$REPO" =~ ^[a-z0-9][a-z0-9.-]*\.aliyuncs\.com/[a-z0-9][a-z0-9_.-]*/[a-z0-9][a-z0-9_.-]*$ ]] \
    || fail "IMAGE_REPOSITORY 格式不对：$REPO"
for f in "${FILES[@]}"; do
    ! grep -q $'\r' "$SRC/$f" || fail "$f 是 CRLF 行尾"
done

echo "==> 检查 deploy 用户和 deploy-gate"
id deploy > /dev/null 2>&1 || fail "没有 deploy 用户（由其他项目的 install.sh 创建）"
id -nG deploy | tr ' ' '\n' | grep -qx docker || fail "deploy 不在 docker 组里"
gate=/usr/local/bin/deploy-gate
[[ -x "$gate" && "$(stat -c '%u' "$gate")" == 0 ]] || fail "$gate 不存在或不归 root"
echo "  deploy-gate sha256：$(sha256sum "$gate" | cut -c1-16)…（不改）"

if [[ -n "$PUBKEY" ]]; then
    [[ "$PUBKEY" =~ ^ssh-(ed25519|rsa)\ [A-Za-z0-9+/=]+( .*)?$ ]] || fail "DEPLOY_PUBKEY 格式不对"
    keys=/home/deploy/.ssh/authorized_keys
    [[ -f "$keys" ]] || fail "没有 $keys"
    body="$(awk '{print $2}' <<< "$PUBKEY")"
    if grep -qF "$body" "$keys"; then
        echo "  公钥已存在"
    else
        cp -p "$keys" "/root/deploy-authorized_keys.bak-$(date +%Y%m%d-%H%M%S)"
        printf 'command="/usr/local/bin/deploy-gate %s",restrict %s\n' "$APP" "$PUBKEY" >> "$keys"
        echo "  已添加公钥，限定只能部署 $APP（原文件备份在 /root）"
    fi
fi

echo "==> $APP_HOME"
install -d -m 750 -o deploy -g deploy "$APP_HOME"
install -d -m 755 -o root -g root "$APP_HOME/bin"
for f in deploy-entry release.sh; do
    install -m 644 -o root -g root "$SRC/$f" "$APP_HOME/bin/$f"
done
printf '%s\n' "$REPO" > "$APP_HOME/bin/image-repository"
chmod 644 "$APP_HOME/bin/image-repository"
echo "  镜像仓库：$REPO"
if [[ -e "$APP_HOME/.release.lock" ]]; then
    chown deploy:deploy "$APP_HOME/.release.lock"
fi

echo "==> $SITE_ROOT"
install -d -m 755 "$SITE_ROOT"
if [[ ! -L "$SITE_ROOT/current" ]]; then
    # 第一次：原有文件先留底，再复制成 releases/initial（不移动：Caddy 改到 current 之前还在用它们）
    backup="/root/$APP-site.bak-$(date +%Y%m%d-%H%M%S)"
    cp -a "$SITE_ROOT" "$backup"
    echo "  原有文件备份在 $backup"
    install -d -m 755 "$SITE_ROOT/releases/initial"
    find "$SITE_ROOT" -mindepth 1 -maxdepth 1 ! -name '.*' ! -name releases \
        -exec cp -a -t "$SITE_ROOT/releases/initial" {} +
    ln -sfn releases/initial "$SITE_ROOT/current"
    echo "  current → releases/initial。改好 Caddy 的 root 之后，站点目录下原有的文件可以删掉"
fi
chown deploy:deploy "$SITE_ROOT"
chown -R deploy:deploy "$SITE_ROOT/releases"
for link in current previous; do
    if [[ -L "$SITE_ROOT/$link" ]]; then
        chown -h deploy:deploy "$SITE_ROOT/$link"
    fi
done

echo "==> 完成"
