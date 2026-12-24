'use strict';

const { modes } = require('./ui-queue');
const names = { all:'全部平台', kuwo:'酷我', kugou:'酷狗', netease:'网易云', qq:'QQ', bilibili:'B站', migu:'咪咕', qishui:'汽水' };
const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ');

// 按终端列宽截断中文，避免选中条自动折行。
function fit(value, width, tail = false) {
  const text = [...clean(value)];
  if (tail) text.reverse();
  let result = '', size = 0;
  for (const ch of text) {
    const w = /\p{Mark}/u.test(ch) ? 0 : /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(ch) ? 2 : 1;
    if (size + w > width) break;
    result = tail ? ch + result : result + ch;
    size += w;
  }
  return result + ' '.repeat(width - size);
}
const clock = seconds => String(Math.floor(seconds / 60)).padStart(2,'0') + ':' +
  String(Math.floor(seconds % 60)).padStart(2,'0');

const lyricRows = rows => rows >= 14 ? 2 : 1;
const pageSize = (rows, playing = false) =>
  Math.max(1, rows - 11 - (playing && rows > 12 ? lyricRows(rows) : 0));

function progress(seconds, duration, width) {
  const left = '  ' + clock(seconds) + '  ';
  if (!Number.isFinite(duration) || duration <= 0) {
    const right = '  --:--';
    return left + '·'.repeat(Math.max(0, width - left.length - right.length)) + right;
  }
  const ratio = Math.min(1, seconds / duration);
  const right = '  ' + clock(duration) + '  ' + String(Math.floor(ratio * 100)).padStart(3) + '%';
  const span = Math.max(0, width - left.length - right.length - 1);
  const filled = Math.floor(span * ratio);
  return left + '━'.repeat(filled) + '●' + '─'.repeat(span - filled) + right;
}

function screen(state, columns, rows) {
  const { queue, playing, query, editing, notice, update, discovery } = state;
  const {items,selected}=discovery||state;
  const source=discovery?.platform||state.source;
  const loading=discovery?discovery.loading:state.loading;
  const width = columns - 1;
  const out = [];
  const add = (style, line = '') => out.push(style + fit(line,width));
  if (columns < 42 || rows < 12) {
    return '5' + fit('请放大终端至 42 × 12，q 退出',Math.max(1,width)) + '\n\n';
  }
  const wide = width >= 76;
  const page = Math.floor(selected / state.size);
  const pages = Math.max(1, Math.ceil(items.length / state.size));
  const count = items.length + (discovery?' 项   ':' 首   ') + (page+1) + '/' + pages + ' 页' + ((discovery??state).end ? '' : ' +');
  const notes={recommend:'发现 / 推荐歌单',charts:'发现 / 榜单',playlist:'歌单',chart:'榜单',tags:'发现 / 分类',platforms:'发现 / 选择平台',favorites:'我喜欢'};
  add(1, fit((width < 50 ? '  MF / ' : '  MusicFree   /   ') + names[source],width - 21) + fit(count,21));
  add(editing ? 5 : 6, discovery ? '  ' + notes[discovery.kind] +
    (discovery.tag ? ' · '+discovery.tag.title : discovery.entry ? ' · '+discovery.entry.item.title : '') +
    (discovery.shuffled?' · 随便听听':'') : editing ? '  搜索 › ' + fit(state.input + '▏',width-10,true) :
    '  搜索   ' + (query || '按 / 搜索   d 发现   r 随便听听   l 我喜欢'));
  const artist = Math.floor(width * (wide ? .23 : .29));
  const album = wide ? Math.floor(width * .23) : 0;
  const title = width - artist - album - 15;
  const line = (no, song, singer, record, platform) =>
    fit(no,7) + fit(song,title-1) + ' ' + fit(singer,artist-1) + ' ' +
    (wide ? fit(record,album-1) + ' ' : '') + fit(platform,8);
  const collection=discovery && ['recommend','charts','tags','platforms'].includes(discovery.kind);
  add(2, collection?'  #    名称':line('  #','歌曲','歌手','专辑','来源'));
  for (let i=page*state.size; i<(page+1)*state.size; i++) {
    const entry = items[i];
    if (!entry) {
      add(2, i === 0 ? (discovery ? (loading?'  正在加载…':discovery.kind==='favorites'?'  暂无收藏，按 f 或 F 添加':'  暂无条目') :
        loading ? '  正在搜索…' : query ? '  暂无结果，按 / 换个关键词' : '  按 / 搜索，或按 d 浏览推荐') : '');
      continue;
    }
    const current = playing && entry === queue.current;
    const {song,id} = entry;
    add(i === selected ? 3 : current ? 4 : 0, collection ? '  '+(i+1)+'    '+(entry.item.title||names[id]) :
      line((current ? '> ' : '  ') + (i+1),song.title, song.artist || '—',song.album || '—',names[id]));
  }
  const divider = !playing || rows > 12;
  if (divider && !update) add(2, '─'.repeat(width));
  const current = queue.current;
  const position = current ? '  ' + (queue.index+1) + '/' + queue.items.length : '';
  add(playing ? 4 : 1, '  ' + state.status + '   ' + modes[queue.mode] + position);
  add(6, current ? '  ' + current.song.title + '  ·  ' + (current.song.artist || '—') + '  /  ' + names[current.id] : '  选中歌曲后按回车播放');
  add(playing ? 1 : 2, current ? progress(state.seconds, current.song.duration, width) : '');
  if (playing) {
    const lines = playing.lyricLines ?? [];
    const index = playing.lyricIndex ?? -1;
    const text = lines[index]?.text ?? (lines.length ? '' : playing.lyricStatus ?? '');
    add(index >= 0 ? 4 : 2, '  ' + text);
    if (lyricRows(rows) === 2) add(2, '  ' + (lines[index + 1]?.text ?? ''));
  }
  if (divider || !update) {
    add(loading || notice || discovery?.notice || discovery?.preferenceError || playing?.seekNotice ? 5 : 2, '  ' + (discovery ?
      (discovery.notice || discovery.preferenceError || (loading?'正在加载…':notice || (discovery.end?'已加载全部结果':'页码后 + 表示可继续加载'))) : loading ? '正在加载第 ' + loading.page + ' 批结果…' :
      notice || playing?.seekNotice || (!query ? '可按歌曲名、歌手或组合关键词搜索' : state.end ? '已加载全部结果' : '页码后 + 表示可继续加载')));
  }
  if (update) add(update.style, '  ' + update.text);
  add(1, editing ? '  Enter 搜索   Esc 取消' : discovery ? (collection?'↑↓选 ←→页 ↵打开 Esc返回 /搜 q退出':'↑↓选 ←→页 F收藏 Esc返回 /搜 q退出') :
    wide ? '  ↑↓ 选歌 ←→ 翻页 Enter 播放 / 搜索 d 发现 r 随机 l 收藏 q 退出' : '↑↓选 ←→页 ↵播 /搜 d发现 r随机 l收藏 q退出');
  add(2, editing ? '  Ctrl+U 清空输入   Ctrl+C 退出' : discovery ? ' t平台 c分类 b榜单 r随机 l收藏 f/F标记' :
    wide ? '  空格 暂停/继续  [ ] 切歌  < > 快退/快进 5秒  m 模式  s 停止  u 更新' : ' 空格暂停 []切歌 <>±5秒 m模式 s停止 u更新');
  return out.join('\n') + '\n\n';
}

module.exports = {screen,fit,clean,pageSize};
