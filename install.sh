#!/bin/bash
# 中控 Mac 一行安装（更新也用这一行）：
#   curl -fsSL https://github.com/SenmuuuuW/zhongkong/releases/latest/download/install.sh | bash
# 下载软件、核对、放进「应用程序」、打开。不用管理员密码，不改终端配置。
# 全部写在 main 里，最后一行才调用：只下载到一半的脚本不会执行任何一步。
# 测试用的环境变量：ZK_DOWNLOAD_BASE 换下载地址，ZK_APPS_DIR 换掉「应用程序」文件夹。

main() {
  set -u
  local page="https://github.com/SenmuuuuW/zhongkong/releases/latest"
  local base="${ZK_DOWNLOAD_BASE:-${page}/download}"
  local app="中控.app"
  local ver arch zip want got new dir staged old trash saved i

  say() { printf '%s\n' "$1"; }
  die() {
    printf '\n没装成：%s\n%s\n' "$1" "$2" >&2
    exit 1
  }

  [ "$(uname -s)" = "Darwin" ] || die "这个脚本只能在 Mac 上用。" "Windows 请到这里下载安装包：${page}"

  # 软件自带的 Node 要 macOS 13.5 才跑得起来
  ver="$(sw_vers -productVersion 2>/dev/null)"
  if [ -n "${ver}" ] && awk -v v="${ver}" 'BEGIN { split(v, a, "."); exit !(a[1] + 0 < 13 || (a[1] + 0 == 13 && a[2] + 0 < 5)) }'; then
    die "要 macOS 13.5 或更新，这台是 ${ver}。" "先更新系统，或者照这里的说明从源码装：https://github.com/SenmuuuuW/zhongkong"
  fi

  # 在 Rosetta 里跑时 uname 会说自己是 x86_64，要问芯片本身
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = "1" ] || [ "$(uname -m)" = "arm64" ]; then
    arch="arm64"
  else
    arch="x64"
  fi
  zip="ZhongKong-mac-${arch}.zip"

  ZK_TMP="$(mktemp -d)" || die "建不了临时文件夹。" "看看磁盘是不是满了，再运行一次。"
  trap 'rm -rf "${ZK_TMP}"' EXIT

  say "1/4 下载中控（${zip}）…"
  curl -fL --retry 3 --progress-bar -o "${ZK_TMP}/${zip}" "${base}/${zip}" ||
    die "软件没下载下来。" "检查网络后再运行一次，或者自己下载：${page}"
  curl -fsSL --retry 3 -o "${ZK_TMP}/SHA256SUMS" "${base}/SHA256SUMS" ||
    die "校验文件没下载下来。" "检查网络后再运行一次，或者自己下载：${page}"

  say "2/4 核对下载的文件…"
  want="$(awk -v name="${zip}" '$2 == name || $2 == "*" name { print $1; exit }' "${ZK_TMP}/SHA256SUMS")"
  got="$(shasum -a 256 "${ZK_TMP}/${zip}" | awk '{ print $1 }')"
  if [ -z "${want}" ] || [ "${want}" != "${got}" ]; then
    die "下载的文件和发布的对不上，没有安装。" "多半是没下载完整，再运行一次。一直这样的话，到 ${page} 看看有没有说明。"
  fi
  mkdir "${ZK_TMP}/app" && ditto -x -k "${ZK_TMP}/${zip}" "${ZK_TMP}/app" ||
    die "压缩包解不开。" "看看磁盘是不是满了，再运行一次。"
  new="${ZK_TMP}/app/${app}"
  [ -d "${new}/Contents/MacOS" ] || die "压缩包里没有「${app}」。" "到 ${page} 看看有没有说明。"

  dir="${ZK_APPS_DIR:-/Applications}"
  if [ ! -d "${dir}" ] || [ ! -w "${dir}" ]; then
    dir="${HOME}/Applications"
    mkdir -p "${dir}" || die "「应用程序」文件夹写不进去。" "换一个能装软件的账号再运行一次。"
  fi
  say "3/4 放进 ${dir}…"
  # 先在旁边放好，旧的挪走以后只差改个名字
  staged="${dir}/.zhongkong-new.app"
  rm -rf "${staged}"
  ditto "${new}" "${staged}" || {
    rm -rf "${staged}"
    die "软件没能放进 ${dir}。" "看看磁盘是不是满了，再运行一次。"
  }

  old="${dir}/${app}"
  trash=""
  if [ -d "${old}" ]; then
    # 自己打包的旧软件把中控的位置写在自己里面，换掉就丢了，先替新软件记下来
    saved="${HOME}/Library/Application Support/中控/home.json"
    if [ ! -f "${saved}" ] && [ -f "${old}/Contents/Resources/app.asar" ]; then
      got="$(LC_ALL=C grep -a -o -m 1 '{ "home": "/[^"]*" }' "${old}/Contents/Resources/app.asar" | head -n 1)"
      if [ -n "${got}" ]; then
        mkdir -p "${saved%/*}" && printf '%s\n' "${got}" > "${saved}" ||
          die "没能记下你原来的中控在哪，旧软件没有动。" "看看磁盘是不是满了，再运行一次。"
      fi
    fi

    if pgrep -f "${old}/Contents/MacOS/" >/dev/null 2>&1; then
      say "    旧的中控开着，先请它退出…"
      osascript -e 'tell application id "local.zhongkong.app" to quit' >/dev/null 2>&1 </dev/null
      for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
        pgrep -f "${old}/Contents/MacOS/" >/dev/null 2>&1 || break
        sleep 1
      done
      if pgrep -f "${old}/Contents/MacOS/" >/dev/null 2>&1; then
        rm -rf "${staged}"
        die "旧的中控还开着，没有换。" "在中控里按 Command + Q 退出，再运行一次。"
      fi
    fi

    mkdir -p "${HOME}/.Trash" 2>/dev/null
    trash="${HOME}/.Trash/中控 $(date +%Y%m%d-%H%M%S).app"
    mv "${old}" "${trash}" || {
      rm -rf "${staged}"
      die "旧的中控挪不进废纸篓，没有换。" "在访达里把 ${old} 拖进废纸篓，再运行一次。"
    }
    say "    旧的挪进了废纸篓。"
  fi
  mv "${staged}" "${old}" || {
    [ -n "${trash}" ] && mv "${trash}" "${old}"
    rm -rf "${staged}"
    die "新的中控没放好，已经放回原来的。" "再运行一次试试。"
  }

  say "4/4 打开中控…"
  open "${old}" || die "装好了，但是没能打开。" "在访达里双击打开：${old}"
  say ""
  say "装好了：${old}"
  say "以后从「应用程序」或启动台打开。要更新就再运行一次这行命令，任务和设置都会留着。"
}

main "$@"
