#!/bin/bash
# Bash 3.2 全屏终端。Node 只发送带样式编号的文本行，空行提交整屏。
set -u
cd -- "$(dirname -- "$0")" || exit 1
platform=all
while (( $# )); do
  case "$1" in
    -h|--help)
      cat <<'HELP'
用法  ./mf-ui.sh [-s 平台] [关键词...]
      ./mf-ui.sh --update | --rollback
平台  all / kugou / kuwo / qq / migu / netease / bilibili / qishui
↑↓ 选歌  ←→ 翻页  回车 播放  / 搜索  Esc 取消输入
空格 暂停或继续  [ ] 切歌  m 切换模式  s 停止  q 退出
< 快退 5 秒  > 快进 5 秒
d 发现  r 随便听听（随机浏览）  l 我喜欢  f 收藏当前曲目 / F 收藏高亮歌曲
发现页：t 平台  c 分类  b 榜单  回车打开  Esc 返回
u 在后台更新插件，重启播放器后使用新版。
播放队列包含选歌时已加载的全部结果。翻页和搜索不会更换队列。
HELP
      exit 0 ;;
    --update|--rollback)
      (( $# == 1 )) || { echo '更新或回退须单独使用' >&2; exit 2; }
      exec node src/plugins/update-plugins.js "$1" ;;
    -s|--source) (( $# >= 2 )) || { echo '请指定平台' >&2; exit 2; }
      platform=$2; shift 2 ;;
    --) shift; break ;;
    -*) echo '未知参数，请查看 ./mf-ui.sh --help' >&2; exit 2 ;;
    *) break ;;
  esac
done
case "$platform" in
  all|kugou|kuwo|qq|migu|netease|bilibili|qishui) ;;
  *) echo '未知平台，请查看 ./mf-ui.sh --help' >&2; exit 2 ;;
esac
[[ -t 0 && -t 1 && -t 2 && ${TERM:-dumb} != dumb ]] ||
  { echo '请在交互式终端运行，纯文本查询可用 ./mf.sh --list' >&2; exit 1; }
command -v node >/dev/null || { echo '缺少 node' >&2; exit 1; }
command -v mpv >/dev/null || command -v ffplay >/dev/null || { echo '缺少 mpv 或 ffplay' >&2; exit 1; }
[[ -d node_modules/quickjs-emscripten ]] || { echo '请先执行 npm ci --ignore-scripts' >&2; exit 1; }
MF_BASH_PLUGIN_SNAPSHOT=$(node mf.js snapshot) || exit 1
export MF_BASH_PLUGIN_SNAPSHOT

saved=$(stty -g) || exit 1
channel=$(mktemp -d "${TMPDIR:-/tmp}/mf-ui.XXXXXXXX") || exit 1
child=
restore_terminal() {
  trap - EXIT HUP INT TERM
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null
    wait "$child" 2>/dev/null
  fi
  [[ ! -p "$channel/frames" ]] || unlink "$channel/frames"
  [[ ! -f "$channel/audio" ]] || unlink "$channel/audio"
  rmdir "$channel"
  stty "$saved" 2>/dev/null
  printf '\033[0m\033[?25h\033[?1049l'
}
trap restore_terminal EXIT
trap 'exit 130' HUP INT TERM
printf '\033[?1049h\033[?25l\033[2J'
styles=('0' '1;36' '90' '1;30;46' '1;32' '33' '1;37')
# Bash 3.2 无法 wait 进程替换，直接启动子进程以保留真实退出码。
mkfifo "$channel/frames" || exit 1
exec 4<&0
node src/ui/ui.js "$platform" "$*" "$channel/audio" <&4 >"$channel/frames" &
child=$!
exec 3<"$channel/frames"
unlink "$channel/frames" || exit 1
frame=
while IFS= read -r row <&3; do
  if [[ -z $row ]]; then
    printf '\033[H%s\033[0m\033[J' "$frame"
    frame=
    continue
  fi
  style=${row:0:1}
  [[ $style == [0-6] ]] || continue
  [[ -z $frame ]] || frame+=$'\r\n'
  printf -v line '\033[0m\033[2K\033[%sm%s' "${styles[$style]}" "${row:1}"
  frame+=$line
done
wait "$child"
status=$?
child=
exit "$status"
