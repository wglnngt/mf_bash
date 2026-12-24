'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {mkdtempSync,rmdirSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {inspect}=require('node:util');

const code=String.raw`
  const assert=require('node:assert/strict');
  const {Writable,PassThrough}=require('node:stream');
  const {EventEmitter}=require('node:events');
  const readline=require('node:readline');
  const parseKeys=readline.emitKeypressEvents;
  readline.emitKeypressEvents=()=>{};
  process.stdin.setRawMode=()=>{};
  const track={id:'netease',song:{id:1,title:'甲',duration:30}};
  const next={id:'netease',song:{id:2,title:'乙',duration:30}};
  const events=[],searches=[];
  const producers=[],players=[];
  const {existsSync}=require('node:fs');
  const fs=require('node:fs');
  const {readFileSync}=require('node:fs');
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
    else if(args[1]==='discover') queueMicrotask(()=>{
      assert.equal(args[2],'netease');
      const rec=(id,title)=>({id:'netease',item:{id,title}});
      const playlist=process.env.MF_UI_TEST_CASE?.startsWith('discovery-next')?
        [{id:'netease',song:{id:11,title:'北',duration:30}},
         {id:'netease',song:{id:12,title:'南',duration:30}},
         {id:'netease',song:{id:13,title:'东',duration:30}}]:
        [{...next,song:{...next.song,artist:'原列表歌手'}}];
      const items=args[3]==='recommend'?[rec('a','推荐甲'),rec('b','推荐乙')]:args[3]==='playlist'?playlist:[];
      proc.stdout.end(JSON.stringify({items,end:true}));
      proc.close();
    });
    else if(args[1]==='search') queueMicrotask(()=>{
      searches.push(args.slice(2));
      const items=args[3]==='乙'?[{id:'netease',song:{id:3,title:'乙'}},
        {id:'kuwo',song:{id:2,title:'乙'}},{id:'netease',song:{id:'2',title:'乙',artist:'匹配歌手'}}]:
        args[3]==='北'?[{id:'netease',song:{id:21,title:'北'}}]:
        args[3]==='南'?[{id:'netease',song:{id:22,title:'南'}}]:
        args[3]==='东'?[{id:'netease',song:{id:23,title:'东'}}]:[track,next];
      proc.stdout.end(JSON.stringify({items,end:true}));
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
    if (process.env.MF_UI_TEST_CASE==='discovery') {
      await new Promise(resolve=>setImmediate(resolve));
      const step=async (key,text=key)=>{
        tap(key,text);
        await new Promise(resolve=>setImmediate(resolve));
      };
      await step('d');
      assert.match(frame(),/推荐甲/);
      await step('r');
      assert.match(frame(),/随便听听/);
      assert.match(frame(),/缓冲中/);
      assert.equal(producers.length,2);
      assert.equal(players.length,2);
      await step('return');
      assert.deepEqual(searches,[['netease','固定查询','1'],['netease','乙','1']]);
      assert.match(frame(),/随便听听/);
      assert.doesNotMatch(frame(),/同平台搜索|匹配歌手/);
      assert.match(frame(),/1 项/);
      assert.equal(producers.length,3);
      assert.equal(players.length,3);
      await step('f','f');
      assert.match(frame(),/加入「我喜欢」/);
      await step('f','F');
      await step('l');
      assert.match(frame(),/我喜欢/);
      assert.equal(JSON.parse(readFileSync(process.env.XDG_DATA_HOME+'/mf_bash/library.json','utf8')).favorites.length,2);
      await step('f','F');
      assert.match(frame(),/已取消收藏/);
      assert.equal(producers.length,3);
      assert.equal(events.length,4,'换曲只停止上一首的播放进程');
      await step('escape');
      assert.match(frame(),/随便听听/);
      await step('escape');
      assert.match(frame(),/推荐歌单/);
      await step('escape');
      assert.match(frame(),/固定查询/);
      await step('down');
      await step('f','F');
      await step('l');
      assert.match(frame(),/我喜欢/);
      const keys=new PassThrough();
      parseKeys(keys);
      const escaped=require('node:events').once(keys,'keypress');
      keys.write('\x1b');
      const [text,key]=await escaped;
      assert.equal(key.name,'escape');
      process.stdin.emit('keypress',text,key);
      assert.match(frame(),/固定查询/);
      assert.match(frame(),/^3  2 +乙/m);
      assert.equal(events.length,4);
      return;
    }
    if (process.env.MF_UI_TEST_CASE?.startsWith('discovery-next')) {
      await new Promise(resolve=>setImmediate(resolve));
      const step=async (key,text=key)=>{
        tap(key,text);
        await new Promise(resolve=>setImmediate(resolve));
      };
      const finish=async i=>{
        clock(players[i],'1.0');
        producers[i].stdout.end('完整音频');
        await onceEnd(players[i].stdin);
        players[i].close();
        producers[i].close(0);
        await new Promise(resolve=>setImmediate(resolve));
      };
      await step('d');
      await step('return');
      assert.match(frame(),/3 项/);
      await step('return');
      assert.deepEqual(searches.at(-1),['netease','北','1']);
      assert.equal(producers.length,2);
      if (process.env.MF_UI_TEST_CASE==='discovery-next-random') {
        await step('m');
        await finish(1);
        assert.equal(producers.length,3);
        assert.ok(['南','东'].includes(searches.at(-1)[1]),'随机模式续查来源清单的其它歌曲');
        return;
      }
      await finish(1);
      assert.deepEqual(searches.at(-1),['netease','南','1'],'播放完续查来源清单下一首');
      assert.equal(producers.length,3);
      assert.equal(players.length,3);
      await finish(2);
      assert.deepEqual(searches.at(-1),['netease','东','1']);
      assert.equal(producers.length,4);
      await finish(3);
      assert.equal(producers.length,4,'顺序播放到来源清单末尾停止');
      assert.equal(searches.length,4);
      return;
    }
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

test('UI 保留定位行为；发现选曲接入播放器，播放完按播放模式续查来源清单',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'mf-ui-test-'));
  try {
    for (const player of ['ffplay','mpv']) {
      const modes=player==='mpv'?['seek','end','end-error','discovery','discovery-next','discovery-next-random']:
        ['seek','end','discovery','discovery-next','discovery-next-random'];
      for (const mode of modes) {
        const proc=spawn(process.execPath,['-e',code],{
          cwd:join(__dirname,'..'),env:{...process.env,MF_UI_TEST_PLAYER:player,MF_UI_TEST_CASE:mode,MF_UI_TEST_BUFFER:join(dir,'audio'),XDG_DATA_HOME:join(dir,player+'-'+mode)},
          stdio:['pipe','ignore','pipe'],timeout:5000
        });
        let stderr='';
        proc.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
        const [status,signal]=await once(proc,'close');
        assert.equal(status,0,player+'/'+mode+': '+(stderr||inspect(signal)));
      }
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
