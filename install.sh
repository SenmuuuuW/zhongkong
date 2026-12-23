#!/bin/bash
# Yggdrasil（原来叫中控）Mac 一行安装（更新也用这一行）：
#   curl -fsSL https://github.com/SenmuuuuW/zhongkong/releases/latest/download/install.sh | bash
# 下载软件、核对、放进「应用程序」、打开。不用管理员密码，不改终端配置。
# 全部写在 main 里，最后一行才调用：只下载到一半的脚本不会执行任何一步。
# 测试用的环境变量：ZK_DOWNLOAD_BASE 换下载地址，ZK_APPS_DIR 换掉「应用程序」文件夹。

main() {
  set -u
  local page="https://github.com/SenmuuuuW/zhongkong/releases/latest"
  local base="${ZK_DOWNLOAD_BASE:-${page}/download}"
  # 软件以前叫「中控.app」。压缩包里的、电脑上装着的，两个名字都认。名字里不能有空格，下面按空格拆开
  local names="Yggdrasil.app 中控.app"
  local app ver arch zip want got new dir staged name saved stamp i
  local moved="" # 已经挪进废纸篓的旧软件

  say() { printf '%s\n' "$1"; }
  die() {
    printf '\n没装成：%s\n%s\n' "$1" "$2" >&2
    exit 1
  }
  # 旧软件还开着吗（只会开着一个：两个名字用的是同一份设置，软件自己不让开第二个）
  running() {
    local name
    for name in ${names}; do
      pgrep -f "${dir}/${name}/Contents/MacOS/" >/dev/null 2>&1 && return 0
    done
    return 1
  }
  # 没换成：删掉临时的，挪走的旧软件放回原处
  put_back() {
    local name left=""
    rm -rf "${staged}"
    for name in ${moved}; do
      mv "${HOME}/.Trash/${name%.app} ${stamp}.app" "${dir}/${name}" || left="${name}"
    done
    [ -z "${left}" ] ||
      die "没换成，旧软件也没能放回去。" "它在废纸篓里，名字带着 ${stamp}。在访达里把它拖回 ${dir}，名字改回 ${left}，就能接着用。"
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

  say "1/4 下载 Yggdrasil（${zip}）…"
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
  # 包里是哪个名字，装好就叫哪个：改了名会和签名、软件里面的名字对不上
  new=""
  for app in ${names}; do
    [ -d "${ZK_TMP}/app/${app}/Contents/MacOS" ] || continue
    new="${ZK_TMP}/app/${app}"
    break
  done
  [ -n "${new}" ] || die "压缩包里没有 Yggdrasil.app。" "到 ${page} 看看有没有说明。"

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

  # 自己打包的旧软件把中控的位置写在自己里面，换掉就丢了，先替新软件记下来
  saved="${HOME}/Library/Application Support/中控/home.json"
  for name in ${names}; do
    if [ ! -f "${saved}" ] && [ -f "${dir}/${name}/Contents/Resources/app.asar" ]; then
      got="$(LC_ALL=C grep -a -o -m 1 '{ "home": "/[^"]*" }' "${dir}/${name}/Contents/Resources/app.asar" | head -n 1)"
      if [ -n "${got}" ]; then
        mkdir -p "${saved%/*}" && printf '%s\n' "${got}" > "${saved}" || {
          rm -f "${saved}" # 只写了一半的不能留，不然下次运行会当成已经记过了
          put_back
          die "没能记下你原来的中控在哪，旧软件没有动。" "看看磁盘是不是满了，再运行一次。"
        }
      fi
    fi
  done

  if running; then
    say "    旧的还开着，先请它退出…"
    osascript -e 'tell application id "local.zhongkong.app" to quit' >/dev/null 2>&1 </dev/null
    for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      running || break
      sleep 1
    done
    if running; then
      put_back
      die "旧的还开着，没有换。" "切到那个软件，按 Command + Q 退出，再运行一次。"
    fi
  fi

  stamp="$(date +%Y%m%d-%H%M%S)"
  for name in ${names}; do
    [ -d "${dir}/${name}" ] || continue
    mkdir -p "${HOME}/.Trash" 2>/dev/null
    mv "${dir}/${name}" "${HOME}/.Trash/${name%.app} ${stamp}.app" || {
      put_back
      die "旧的 ${name} 挪不进废纸篓，没有换。" "在访达里把 ${dir}/${name} 拖进废纸篓，再运行一次。"
    }
    moved="${moved} ${name}"
  done
  [ -z "${moved}" ] || say "    旧的挪进了废纸篓。"
  mv "${staged}" "${dir}/${app}" || {
    put_back
    die "新的没放好${moved:+，已经放回原来的}。" "再运行一次试试。"
  }

  say "4/4 打开 ${app%.app}…"
  open "${dir}/${app}" || die "装好了，但是没能打开。" "在访达里双击打开：${dir}/${app}"
  say ""
  say "装好了：${dir}/${app}"
  say "以后从「应用程序」或启动台打开。要更新就再运行一次这行命令，任务和设置都会留着。"
}

main "$@"
