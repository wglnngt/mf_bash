'use strict';

const {spawn} = require('node:child_process');
const {join} = require('node:path');
const {statSync} = require('node:fs');
const readline = require('node:readline');
const {Queue} = require('./ui-queue');
const {screen, clean, pageSize} = require('./ui-screen');
const {parseLrc, lineAt} = require('./lyric');
const playerEntry = join(__dirname, '..', '..', 'mf.js');
const updateEntry = join(__dirname, '..', 'plugins', 'update-plugins.js');

// Termux 上 ffplay 缺少可用音频后端，mpv 可正常出声；两者都支持 stdin 管道播放。
function findPlayer() {
  for (const name of ['mpv','ffplay'])
    for (const dir of (process.env.PATH||'').split(':')) {
      try { if (statSync(join(dir,name)).isFile()) return name; } catch {}
    }
  return 'ffplay';
}

function playerCommand() {
  const bin = findPlayer();
  const args = bin === 'mpv'
    // --term-status-msg 复刻 ffplay -stats 的“秒数 M-A:”进度行，供进度条和歌词解析。
    ? ['--no-video','--terminal=yes','--input-terminal=no',
       '--term-status-msg=${=time-pos} M-A:','-']
    : ['-hide_banner','-loglevel','info','-stats','-nodisp',
       '-autoexit','-vn','-protocol_whitelist','pipe','-i','pipe:0'];
  return {bin, args};
}

const [source, initial] = process.argv.slice(2);
const queue = new Queue();
const state = {
  queue, source, query:'', input:'', editing:!initial, loading:null,
  selected:0, items:[], size:1, batch:0, end:true,
  playing:null, status:'待播放', seconds:0, notice:'', update:null
};

function draw() {
  const {columns=80, rows=24} = process.stderr;
  state.size = pageSize(rows, Boolean(state.playing));
  process.stdout.write(screen(state, columns, rows));
}

// 独立进程组覆盖 mf.js 启动的插件进程。只对本程序仍持有的组发信号。
function signal(child, name) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, name); }
  catch (e) { if (e.code !== 'ESRCH') throw e; }
}

function startSearch(query, page = 1) {
  signal(state.loading?.child, 'SIGKILL');
  const child = spawn(process.execPath, [playerEntry,'search',source,query,String(page)],
    {detached:true, stdio:['ignore','pipe','pipe']});
  state.loading = {child,page};
  state.notice = '';
  if (page === 1) {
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
  const active = state.playing;
  state.playing = null;
  state.status = status;
  if (!active) return;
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
  const opts = {detached:true, stdio:['pipe','pipe','pipe']};
  const producer = spawn(process.execPath, [playerEntry,'play'],
    {...opts, stdio:[...opts.stdio,'ipc']});
  const {bin:playerBin, args:playerArgs} = playerCommand();
  const player = spawn(playerBin, playerArgs, opts);
  const track = queue.current;
  const active = {player, producer, decoded:false, paused:false, error:'',
    lyricChild:null, lyricLines:[], lyricIndex:-1, lyricStatus:'正在加载歌词…'};
  state.playing = active;
  const remember = e => { active.error = clean(e.message); };
  producer.on('error', remember);
  player.on('error', remember);
  producer.stdin.on('error', remember);
  player.stdin.on('error', e => { if (e.code !== 'EPIPE') remember(e); });
  producer.stderr.setEncoding('utf8').on('data', msg => { active.error = clean(msg).slice(0,120); });
  producer.once('message', ({lyricsMatch}) => {
    if (state.playing !== active) return;
    if (lyricsMatch) fetchLyrics(active, track);
    else {
      active.lyricStatus = '音源版本未确认，暂无同步歌词';
      draw();
    }
  });
  producer.stdin.end(JSON.stringify(track));
  producer.stdout.pipe(player.stdin);
  let pending = '';
  player.stderr.setEncoding('utf8').on('data', chunk => {
    if (state.playing !== active) return;
    const lines = (pending + chunk).split(/[\r\n]/);
    pending = lines.pop().slice(-256);
    if (active.paused) return;
    for (const line of lines) {
      // mpv 的状态行带 ANSI 控制序列，去掉后再匹配进度秒数。
      const plain = line.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
      const match = /(-?\d+\.\d+)\s+M-A:/.exec(plain);
      if (!match) continue;
      const seconds = Math.max(0, Number(match[1]));
      const index = lineAt(active.lyricLines, seconds);
      const changed = Math.floor(seconds) !== Math.floor(state.seconds) || index !== active.lyricIndex;
      state.seconds = seconds;
      active.lyricIndex = index;
      if (!active.decoded || changed) {
        active.decoded = true;
        state.status = '播放中';
        draw();
      }
    }
  });
  producer.on('close', code => {
    if (code !== 0 && !active.error) active.error = '音源中断';
  });
  player.on('close', code => {
    // 主动停止或切歌后，旧进程的退出事件不能推进当前队列。
    if (state.playing !== active) return;
    const ok = code === 0 && active.decoded && !active.error;
    const failedTitle = queue.current.song.title;
    stop(ok ? '已播完' : '播放失败');
    if (queue.advance(ok ? 'end' : 'failure')) {
      state.notice = ok ? '' : (active.error || '无法解码') + ' · 已跳过 ' + failedTitle;
      play();
    } else if (!ok) {
      state.notice = (active.error || '无法解码') + ' · 无可继续播放的歌曲';
    }
    draw();
  });
}

function togglePause() {
  const active = state.playing;
  if (!active?.decoded) return;
  active.paused = !active.paused;
  signal(active.player, active.paused ? 'SIGSTOP' : 'SIGCONT');
  signal(active.producer, active.paused ? 'SIGSTOP' : 'SIGCONT');
  state.status = active.paused ? '已暂停' : '播放中';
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
    switch (key.name || text) {
      case 'q': return process.exit(0);
      case '/': state.editing = true; state.input = ''; break;
      case 'up': case 'k': move(-1); break;
      case 'down': case 'j': move(1); break;
      case 'left': case 'p': move(-state.size); break;
      case 'right': case 'n': move(state.size - state.selected % state.size); break;
      case 'return': case 'enter':
        if (!state.items.length) return;
        queue.select(state.items, state.selected);
        state.notice = '';
        play();
        break;
      case 'space': togglePause(); break;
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
        if (queue.advance(text === '[' ? 'prev' : 'next')) { state.notice = ''; play(); }
        break;
      default: return;
    }
  }
  draw();
}

process.on('exit', () => {
  stop();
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
