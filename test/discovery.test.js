'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {callPlugin}=require('../src/plugins/plugin-store');
const {request}=require('../src/plugins/net');
const {discoveryArgs}=require('../src/plugins/discovery');
const {openLibrary}=require('../src/ui/library');
const {createDiscovery}=require('../src/ui/discovery-view');
const {Queue}=require('../src/ui/ui-queue');

const tmp=t=>{
  const dir=fs.mkdtempSync(join(tmpdir(),'mf-discovery-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
};
const rec=(id,title)=>({id:'netease',item:{id,title}});
const track=(id,title)=>({id:'netease',song:{id,title}});

test('歌单、榜单和收藏先按高亮搜索，随机首批只提交一次，返回不启动播放',t=>{
  const queues=[],calls=[];
  const a=track(1,'甲'),b=track(2,'乙'),c=track(3,'丙');
  const queue=new Queue();
  const library=openLibrary(tmp(t),{
    queue,
    lookup:(id,key)=>[a,b,c].find(x=>x.id===id && String(x.song.id)===key),
    play(){ queues.push(queue); }
  });
  library.toggle(a);
  library.toggle(c);
  const ui=createDiscovery({source:'netease',library,random:()=>0,draw(){},
    load(source,op,item,page,done){calls.push({source,op,item,page,done});}});
  const tap=key=>ui.handle(key,2);
  const reply=(items,end=true)=>calls.at(-1).done(null,{items,end});
  const checkSearch=title=>{
    const {source,op,item,page}=calls.at(-1);
    assert.deepEqual({source,op,item,page},{source:'netease',op:'search',item:title,page:1});
  };
  tap('d'); reply([rec('x','推荐')]); tap('return'); reply([a,b],false);
  assert.equal(queues.length,0);
  tap('down'); tap('return');
  checkSearch('乙');
  assert.equal(queues.length,0,'搜索返回前不更换队列');
  reply([b,a]);
  assert.deepEqual(queues[0].current,b);
  tap('down'); reply([c]);
  assert.deepEqual(queues[0].items,[b]);
  tap('b'); reply([rec('y','榜单')]); tap('return'); reply([c,b]);
  tap('enter');
  checkSearch('丙');
  reply([c,b]);
  assert.deepEqual(queues[1].current,c);
  assert.equal(queues[1].advance('failure'),false);
  tap('l'); tap('down'); tap('return');
  checkSearch('甲');
  reply([a,c]);
  assert.deepEqual(queues[2].current,a);
  tap('r'); reply([a,b,c],false);
  assert.deepEqual(queues[3].items,[b,c,a]);
  assert.equal(queues[3].index,0);
  assert.equal(queues[3].advance('failure'),true);
  assert.deepEqual(queues[3].current,c);
  assert.equal(queues[3].advance('failure'),true);
  assert.deepEqual(queues[3].current,a);
  assert.equal(queues[3].advance('failure'),false);
  tap('right'); tap('down'); reply([a]);
  tap('r'); const cancelled=calls.at(-1);
  tap('l'); cancelled.done(null,{items:[c],end:true});
  tap('escape'); reply([a,b]);
  assert.equal(queues.length,4);
});

test('playQueue 只使用库内匹配项，跳过缺失项，未匹配时保留原播放',t=>{
  const queue=new Queue(), started=[];
  const a=track(1,'甲'), b=track(2,'乙'), c=track(3,'丙');
  const library=openLibrary(tmp(t),{
    queue,lookup:(id,key)=>[a,c].find(x=>x.id===id && String(x.song.id)===key),
    play(){ started.push(queue.current); }
  });
  queue.select([b],0);
  const candidate={items:[{...a,id:'kuwo'},b],selected:0};
  assert.equal(library.playQueue(candidate),false);
  assert.equal(queue.current,b);
  candidate.items=[a,b];
  candidate.selected=1;
  assert.equal(library.playQueue(candidate),false);
  assert.deepEqual(started,[]);
  candidate.items=[a,b,track('3','平台副本')];
  assert.equal(library.playQueue(candidate),true);
  assert.deepEqual(queue.items,[a,c]);
  assert.equal(queue.current,c);
  assert.equal(candidate.items[candidate.selected],b);
  queue.changeMode(); queue.changeMode(); queue.changeMode();
  candidate.items=[a,b];
  assert.equal(library.playQueue(candidate),true);
  assert.equal(queue.mode,3);
  assert.deepEqual(started,[c,a]);
});

test('搜索结果按歌名、演唱者、专辑优先级选择，并跳过无效项直到可播放',t=>{
  const requested={id:'kuwo',song:{id:2,title:'独上西楼',artist:'邓丽君',album:'邓丽君 4 in 1 珍藏集'}};
  const exact={...requested,song:{...requested.song,id:3}};
  const second={...requested,song:{...requested.song,id:4}};
  const albumOnly={...requested,song:{...requested.song,id:5,album:'别的专辑'}};
  const artistOnly={...requested,song:{...requested.song,id:6,artist:'蔡琴',album:'别的专辑'}};
  const invalid={...exact,song:{...exact.song,id:{}}};
  const queue=new Queue(), calls=[], started=[];
  let allowed=null;
  const songs={3:exact,4:second,5:albumOnly,6:artistOnly};
  const library=openLibrary(tmp(t),{
    queue,
    lookup(id,key) { return id==='kuwo' && (!allowed || allowed.has(key)) ? songs[key] : null; },
    play(){ started.push(queue.current); }
  });
  const ui=createDiscovery({source:'kuwo',library,draw(){},
    load(source,op,item,page,done){ calls.push({source,op,item,page,done}); }});
  const tap=key=>ui.handle(key,2);
  const reply=items=>calls.at(-1).done(null,{items,end:true});
  tap('d'); reply([{id:'kuwo',item:{id:'a',title:'(经典)华语黄金年代的流光溢彩'}}]);
  tap('return'); reply([requested]);
  tap('return');
  const search=calls.at(-1);
  assert.deepEqual([search.source,search.op,search.item,search.page],['kuwo','search','独上西楼',1]);

  reply([artistOnly,albumOnly,exact]);
  assert.deepEqual(queue.items,[exact],'歌名、演唱者、专辑全符合优先，与插件顺序无关');
  assert.deepEqual(started,[exact]);
  tap('return'); reply([artistOnly,albumOnly]);
  assert.deepEqual(queue.items,[albumOnly],'无全符合时退到歌名、演唱者都符合');
  tap('return'); reply([artistOnly]);
  assert.deepEqual(queue.items,[artistOnly],'再无时才只对比歌名');

  tap('return'); reply([invalid,exact]);
  assert.equal(ui.view.notice,'');
  assert.deepEqual(queue.items,[exact],'第一项无效时继续比对后续匹配项');
  assert.deepEqual(started.at(-1),exact);

  allowed=new Set(['4']);
  tap('return'); reply([exact,second]);
  assert.deepEqual(queue.items,[second],'前一项无法从库中播放时继续');
  assert.equal(started.at(-1),second);

  allowed=new Set();
  tap('return'); reply([exact]);
  assert.match(ui.view.notice,/库内没有对应音频/);
  assert.deepEqual(queue.items,[second]);
  tap('return'); reply([invalid]);
  assert.match(ui.view.notice,/搜索结果均无效/);
  tap('return'); reply([]);
  assert.match(ui.view.notice,/同平台搜索没有返回歌曲/);

  tap('return');
  const cancelled=calls.at(-1);
  tap('escape');
  assert.equal(ui.view.kind,'recommend');
  allowed=null;
  reply([exact]);
  assert.equal(started.at(-1),second);
});

test('真实插件 worker 优先新版，兼容旧版分类和详情，不在接口失败后改用旧版',async t=>{
  const dir=tmp(t);
  fs.writeFileSync(join(dir,'netease.js'),`module.exports={
    getRecommendPlaylistTags:()=>({pinned:[{id:1,title:'热门'}],data:[{data:[{id:'1',title:'重复'},{id:2,title:'轻音乐'}]}]}),
    getRecommendSheetTags:()=>({pinned:[{id:3,title:'不该使用'}]}),
    getRecommendPlaylistsByTag:(tag,page)=>{
      if(tag.id==='err') throw Error('https://example.invalid/?token=secret');
      return tag.id==='bad'?{data:'invalid'}:{data:page===1?[{id:'pl',title:'示例歌单',opaque:42}]:[],isEnd:false};
    },
    getRecommendSheetsByTag:()=>({data:[{id:'old',title:'不该使用'}]}),
    getMusicSheetInfo:(item,page)=>{
      if(item.opaque!==42 || page!==1) throw Error('原条目未传入');
      return {musicList:[{id:'song1',title:'示例曲'}]};
    },
    getTopLists:()=>[{title:'平台榜单',data:[{id:'chart1',title:'示例榜单'}]}]
  };`);
  const call=(op,args=[])=>callPlugin(dir,'netease',op,args);
  const tags=await call('tags');
  assert.deepEqual(tags.items,[rec(1,'热门'),rec(2,'轻音乐')]);
  const first=await call('recommend',discoveryArgs('recommend',{id:'',title:'默认推荐'},1));
  assert.deepEqual(first,{end:false,items:[{id:'netease',item:{id:'pl',title:'示例歌单',opaque:42}}]});
  assert.deepEqual(await call('playlist',[first.items[0].item,1]),{items:[track('song1','示例曲')],end:true});
  assert.deepEqual(await call('recommend',[{id:'',title:'默认'},2]),{items:[],end:true});
  assert.deepEqual(await call('charts'),{items:[rec('chart1','示例榜单')],end:true});
  await assert.rejects(call('chart',[{id:'chart1',title:'示例榜单'},1]),/未提供该发现接口/);
  await assert.rejects(call('recommend',[{id:'bad',title:'错误格式'},1]),/格式不兼容/);
  await assert.rejects(call('recommend',[{id:'err',title:'异常'},1]),{message:'插件发现接口异常'});
  assert.throws(()=>discoveryArgs('playlist',{id:'',title:'无 ID'},1),/参数无效/);
});

test('发现元数据请求拒绝读取音频响应体，并保持原域名检查',async t=>{
  let closed=false;
  t.mock.method(require('node:dns').promises,'lookup',async()=>({address:'8.8.8.8'}));
  t.mock.method(require('node:https'),'request',(_url,_opts,reply)=>({on(){},setTimeout(){},end(){
    reply({statusCode:200,headers:{'content-type':'audio/mpeg'},destroy(){closed=true;},
      async *[Symbol.asyncIterator]() { assert.fail('不能读取音频'); }});
  }}));
  await assert.rejects(request('netease',{url:'https://music.163.com/audio'},'discovery'),/仅允许元数据/);
  assert.equal(closed,true);
  await assert.rejects(request('netease',{url:'https://outside.invalid/data'},'discovery'),/地址拦截/);
});

test('收藏跨实例读写、按平台与歌曲标识区分，失败不覆盖旧文件',t=>{
  const dir=tmp(t);
  const lib=openLibrary(dir);
  lib.setPlatform('kuwo');
  assert.ok(lib.toggle({id:'netease',song:{id:1,title:'甲 https://example.invalid/test?token=SECRET',
    artist:'歌手',headers:{accessToken:'SECRET'},qualities:{url:'https://example.invalid'},rawLrc:'SECRET'}}).added);
  assert.ok(lib.toggle({id:'kuwo',song:{id:'1',title:'乙'}}).added);
  const reopen=openLibrary(dir);
  assert.deepEqual(reopen.read(),{platform:'kuwo',favorites:[{id:'kuwo',song:{id:'1',title:'乙'}},
    {id:'netease',song:{id:1,title:'甲',artist:'歌手'}}]});
  assert.equal(reopen.toggle(track('1','甲')).added,false);
  const file=join(dir,'library.json');
  const before=fs.readFileSync(file,'utf8');
  assert.doesNotMatch(before,/SECRET|https:\/\//);
  t.mock.method(fs,'renameSync',()=>{throw Error('写入受阻');});
  assert.throws(()=>reopen.toggle(track(2,'丙')),/写入受阻/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.deepEqual(fs.readdirSync(dir),['library.json']);
});

test('发现保持当前平台、过滤迟到结果，可翻页、换分类和随机换单',t=>{
  const lib=openLibrary(tmp(t));
  lib.setPlatform('kuwo');
  const calls=[];
  const ui=createDiscovery({source:'netease',library:lib,random:()=>0,draw(){},load(source,op,item,page,done){
    const call={source,op,item,page,done}; calls.push(call); return ()=>{call.cancelled=true;};
  }});
  const tap=(key,size=2)=>ui.handle(key,size);
  const reply=(items,end=true)=>calls.at(-1).done(null,{items,end});
  tap('d');
  assert.equal(calls[0].source,'netease','显式平台优先');
  reply([rec('a','歌单甲'),rec('b','歌单乙')],false);
  tap('right');
  assert.equal(calls.at(-1).page,2);
  reply([rec('c','歌单丙')]);
  assert.equal(ui.view.items.length,3);
  tap('r');
  assert.equal(calls.at(-1).item.id,'a');
  reply([track(11,'先'),track(12,'后')]);
  assert.equal(ui.view.items[0].song.id,12);
  tap('r');
  assert.equal(calls.at(-1).item.id,'b');
  const late=calls.at(-1);
  tap('b');
  assert.equal(late.cancelled,true);
  late.done(null,{end:true,items:[track(13,'迟到')]});
  assert.equal(ui.view.items.length,0);
  reply([rec('x','榜单甲')]);
  tap('return');
  assert.equal(calls.at(-1).op,'chart');
  calls.at(-1).done('发现请求失败');
  assert.equal(ui.view.kind,'chart');
  assert.match(ui.view.notice,/请求失败/);
  tap('escape');tap('c');reply([rec('jazz','爵士')]);
  tap('down');tap('return');
  assert.equal(calls.at(-1).item.id,'jazz');
  reply([]);
  tap('r');
  assert.match(ui.view.notice,/没有可随机/);
  tap('t');tap('up');tap('return');
  assert.equal(calls.at(-1).source,'migu');
  assert.equal(lib.read().platform,'migu');
  const reopen=createDiscovery({source:'all',library:lib,load:source=>assert.equal(source,'migu')});
  reopen.handle('d',2);
  assert.equal(reopen.view.platform,'migu');
});

test('收藏与随机页返回进入前的页面，保留选中位置且不累积随机历史',t=>{
  const lib=openLibrary(tmp(t));
  lib.toggle(track(1,'收藏甲'));
  const calls=[];
  const ui=createDiscovery({source:'netease',library:lib,random:()=>0,draw(){},
    load(source,op,item,page,done){ calls.push({op,done}); return ()=>{}; }});
  const tap=key=>ui.handle(key,2);
  const reply=items=>calls.at(-1).done(null,{items,end:true});
  tap('l');
  assert.equal(ui.view.kind,'favorites');
  tap('escape');
  assert.equal(ui.view,null,'从搜索进入收藏后返回搜索');
  tap('d');
  reply([rec('a','歌单甲'),rec('b','歌单乙')]);
  tap('down'); tap('return');
  reply([track(2,'歌曲乙')]);
  tap('l'); tap('escape');
  assert.equal(ui.view.kind,'playlist','从歌单进入收藏后返回歌单');
  assert.equal(ui.view.items[0].song.id,2);
  tap('escape');
  assert.equal(ui.view.kind,'recommend');
  assert.equal(ui.view.selected,1);
  tap('l'); tap('r'); reply([track(3,'随机甲')]);
  tap('r'); reply([track(4,'随机乙')]);
  tap('escape');
  assert.equal(ui.view.kind,'favorites','换随机歌单后返回原页面');
  tap('escape');
  assert.equal(ui.view.kind,'recommend');
  tap('escape');
  assert.equal(ui.view,null);
});
