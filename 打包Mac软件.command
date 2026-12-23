#!/bin/bash
# 把中控做成 Mac 软件（Yggdrasil.app）。第一次要下载 Electron，大概 100 多 MB，几分钟。
# 做好以后可以放进「应用程序」，从程序坞或启动台打开。可以重复运行，会用新的覆盖旧的。
cd "$(dirname "$0")" || exit 1
ZK="$(pwd)"
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
export PATH="$HOME/.local/bin:$PATH"

pause() {
  printf '\n按回车关闭这个窗口。'
  read -r _
  exit "${1:-0}"
}
if ! command -v npm >/dev/null 2>&1; then
  echo "没找到 npm（Node.js 自带的）。先运行「安装.command」。"
  pause 1
fi

cd "$ZK/mac" || pause 1
printf '{ "home": "%s" }\n' "$ZK" > zk-home.json

echo "1/2 下载 Electron 和液态玻璃组件…"
if ! npm install --no-audit --no-fund; then
  echo "❌ 下载失败，看上面的报错（多半是网络问题，可以再运行一次）。"
  pause 1
fi
if [ -d node_modules/electron-liquid-glass ]; then
  echo "   ✅ 液态玻璃组件装好了（macOS 26 上用系统原生的玻璃）"
else
  echo "   ⚠️  液态玻璃组件没装上，软件会改用系统的毛玻璃效果，其他功能不受影响"
fi

echo "2/2 打包 Yggdrasil.app…"
# 自己打包的软件直接用这个文件夹里的中控，不带代码和 Node；bundle 是试打发布版时留下的
rm -rf dist bundle
VERSION="$(sed -n "s/^export const ZK_VERSION = '\([^']*\)'.*/\1/p" "$ZK/app/server.mjs")"
if ! npx --no-install electron-builder --mac --dir -c.extraMetadata.version="${VERSION:-0}.0.0"; then
  echo "❌ 打包失败，看上面的报错。"
  pause 1
fi
APP="$(find dist -maxdepth 2 -name 'Yggdrasil.app' -type d | head -1)"
if [ -z "$APP" ]; then
  echo "❌ 没找到打包出来的 Yggdrasil.app"
  pause 1
fi
APP="$ZK/mac/$APP"
echo
echo "✅ 做好了：$APP"
echo

# 下面和 install.sh 的换法一样：先在旁边放好新的，旧的挪进废纸篓，最后只差改个名字
APPS="/Applications"
NAMES="Yggdrasil.app 中控.app" # 软件以前叫「中控.app」，两个名字的旧软件都换掉
STAGED="$APPS/.zhongkong-new.app"
STAMP="$(date +%Y%m%d-%H%M%S)"
MOVED="" # 已经挪进废纸篓的旧软件
running() {
  local name
  for name in $NAMES; do
    pgrep -f "$APPS/$name/Contents/MacOS/" >/dev/null 2>&1 && return 0
  done
  return 1
}
# 没换成：删掉临时的，挪走的旧软件放回原处，在访达里选中新打包的
give_up() {
  local name
  echo "❌ $1"
  rm -rf "$STAGED"
  for name in $MOVED; do
    mv "$HOME/.Trash/${name%.app} $STAMP.app" "$APPS/$name" ||
      echo "   旧的 $name 也没能放回去。它在废纸篓里，名字带着 ${STAMP}，拖回「应用程序」把名字改回来就能接着用。"
  done
  open -R "$APP"
  pause 1
}

printf '要把它放进「应用程序」文件夹吗？（已经有旧的会换成新的，旧的进废纸篓）[Y/n] '
read -r a
case "$a" in
  n | N | no | NO)
    open -R "$APP"
    echo "没放。已经在访达里帮你选中了，想用的时候拖进「应用程序」就行。"
    ;;
  *)
    rm -rf "$STAGED"
    ditto "$APP" "$STAGED" || give_up "没能放进「应用程序」，可能要权限。在访达里手动拖过去就行。"
    if running; then
      echo "旧的还开着，先请它退出…"
      osascript -e 'tell application id "local.zhongkong.app" to quit' >/dev/null 2>&1
      for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
        running || break
        sleep 1
      done
      if running; then
        give_up "旧的还开着，没有换。切到那个软件，按 Command + Q 退出，再运行一次。"
      fi
    fi
    for name in $NAMES; do
      [ -d "$APPS/$name" ] || continue
      mkdir -p "$HOME/.Trash"
      mv "$APPS/$name" "$HOME/.Trash/${name%.app} $STAMP.app" ||
        give_up "旧的 $name 挪不进废纸篓，没有换。在访达里把它拖进废纸篓，再运行一次。"
      MOVED="$MOVED $name"
    done
    mv "$STAGED" "$APPS/Yggdrasil.app" || give_up "没能放进「应用程序」，可能要权限。在访达里手动拖过去就行。"
    echo "✅ 已放进「应用程序」。现在打开它。"
    open "$APPS/Yggdrasil.app"
    ;;
esac
pause 0
