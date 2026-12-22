#!/bin/bash
set -uo pipefail
cd -- "$(dirname -- "$0")" || exit 1

usage() {
  cat <<'HELP'
用法  ./mf.sh [-s 平台] [--list | --play 编号] [关键词...]
      ./mf.sh --update | --rollback
平台  all / kugou / kuwo / bilibili / qq / netease / migu / qishui
示例  ./mf.sh -s kugou 晴天
      ./mf.sh --list 周杰伦 晴天
      ./mf.sh -s kuwo --play 1 起风了
输入编号播放，Ctrl+C 停止播放。n 下一页，p 上一页，/ 新搜索，q 退出。
HELP
}
source_id=all
mode=interactive
while (( $# )); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --update|--rollback)
      (( $# == 1 )) || { usage >&2; exit 2; }
      exec node src/plugins/update-plugins.js "$1" ;;
    -s|--source) (( $# >= 2 )) || { usage; exit 2; }; source_id=$2; shift 2 ;;
    --list) mode=list; shift ;;
    --play) (( $# >= 2 )) || { usage; exit 2; }; mode=play; choice=$2; shift 2 ;;
    --) shift; break ;;
    -*) usage >&2; exit 2 ;;
    *) break ;;
  esac
done
for tool in node jq; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool" >&2; exit 1; }
done
command -v mpv >/dev/null || command -v ffplay >/dev/null || { echo '缺少 mpv 或 ffplay' >&2; exit 1; }
[[ -d node_modules/quickjs-emscripten ]] || { echo '请在项目目录执行 npm ci --ignore-scripts' >&2; exit 1; }
MF_BASH_PLUGIN_SNAPSHOT=$(node mf.js snapshot) || exit 1
export MF_BASH_PLUGIN_SNAPSHOT
keyword="$*"
page=1
offset=0
size=12
load_page() {
  local data
  printf '搜索中 · %s · 第 %s 页\n' "$source_id" "$1" >&2
  data=$(node mf.js search "$source_id" "$keyword" "$1") || return 1
  count=$(jq -r '.items|length' <<<"$data") || return 1
  results=$data
  page=$1
  offset=0
}
show_page() {
  if (( count == 0 )); then echo '没有匹配的歌曲。'; return; fi
  local limit=$((offset+size))
  [[ "$mode" == interactive ]] || limit=$count
  jq -r --argjson start "$offset" --argjson stop "$limit" '
    def safe: (. // "—") | tostring | gsub("[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]";" ") | .[:100];
    .items | to_entries | .[$start:$stop][] |
    "\(.key+1). [\(.value.id)] \(.value.song.title|safe) — \(.value.song.artist|safe) · \(.value.song.album|safe)"' <<<"$results"
}
play_song() {
  local item status
  if ! [[ "$1" =~ ^[1-9][0-9]{0,5}$ ]] || (( $1 > count )); then
    echo '请输入列表中的有效编号。' >&2; return 2
  fi
  item=$(jq -ce --argjson n "$1" '.items[$n-1]' <<<"$results") || return 1
  printf '正在获取第 %s 首，Ctrl+C 停止播放。\n' "$1" >&2
  trap ':' INT
  if command -v mpv >/dev/null; then
    node mf.js play <<<"$item" | mpv --no-video --terminal=no --really-quiet -
  else
    node mf.js play <<<"$item" | ffplay -hide_banner -loglevel error -nostats -nodisp -autoexit -vn -protocol_whitelist pipe -i pipe:0
  fi
  status=$?
  trap - INT
  if (( status != 0 )); then echo '播放已停止或音源不可用。' >&2; fi
  return "$status"
}
while :; do
  while [[ -z "${keyword//[[:space:]]/}" ]]; do
    IFS= read -r -p '歌名或歌手 > ' keyword || exit 0
  done
  if ! load_page 1; then
    [[ "$mode" == interactive ]] || exit 1
    keyword=''; continue
  fi
  show_page
  case "$mode" in
    list) exit 0 ;;
    play) play_song "$choice"; exit $? ;;
  esac
  while IFS= read -r -p '编号播放 · n/p 翻页 · / 新搜索 · q 退出 > ' choice; do
    case "$choice" in
      q|Q) exit 0 ;;
      /) keyword=''; break ;;
      n|N)
        if (( offset+size < count )); then offset=$((offset+size))
        elif jq -e '.end' <<<"$results" >/dev/null; then echo '已到末页。'; continue
        else load_page "$((page+1))" || continue; fi ;;
      p|P)
        if (( offset > 0 )); then offset=$((offset-size))
        elif (( page > 1 )); then
          load_page "$((page-1))" || continue
          offset=$(( (count-1)/size*size ))
        else echo '已到首页。'; continue; fi ;;
      *) play_song "$choice" ;;
    esac
    show_page
  done
  [[ -z "$keyword" ]] || exit 0
done
