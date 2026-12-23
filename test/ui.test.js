'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Queue, modes } = require('../src/ui/ui-queue');
const { screen, fit, pageSize } = require('../src/ui/ui-screen');
const { parseLrc, lineAt } = require('../src/ui/lyric');

test('选歌时保留已加载的全部条目，后续翻页和新搜索不改变队列', () => {
  const q = new Queue();
  const results = ['甲','乙','丙'];
  q.select(results,1);
  results.push('丁');
  results.splice(0,results.length,'另一次搜索');
  assert.deepEqual(q.items,['甲','乙','丙']);
  assert.equal(q.current,'乙');
  assert.ok(q.advance('end'));
  assert.equal(q.current,'丙');
  assert.equal(q.advance('end'),false);
});

test('随机播放每轮不重不漏，上一首可以按原路径返回', () => {
  const q = new Queue();
  q.select([0,1,2,3,4],2);
  q.changeMode();
  assert.equal(modes[q.mode],'随机播放');
  for (let i=0; i<4; i++) {
    const played = new Set([q.current]);
    for (let j=1; j<5; j++) {
      assert.ok(q.advance('end'));
      played.add(q.current);
    }
    assert.equal(played.size,5);
    const previous = q.current;
    q.advance('end');
    assert.notEqual(q.current,previous);
    const next = q.current;
    q.advance('prev');
    assert.equal(q.current,previous);
    q.advance('next');
    assert.equal(q.current,next);
  }
});

test('单曲循环只重复成功曲目，手动切歌有效，列表循环首尾相接', () => {
  const q = new Queue();
  q.select(['甲','乙','丙'],0);
  q.changeMode();
  q.changeMode();
  assert.equal(modes[q.mode],'单曲循环');
  assert.ok(q.advance('end'));
  assert.equal(q.current,'甲');
  q.advance('failure');
  assert.equal(q.current,'乙');
  q.advance('next');
  assert.equal(q.current,'丙');
  q.changeMode();
  assert.equal(modes[q.mode],'列表循环');
  q.advance('end');
  assert.equal(q.current,'甲');
  q.advance('prev');
  assert.equal(q.current,'丙');
  q.changeMode();
  assert.equal(modes[q.mode],'顺序播放');
});

test('空队列和所有来源失败时停止，单首列表也不会失败重试', () => {
  for (let mode=0; mode<4; mode++) {
    const q = new Queue();
    q.mode = mode;
    assert.equal(q.advance('next'),false);
    for (const items of [['甲'],['甲','乙','丙']]) {
      q.select(items,0);
      for (let i=1; i<items.length; i++) assert.ok(q.advance('failure'));
      assert.equal(q.advance('failure'),false);
    }
  }
});

test('终端中文列对齐，外部文本不能插入终端控制序列', () => {
  assert.equal(fit('歌A手',4),'歌A ');
  const queue = new Queue();
  const items = [{id:'kuwo',song:{title:'歌曲\x1b[2J\n测试',artist:'歌手'}}];
  queue.select(items,0);
  const state = {items,queue,source:'kuwo',query:'测试',selected:0,playing:{},seconds:65,status:'已暂停'};
  for (const [width,height] of [[42,12],[94,23]]) {
    state.size = pageSize(height,true);
    const rendered = screen(state,width,height);
    assert.doesNotMatch(rendered,/\x1b/);
    assert.match(rendered,/已暂停   顺序播放/);
    assert.match(rendered,/01:05  ·+  --:--/);
    assert.doesNotMatch(rendered,/%/);
    assert.equal(rendered.trimEnd().split('\n').length,height-1);
    assert.equal(rendered.includes('专辑'),width === 94);
  }
});

test('进度条在当前队列曲名下方，宽窄屏都保留时间和百分比', () => {
  const queue = new Queue();
  queue.select([{id:'kugou',song:{title:'播放曲目',duration:130}}],0);
  const state = {items:[],queue,source:'all',query:'新搜索',selected:0,playing:{},seconds:65,status:'已暂停'};
  for (const [width,height] of [[42,12],[94,23]]) {
    state.size = pageSize(height,true);
    const lines = screen(state,width,height).split('\n');
    const title = lines.findIndex(line => line.includes('播放曲目'));
    const bar = lines[title+1].slice(1);
    assert.equal(bar.length,width-1);
    assert.match(bar,/^  01:05  ━+●─+  02:10   50%$/);
    assert.ok(Math.abs(bar.split('━').length - bar.split('─').length) <= 1);
    assert.equal(lines[height-2].includes('停止'),true);
  }
});

test('切歌重置进度，超出标注时长不溢出，无效时长不显示比例', () => {
  const queue = new Queue();
  queue.select([{id:'kuwo',song:{title:'甲',duration:60}},{id:'kuwo',song:{title:'乙',duration:80}}],0);
  const state = {items:[],queue,source:'kuwo',selected:0,playing:{},seconds:62,status:'播放中',size:1};
  const render = () => screen(state,42,12);
  assert.match(render(),/01:02  ━+●  01:00  100%/);
  queue.advance('next');
  state.seconds = 0;
  assert.match(render(),/00:00  ●─+  01:20    0%/);
  for (const duration of [0,-1,null,NaN,Infinity]) {
    queue.current.song.duration = duration;
    assert.match(render(),/00:00  ·+  --:--/);
    assert.doesNotMatch(render(),/%/);
  }
});

test('LRC 支持重复时间标签、毫秒偏移、空行以及同秒换行', () => {
  const raw = '\ufeff[ti:测试]\r\n[00:07][00:02.5]甲\r\n[00:02.75]乙\r\n' +
    '[00:02.750]同一时刻重复内容\r\n[00:05.250]\r\n[00:06:4]丙\r\n[offset:+250]';
  const lines = parseLrc(raw);
  assert.deepEqual(lines, [
    {start:2250, text:'甲'},
    {start:2500, text:'乙'},
    {start:5000, text:''},
    {start:6150, text:'丙'},
    {start:6750, text:'甲'}
  ]);
  assert.equal(lineAt(lines,2.249),-1);
  assert.equal(lineAt(lines,2.25),0);
  assert.equal(lineAt(lines,2.499),0);
  assert.equal(lineAt(lines,2.5),1);
  assert.equal(lines[lineAt(lines,5)].text,'');
  assert.equal(lines[lineAt(lines,7)].text,'甲');
  for (const raw of ['', '纯文本', '[ti:测试]\n[00:00.1]  ']) assert.deepEqual(parseLrc(raw),[]);
  assert.deepEqual(parseLrc('[offset:-500]\n[00:01.01]甲'),[{start:1510, text:'甲'}]);
});

test('全屏歌词位于进度条下，最小尺寸仍保留歌曲与按键，宽屏预告下一行', () => {
  const items = [{id:'qq',song:{title:'播放曲目',duration:120}}];
  const queue = new Queue();
  queue.select(items,0);
  const playing = {lyricLines:parseLrc('[00:10.20]当前歌词\n[00:10.80]下一行歌词\x1b[2J'),lyricIndex:0};
  const state = {items,queue,source:'qq',query:'测试',selected:0,playing,seconds:10.5,status:'已暂停'};
  for (const [width,height] of [[42,12],[42,13],[94,14],[94,23]]) {
    state.size = pageSize(height,true);
    const rendered = screen(state,width,height);
    const rows = rendered.trimEnd().split('\n');
    const bar = rows.findIndex(row => row.includes('00:10') && row.includes('02:00'));
    assert.match(rows[bar + 1],/^4  当前歌词/);
    assert.equal(rendered.includes('下一行歌词'),height >= 14);
    assert.match(rendered,/已暂停/);
    assert.match(rendered,/停止/);
    assert.match(rendered,/> 1/);
    assert.doesNotMatch(rendered,/\x1b/);
    assert.equal(rows.length,height-1);
  }
  state.size = pageSize(12,true);
  Object.assign(playing,{lyricLines:[],lyricIndex:-1,lyricStatus:'歌词暂不可用'});
  assert.match(screen(state,42,12),/歌词暂不可用/);
  state.playing = null;
  assert.doesNotMatch(screen(state,42,12),/当前歌词|下一行歌词|歌词暂不可用/);
});

test('更新状态在刷新和搜索时保留，最小窗口仍显示播放时钟、歌词与快捷键', () => {
  const items = [{id:'kuwo',song:{title:'播放曲目',duration:120}}];
  const queue = new Queue();
  queue.select(items,0);
  const playing = {lyricLines:parseLrc('[00:01]歌词示例'),lyricIndex:0};
  const state = {items,queue,source:'kuwo',query:'测试',selected:0,playing,
    status:'播放中',seconds:7,notice:'部分来源不可用',
    update:{style:5,text:'正在更新插件…'}};
  for (const [width,height] of [[42,12],[52,13],[94,23]]) {
    state.size = pageSize(height,true);
    const rendered = screen(state,width,height);
    assert.match(rendered,/正在更新插件…/);
    assert.match(rendered,/00:07/);
    assert.match(rendered,/歌词示例/);
    assert.match(rendered,/u ?更新/);
    assert.match(rendered,/(?:<>±5秒|< > 快退\/快进 5秒)/);
    assert.match(rendered,/s ?停止/);
    assert.match(rendered,/q ?退出/);
    assert.equal(rendered.trimEnd().split('\n').length,height-1);
    if (height > 12) assert.match(rendered,/部分来源不可用/);
  }
  state.editing = true;
  state.input = 'u';
  state.loading = {page:2};
  state.update = {style:4,text:'酷我音乐 1.9.48 → 1.9.49 · 重启生效'};
  const rendered = screen(state,94,23);
  assert.match(rendered,/搜索 › u▏/);
  assert.match(rendered,/正在加载第 2 批结果/);
  assert.match(rendered,/酷我音乐 1\.9\.48 → 1\.9\.49 · 重启生效/);
});
