# 官网（cliprecipe.xiaofany.com）的镜像：只装网站文件，不运行。构建上下文是仓库里的 website/。
# 服务器上的 release.sh 按摘要拉取后把 /site 解到站点目录，见 docs/RELEASING.md「官网与安装脚本」。
FROM scratch
COPY . /site/
