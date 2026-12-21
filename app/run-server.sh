#!/bin/bash
# 给 Mac 软件用：带上你平时终端里的 PATH 启动中控后台（软件从程序坞打开时拿不到终端的 PATH）
cd "$(dirname "$0")" || exit 1
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
[ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
LOGIN_PATH="$(/bin/zsh -ilc 'printf "__ZKPATH__%s" "$PATH"' 2>/dev/null </dev/null | sed -n 's/.*__ZKPATH__//p' | tail -1)"
[ -n "$LOGIN_PATH" ] && PATH="$LOGIN_PATH:$PATH"
export PATH="$HOME/.local/bin:$PATH"
# 先用中控自带的 Node，没有再找电脑上的。自带的那份补在 PATH 最后，派出去的活找不到 node 时也能用
RUNTIME="$(cd .. && pwd)/runtime"
if [ -x "$RUNTIME/node" ]; then
  export PATH="$PATH:$RUNTIME"
  exec "$RUNTIME/node" server.mjs
fi
command -v node >/dev/null 2>&1 || { echo "没找到 Node.js，先运行 _zhongkong 里的「安装.command」。" >&2; exit 127; }
exec node server.mjs
