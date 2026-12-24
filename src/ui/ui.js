'use strict';

const {spawn} = require('node:child_process');
const {join} = require('node:path');
const {accessSync, constants, statSync} = require('node:fs');
const readline = require('node:readline');
const {Queue} = require('./ui-queue');
const {screen, clean, pageSize} = require('./ui-screen');
const {parseLrc, lineAt} = require('./lyric');
const {openAudioBuffer} = require('./audio-buffer');
const {openLibrary} = require('./library');
const {createDiscovery, rankMatches, validMatch} = require('./discovery-view');
const playerEntry = join(__dirname, '..', '..', 'mf.js');
const updateEntry = join(__dirname, '..', 'plugins', 'update-plugins.js');

// Termux 上 ffplay 缺少可用音频后端，mpv 可正常出声；两者都支持 stdin 管道播放。
function findPlayer() {
  for (const name of ['mpv','ffplay'])
    for (const dir of (process.env.PATH||'').split(':')) {
      const path = join(dir,name);
      try {
        accessSync(path, constants.X_OK);
        if (statSync(path).isFile()) return name;
      } catch {}
    }
  return 'ffplay';
}

const [source, initial, bufferPath] = process.argv.slice(2);
const seekStep = 5;
let audioBuffer;
try { if (bufferPath) audioBuffer = openAudioBuffer(bufferPath); }
catch {} // 缓冲不可用不阻止原有管道播放。
const queue = new Queue();
const state = {
  queue, source, query:'', input:'', editing:false, loading:null,
  selected:0, items:[], size:1, batch:0, end:true,
  playing:null, status:'待播放', seconds:0, notice:'', update:null
};
const playback = {
  queue,
  // 插件搜索返回的歌曲就是可播放的候选：按平台与歌曲标识确认，不信任列表里的链接或插件参数。
  lookup(id, key, song) {
    const valid=song && (Number.isSafeInteger(song.id) || (typeof song.id==='string' && song.id.trim()));
    return valid && String(song.id) === key ? {id, song} : null;
  },
  play,
};
const discovery = createDiscovery({source,library:openLibrary(undefined, playback),load:loadDiscovery,draw,playMatch:playMatchedSource,
  onListPlay:next=>{queue.source=next.items.slice();}});
let sourceSearch = null;

function draw() {
  const {columns=80, rows=24} = process.stderr;
  state.size = pageSize(rows, Boolean(state.playing));
  process.stdout.write(screen({...state,discovery:discovery.view}, columns, rows));
}

// 独立进程组覆盖 mf.js 启动的插件进程。只对本程序仍持有的组发信号。
function signal(child, name) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, name); }
  catch (e) { if (e.code !== 'ESRCH') throw e; }
}

function loadDiscovery(platform, op, item, page, done) {
  const search=op==='search';
  const args=search ? [playerEntry,'search',platform,item,String(page)] : [playerEntry,'discover',platform,op];
  if (!search && item) args.push(String(page));
  const child=spawn(process.execPath,args,{detached:true,stdio:['pipe','pipe','pipe']});
  let data='', errors='';
  child.stdout.setEncoding('utf8').on('data',chunk=>{data+=chunk;});
  child.stderr.setEncoding('utf8').on('data',chunk=>{errors+=chunk;});
  child.on('error',()=>{errors='无法启动插件进程';});
  child.stdin.on('error',()=>{});
  child.on('close',code=>{
    if (code!==0) return done(clean(errors.trim()).slice(0,100)||(search?'搜索失败':'发现请求失败'));
    let result;
    try { result=JSON.parse(data); } catch {}
    if (!Array.isArray(result?.items)) return done('发现结果格式不兼容');
    done(null,result);
  });
  child.stdin.end(!search && item?JSON.stringify(item):undefined);
  return ()=>signal(child,'SIGKILL');
}

function cancelSourceSearch() {
  const request = sourceSearch;
  sourceSearch = null;
  request?.cancel?.();
}

// 来源清单里的条目可能只有展示元数据，沿用发现页的回车流程重新按歌名搜索。
function searchSourceEntry() {
  cancelSourceSearch();
  const source = queue.source;
  const entry = source?.[queue.index];
  const title = typeof entry?.song?.title === 'string' ? entry.song.title.trim() : '';
  if (!entry || !title) { state.notice = '来源歌曲缺少歌名'; draw(); return; }
  const id = entry.id;
  const request = {};
  sourceSearch = request;
  request.cancel = loadDiscovery(id, 'search', title, 1, (error, result) => {
    if (sourceSearch !== request) return;
    sourceSearch = null;
    if (queue.source !== source) return;
    if (error) state.notice = error;
    else {
      const ranked = rankMatches(entry, result.items);
      if (!ranked.length) state.notice = '同平台搜索没有返回歌曲';
      else {
        let started = false, invalid = 0;
        for (const match of ranked) {
          if (!validMatch(match)) { invalid++; continue; }
          queue.items[queue.index] = match;
          state.notice = '';
          play();
          started = true;
          break;
        }
        if (!started) state.notice = invalid === ranked.length ? '搜索结果均无效，已跳过' : '已找到歌曲，库内没有对应音频';
      }
    }
    draw();
  });
}

// searchTrack 匹配到同平台结果后，把整张来源清单保留为队列，后续按播放模式继续。
function playMatchedSource(match, origin) {
  cancelSourceSearch();
  const items = origin.items.slice();
  items[origin.selected] = match;
  const started = queue.playQueue({items, selected:origin.selected}, () => play());
  if (started) queue.source = origin.items.slice();
  return started;
}

function startSearch(query, page = 1) {
  signal(state.loading?.child, 'SIGKILL');
  const child = spawn(process.execPath, [playerEntry,'search',source,query,String(page)],
    {detached:true, stdio:['ignore','pipe','pipe']});
  state.loading = {child,page};
  state.notice = '';
  if (page === 1) {
    cancelSourceSearch();
    queue.source = null;
    state.query = query;
    state.items = [];
    state.selected = state.batch = 0;
    state.end = true;
  }
  let data = '', errors = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { data += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  child.on('error', e => { errors = e.message; });
  child.on('close', code => {
    if (state.loading?.child !== child) return;
    state.loading = null;
    let result;
    if (code === 0) {
      try { result = JSON.parse(data); } catch { errors = '结果格式错误'; }
    }
    if (!result) state.notice = '搜索失败  ' + clean(errors).slice(0,100);
    else {
      const count = state.items.length;
      state.items.push(...result.items);
      state.batch = page;
      state.end = result.end || !result.items.length;
      if (result.items.length) state.selected = count;
      state.notice = errors ? '部分来源不可用  ' + clean(errors).slice(0,100) : '';
    }
    draw();
  });
}

function startUpdate() {
  if (state.update?.child) return;
  const child = spawn(process.execPath, [updateEntry,'--update'],
    {detached:true, stdio:['ignore','ignore','ignore','ipc']});
  state.update = {child, text:'正在更新插件…', style:5};
  let result;
  child.once('message', message => { result = message; });
  child.once('error', error => { result = {error:error.message}; });
  child.once('close', () => {
    if (!Array.isArray(result?.changes)) {
      state.update = {text:'更新失败 · ' + clean(result?.error || '更新进程异常退出'), style:5};
    } else {
      const {changes, restart} = result;
      let text = changes.length ? '已更新 ' + changes.length + ' 个平台' : '已是最新版';
      if (changes.length === 1) {
        const {entry, oldVersion} = changes[0];
        text = entry.name + ' ' + (oldVersion === entry.version ? '资源已更新' :
          oldVersion + ' → ' + entry.version);
      }
      state.update = {text:text + (restart ? ' · 重启生效' : ''), style:4};
    }
    draw();
  });
}

function stop(status = '已停止') {
  cancelSourceSearch();
  const active = state.playing;
  state.playing = null;
  state.status = status;
  if (!active) return;
  active.cache?.stop();
  signal(active.player, 'SIGKILL');
  signal(active.producer, 'SIGKILL');
  signal(active.lyricChild, 'SIGKILL');
}

function fetchLyrics(active, track) {
  const child = spawn(process.execPath, [playerEntry,'lyric'],
    {detached:true, stdio:['pipe','pipe','ignore']});
  active.lyricChild = child;
  let data = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { data += chunk; });
  child.on('error', () => {}); // 启动失败也会收到 close，统一更新歌词区。
  child.stdin.on('error', () => {});
  child.on('close', code => {
    if (state.playing !== active) return;
    active.lyricChild = null;
    active.lyricStatus = '歌词暂不可用';
    if (code === 0) {
      try {
        active.lyricLines = parseLrc(JSON.parse(data).rawLrc);
        active.lyricIndex = lineAt(active.lyricLines, state.seconds);
        active.lyricStatus = '暂无同步歌词';
      } catch {} // 无效输出沿用取词失败提示。
    }
    draw();
  });
  child.stdin.end(JSON.stringify(track));
}

function play() {
  stop();
  state.seconds = 0;
  state.status = '缓冲中';
  const producer = spawn(process.execPath, [playerEntry,'play'],
    {detached:true, stdio:['pipe','pipe','pipe','ipc']});
  const track = queue.current;
  const active = {producer, bin:findPlayer(), decoded:false, paused:false, error:'', pending:null,
    lyricChild:null, lyricLines:[], lyricIndex:-1, lyricStatus:'正在加载歌词…'};
  state.playing = active;
  const remember = e => { active.error = clean(e.message); };
  producer.on('error', remember);
  producer.stdout.on('error', e => {
    remember(e);
    finish(active, false);
  });
  producer.stdin.on('error', remember);
  producer.stderr.setEncoding('utf8').on('data', msg => { active.error = clean(msg).slice(0,120); });
  producer.once('message', ({lyricsMatch}) => {
    if (state.playing !== active) return;
    if (lyricsMatch) fetchLyrics(active, track);
    else {
      active.lyricStatus = '音源版本未确认，暂无同步歌词';
      draw();
    }
  });
  try {
    active.cache = audioBuffer?.track(producer.stdout, () => {
      active.seekNotice = '已达缓冲上限，本曲仅顺序播放';
      if (active.pending?.restore) restorePosition(active, active.pending.from);
      draw();
    }, () => {
      active.error = '音频缓冲读写失败';
      finish(active, false);
    });
  } catch {
    audioBuffer.close();
    audioBuffer = null;
  }
  if (!active.cache) active.seekNotice = '缓冲不可用，本曲仅顺序播放';
  producer.on('close', code => {
    active.producerDone = true;
    if (code !== 0 && !active.error) active.error = '音源中断';
    if (active.drained) finishPlayer(active);
  });
  startPlayer(active, 0);
  producer.stdin.end(JSON.stringify(track));
}

function startPlayer(active, position) {
  const mpv = active.bin === 'mpv';
  const trim = `asetpts=PTS-STARTPTS,atrim=start=${position}`;
  // mpv 的时钟保留裁剪后的原时间戳；ffplay 的时钟从定位点归零。
  const args = mpv
    ? ['--no-video','--terminal=yes','--input-terminal=no','--term-status-msg=${=audio-pts} M-A:',
       ...(position ? [`--af=lavfi=graph=[${trim}]`] : []),'-']
    : ['-hide_banner','-loglevel','info','-stats','-nodisp','-autoexit','-vn',
       ...(position ? ['-af',`${trim},asetpts=PTS-STARTPTS`] : []),
       '-protocol_whitelist','pipe','-i','pipe:0'];
  const player = spawn(active.bin, args, {detached:true, stdio:['pipe',mpv ? 'pipe' : 'ignore','pipe']});
  active.player = player;
  active.drained = false;
  const current = () => state.playing === active && active.player === player;
  const remember = e => { if (current()) active.error = clean(e.message); };
  player.on('error', remember);
  player.stdin.on('error', e => { if (e.code !== 'EPIPE') remember(e); });
  if (active.cache) active.cache.attach(player.stdin);
  else active.producer.stdout.pipe(player.stdin);
  let decoded = false;
  function readClock(stream) {
    let pending = '';
    stream.setEncoding('utf8').on('data', chunk => {
      if (!current()) return;
      const lines = (pending + chunk).split(/[\r\n]/);
      pending = lines.pop().slice(-256);
      if (active.paused) return;
      for (const line of lines) {
        // mpv 的状态行可能带 ANSI 控制序列。
        const plain = mpv ? line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '') : line;
        const match = /^\s*(-?\d+(?:\.\d+)?)\s+M-A:/.exec(plain);
        if (!match) continue;
        const seconds = mpv ? Math.max(position, Number(match[1])) : position + Math.max(0, Number(match[1]));
        const index = lineAt(active.lyricLines, seconds);
        const changed = Math.floor(seconds) !== Math.floor(state.seconds) || index !== active.lyricIndex;
        state.seconds = seconds;
        active.lyricIndex = index;
        if (!decoded || changed) {
          active.decoded = decoded = true;
          active.pending = null;
          state.status = '播放中';
          draw();
        }
      }
    });
  }
  if (mpv) readClock(player.stdout);
  readClock(player.stderr);
  player.on('close', code => {
    if (!current()) return;
    if (!player.stdin.writableEnded || (code !== 0 && !(mpv && !decoded && active.pending?.restore)))
      return finish(active, false);
    // 播放器可能在 Node 报告下载退出状态之前读到 EOF。
    active.drained = {decoded, code};
    if (active.producerDone) finishPlayer(active);
  });
}

function finishPlayer(active) {
  if (state.playing !== active) return;
  if (!active.error && !active.drained.decoded && active.pending?.restore) {
    active.seekNotice = active.drained.code ? '定位未完成，保留原播放位置' : '已到音源末尾，保留原播放位置';
    restorePosition(active, active.pending.from);
    draw();
  } else finish(active, active.drained.decoded && !active.error);
}

function finish(active, ok) {
  if (state.playing !== active) return;
  const failedTitle = queue.current.song.title;
  stop(ok ? '已播完' : '播放失败');
  if (queue.advance(ok ? 'end' : 'failure')) {
    state.notice = ok ? '' : (active.error || '无法解码') + ' · 已跳过 ' + failedTitle;
    if (queue.source) searchSourceEntry();
    else play();
  } else if (!ok) {
    state.notice = (active.error || '无法解码') + ' · 无可继续播放的歌曲';
  }
  draw();
}

function seekTo(active, position, from, restore) {
  const old = active.player;
  active.player = null;
  active.drained = false;
  active.cache.attach(null);
  signal(old, 'SIGKILL');
  active.pending = {target:position, from, restore};
  if (active.paused) {
    state.seconds = position;
    active.lyricIndex = lineAt(active.lyricLines, position);
  } else {
    state.status = '定位中';
    startPlayer(active, position);
  }
}

function restorePosition(active, position) {
  seekTo(active, position, position, false);
}

function seek(delta) {
  const active = state.playing;
  if (!active?.decoded || !active.cache || active.cache.limited) return;
  const position = active.pending?.target ?? state.seconds;
  const target = Math.round(Math.max(0, position + delta) * 100) / 100;
  if (target === position) return;
  active.seekNotice = '';
  seekTo(active, target, active.pending?.from ?? position, true);
}

function togglePause() {
  const active = state.playing;
  if (!active?.decoded) return;
  active.paused = !active.paused;
  if (!active.paused && active.pending && !active.player) {
    state.status = '定位中';
    startPlayer(active, active.pending.target);
    return;
  }
  signal(active.player, active.paused ? 'SIGSTOP' : 'SIGCONT');
  state.status = active.paused ? '已暂停' : active.pending ? '定位中' : '播放中';
}

function move(delta) {
  const to = state.selected + delta;
  if (to >= state.items.length && !state.end && !state.loading) {
    startSearch(state.query, state.batch + 1);
  } else if (state.items.length) {
    state.selected = Math.max(0, Math.min(to, state.items.length-1));
  }
}

function handleKey(text, key) {
  if (key.ctrl && key.name === 'c') return process.exit(0);
  if (state.editing) {
    switch (key.name) {
      case 'return': case 'enter':
        if (!state.input.trim()) return;
        state.editing = false;
        startSearch(state.input.trim());
        break;
      case 'escape': state.editing = false; break;
      case 'backspace': state.input = [...state.input].slice(0,-1).join(''); break;
      default:
        if (key.ctrl && key.name === 'u') state.input = '';
        else if (text && !key.ctrl && !key.meta && !text.includes('\x1b')) state.input += clean(text);
    }
  } else {
    const pressed=key.name || text;
    if (!key.ctrl && !key.meta && (text==='f' || text==='F')) {
      const view=discovery.view;
      const entry=text==='f'?(state.playing && queue.current):view?view.items[view.selected]:state.items[state.selected];
      const result=discovery.toggle(entry);
      if (view) discovery.feedback(result);
      else state.notice=result;
      draw();
      return;
    }
    // readline 也会给单独的 Esc 标记 meta，仍须交给当前页面处理。
    if (!key.ctrl && (!key.meta || key.sequence==='\x1b') && discovery.handle(pressed,state.size)) {
      draw();
      return;
    }
    switch (pressed) {
      case 'q': return process.exit(0);
      case '/': discovery.close(); state.editing = true; state.input = ''; break;
      case 'up': case 'k': move(-1); break;
      case 'down': case 'j': move(1); break;
      case 'left': case 'p': move(-state.size); break;
      case 'right': case 'n': move(state.size - state.selected % state.size); break;
      case 'return': case 'enter':
        cancelSourceSearch();
        queue.source = null;
        queue.playQueue(state,()=>{
          state.notice = '';
          play();
        });
        break;
      case 'space': togglePause(); break;
      case '<': case '>': seek(text === '<' ? -seekStep : seekStep); break;
      case 'm': queue.changeMode(); break;
      case 's': stop(); state.notice = ''; break;
      case 'u':
        if (text !== 'u') return;
        startUpdate();
        break;
      case 'escape':
        if (!state.update || state.update.child) return;
        state.update = null;
        break;
      case '[': case ']':
        if (queue.advance(text === '[' ? 'prev' : 'next')) {
          state.notice = '';
          if (queue.source) searchSourceEntry();
          else play();
        }
        break;
      default: return;
    }
  }
  draw();
}

process.on('exit', () => {
  stop();
  discovery.close();
  audioBuffer?.close();
  signal(state.loading?.child, 'SIGKILL');
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
});
for (const sig of ['SIGTERM','SIGHUP','SIGINT']) process.on(sig, () => process.exit(0));
process.stdout.on('error', () => process.exit(1));
process.stderr.on('resize', draw);
readline.emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
process.stdin.on('keypress', handleKey);
process.stdin.on('end', () => process.exit(0));
if (initial) startSearch(initial);
draw();
