'use strict';
const {playMedia}=require('./src/plugins/audio');
const fs=require('node:fs');
const {join}=require('node:path');
const {pluginIds:ids,installedSnapshot,pluginDirectory,callPlugin}=require('./src/plugins/plugin-store');
const {discoveryArgs}=require('./src/plugins/discovery');
const clean=v=>String(v??'').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,160);
async function main(){
  const [action,source='all',key,page]=process.argv.slice(2);
  if (action === 'snapshot') return console.log(installedSnapshot());
  const directory = pluginDirectory(process.env.MF_BASH_PLUGIN_SNAPSHOT || installedSnapshot());
  const call = (id, fn, args) => callPlugin(directory, id, fn, args);
  const selected=source==='all'?ids:[source];
  if(!selected.every(i=>ids.includes(i)))throw Error('未知平台');
  if(action==='discover'){
    if(source==='all')throw Error('发现需要指定平台');
    const item=page===undefined?undefined:JSON.parse(fs.readFileSync(0,'utf8'));
    console.log(JSON.stringify(await call(source,key,discoveryArgs(key,item,Number(page)))));
    return;
  }
  if(action==='search'||action==='info'){
    const {plugins} = JSON.parse(fs.readFileSync(join(directory, 'main.json'), 'utf8'));
    const names = Object.fromEntries(ids.map(id => [id,plugins.find(x=>x.url.endsWith('/'+id+'-source.plugin.js')).name]));
    const groups=await Promise.all(selected.map(async id=>{
      try{
        if(action==='info')return {id,...await call(id,'info',[])};
        const v=await call(id,'search',[key,Number(page),'music']);
        if(!Array.isArray(v.data))throw Error('搜索格式不兼容');
        return {id,end:v.isEnd===true,items:v.data.filter(t=>t&&t.title&&t.id!=null).map(song=>({id,song}))};
      }catch(e){console.error(names[id]+' · '+clean(e.message));return {id,end:true,items:[],failed:true}}
    }));
    if(action==='info')return console.log(JSON.stringify(groups));
    const items=[];
    for(let i=0;groups.some(g=>i<g.items.length);i++)
      for(const g of groups)if(g.items[i])items.push(g.items[i]);
    if(groups.every(g=>g.failed))throw Error('所选平台均查询失败');
    console.log(JSON.stringify({items,end:groups.every(g=>g.end||!g.items.length)}));
    return;
  }
  if (action === 'play' || action === 'lyric') {
    const {id,song}=JSON.parse(fs.readFileSync(0,'utf8'));
    if(!ids.includes(id))throw Error('未知音源');
    if (action === 'lyric') {
      const {rawLrc} = await call(id, 'getLyric', [song]);
      console.log(JSON.stringify({rawLrc:typeof rawLrc === 'string' ? rawLrc : ''}));
      return;
    }
    const media=await call(id,'getMediaSource',[song,id==='bilibili'?'96k':'128k']);
    if(!media.url)throw Error('平台未提供播放地址');
    await playMedia(id,{url:media.url,headers:media.headers},process.stdout,hostname=>{
      if (!process.connected) return;
      // 酷狗的酷我回退按关键词匹配，原曲歌词可能不适合回退音源。
      const matchedKuwo = id === 'kugou' && [new URL(media.url).hostname, hostname].includes('kw-bj.kuwo.cn');
      process.send({lyricsMatch:!matchedKuwo}, () => {});
    });
    return;
  }
  throw Error('未知操作');
}
main().catch(e=>{if(e.code!=='EPIPE'){console.error(clean(e.message));process.exitCode=1}});
