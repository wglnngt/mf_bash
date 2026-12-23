'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {mkdtempSync,rmdirSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {inspect}=require('node:util');

const code=String.raw`
  const assert=require('node:assert/strict');
  const {Writable,PassThrough}=require('node:stream');
  const {EventEmitter}=require('node:events');
  const readline=require('node:readline');
  readline.emitKeypressEvents=()=>{};
  process.stdin.setRawMode=()=>{};
  const track={id:'netease',song:{id:1,title:'甲',duration:30}};
  const next={id:'netease',song:{id:2,title:'乙',duration:30}};
  const events=[];
  const producers=[],players=[];
  const {existsSync}=require('node:fs');
  const fs=require('node:fs');
  const mpv=process.env.MF_UI_TEST_PLAYER==='mpv';
  // 两个播放器都可用时必须优先选 mpv；无 mpv 时保留 ffplay。
  process.env.PATH='/fixture-bin';
  fs.accessSync=path=>{
    if (path!=='/fixture-bin/ffplay' && !(mpv && path==='/fixture-bin/mpv')) throw Error('not found');
  };
  fs.statSync=()=>({isFile:()=>true});
  let pid=100000;
  function child() {
    const proc=new EventEmitter();
    proc.pid=++pid; proc.exitCode=proc.signalCode=null;
    proc.stdout=new PassThrough(); proc.stderr=new PassThrough();
    proc.chunks=[];
    proc.stdin=new Writable({write(chunk,_,done){proc.chunks.push(chunk);done();}});
    proc.close=(code=0)=>{proc.exitCode=code;proc.emit('close',code);};
    return proc;
  }
  process.kill=(id,signal)=>{events.push([-id,signal]);};
  function frame() {return output.trimEnd().split('\n\n').at(-1);}
  let output='';
  process.stdout.write=value=>{output+=value;return true;};
  function tap(key,text=key) {process.stdin.emit('keypress',text,{name:key});}
  function clock(player, seconds) {
    (mpv ? player.stdout : player.stderr).write(mpv ? '\x1b[K'+seconds+' M-A:\n' : '  '+seconds+' M-A:\r');
  }
  const spawn=require('node:child_process');
  spawn.spawn=(cmd,args)=>{
    const proc=child();
    if (['mpv','ffplay'].includes(cmd)) {
      assert.equal(cmd,mpv?'mpv':'ffplay');
      if(mpv) {
        assert.ok(args.includes('--term-status-msg='+String.fromCharCode(36)+'{=audio-pts} M-A:'));
        assert.equal(args.at(-1),'-');
      } else assert.equal(args.at(-1),'pipe:0');
      proc.args=args;players.push(proc);
    }
    else if (args[1]==='play') producers.push(proc);
    else if(args[1]==='lyric') queueMicrotask(()=>{
      proc.stdout.end(JSON.stringify({rawLrc:'[00:02]之前\n[00:07]之后'}));
      proc.close();
    });
    else if(args[1]==='search') queueMicrotask(()=>{
      proc.stdout.end(JSON.stringify({items:[track,next],end:true}));
      proc.close();
    });
    else throw Error('unexpected process');
    return proc;
  };
  (async()=>{
    const rawBuffer=process.env.MF_UI_TEST_BUFFER;
    process.argv=[process.execPath,'ui.js','netease','固定查询',rawBuffer];
    require('./src/ui/ui');
    await new Promise(resolve=>setImmediate(resolve));
    tap('return');
    const [producer]=producers;
    const [player]=players;
    assert.equal(producers.length,1);
    clock(player,mpv?'2':'2.0');
    if (process.env.MF_UI_TEST_CASE==='seek') {
      producer.emit('message',{lyricsMatch:true});
      producer.stdout.write('音频开头');
      assert.equal(existsSync(rawBuffer),false,'缓冲文件打开后即从目录移除');
      tap('space',' ');
      tap(undefined,'>');
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(frame(),/已暂停/);
      assert.match(frame(),/00:07/);
      assert.match(frame(),/4  之后/);
      assert.equal(players.length,1,'暂停定位不能出声');
      tap('space',' ');
      assert.equal(players.length,2);
      assert.ok(players[1].args.some(arg=>arg.includes('atrim=start=7')));
      player.close();
      clock(players[1],mpv?'7.1':'0.1');
      assert.match(frame(),/00:07/,'同一位置不能加两次跳转偏移');
      tap(undefined,'<');
      tap(undefined,'<');
      assert.ok(!players.at(-1).args.some(arg=>arg.startsWith('-af') || arg.startsWith('--af')),'连续快退停在曲首');
      assert.equal(producers.length,1,'定位只替换播放进程');
      producer.stdout.end('音频结尾');
      await onceEnd(players.at(-1).stdin);
      assert.equal(Buffer.concat(players.at(-1).chunks).toString(),'音频开头音频结尾');
      tap('s');
      players.at(-1).close(); producer.close();
      assert.equal(producers.length,1);
      return;
    }
    if (['end','end-error'].includes(process.env.MF_UI_TEST_CASE)) {
      producer.stdout.end('试听片段');
      tap(undefined,'>');
      tap(undefined,'>');
      assert.ok(players.at(-1).args.some(arg=>arg.includes('atrim=start=12')));
      const beyond = players.at(-1);
      await onceEnd(beyond.stdin);
      const failed=process.env.MF_UI_TEST_CASE==='end-error';
      beyond.close(failed?2:0); producer.close();
      assert.match(frame(),failed?/定位未完成/:/已到音源末尾/);
      assert.ok(players.at(-1).args.some(arg=>arg.includes('atrim=start=2')));
      assert.equal(producers.length,1);
      tap('s');
      return;
    }
    if (process.env.MF_UI_TEST_CASE==='unavailable') {
      tap(undefined,'>');
      assert.match(frame(),/缓冲不可用/);
      assert.equal(players.length,1);
    }
    tap('space',' ');
    clock(player,'3.0');
    assert.match(frame(),/已暂停/);
    assert.match(frame(),/00:02/);
    tap('space',' ');
    assert.deepEqual(events,[[player.pid,'SIGSTOP'],[player.pid,'SIGCONT']]);
    producer.stdout.end('完整音频');
    await onceEnd(player.stdin);
    player.close();
    assert.equal(players.length,1,'须先等到生产者退出状态');
    if(process.env.MF_UI_TEST_CASE==='failure') {
      producer.stderr.write('音源续传响应不匹配');
      producer.close(1);
      assert.match(frame(),/已跳过 甲/);
    } else {
      producer.close(0);
      assert.doesNotMatch(frame(),/已跳过/);
    }
    assert.equal(players.length,2);
    assert.match(frame(),/乙  ·/);
    tap('s');
    players[1].close(); producers[1].close();
    assert.equal(players.length,2,'手动停止后的退出事件不能推进队列');
  })().catch(error=>{console.error(error);process.exitCode=1;});
  function onceEnd(output) {return new Promise(resolve=>output.once('finish',resolve));}
`;

test('UI 只暂停播放器，等两端结束后区分正常推进与续传失败，手动停止不推进',async()=>{
  for(const player of ['ffplay','mpv']) for(const mode of ['success','failure','unavailable']) {
    const proc=spawn(process.execPath,['-e',code],{
      cwd:join(__dirname,'..'),env:{...process.env,MF_UI_TEST_PLAYER:player,MF_UI_TEST_CASE:mode,MF_UI_TEST_BUFFER:'./src/ui/absent/audio'},
      stdio:['pipe','ignore','pipe'],timeout:5000
    });
    let stderr='';
    proc.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
    const [status,signal]=await once(proc,'close');
    assert.equal(status,0,player+'/'+mode+': '+(stderr||inspect(signal)));
  }
});

test('键入 < 和 > 在同一音源定位，保留暂停和歌词，不留下具名缓存',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mf-ui-test-'));
  try {
    for (const player of ['ffplay','mpv']) for (const mode of player==='mpv'?['seek','end','end-error']:['seek','end']) {
      const proc=spawn(process.execPath,['-e',code],{
        cwd:join(__dirname,'..'),env:{...process.env,MF_UI_TEST_PLAYER:player,MF_UI_TEST_CASE:mode,MF_UI_TEST_BUFFER:join(dir,'audio')},
        stdio:['pipe','ignore','pipe'],timeout:5000
      });
      let stderr='';
      proc.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
      const [status,signal]=await once(proc,'close');
      assert.equal(status,0,player+'/'+mode+': '+(stderr||inspect(signal)));
    }
  } finally {rmdirSync(dir);}
});
