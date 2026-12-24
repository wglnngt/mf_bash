'use strict';

const fs=require('node:fs');
const {homedir}=require('node:os');
const {isAbsolute,join}=require('node:path');
const {pluginIds}=require('../plugins/plugin-store');
const {clean}=require('./ui-screen');

const validSource=id=>pluginIds.includes(id);
const display=value=>clean(value).replace(/\b(?:https?|ftp):\/\/\S+/gi,'')
  .replace(/\b(?:access[_-]?token|token|signature|sign)\s*[:=]\s*\S+/gi,'').trim().slice(0,200);

function favorite(entry) {
  const id=entry?.id, song=entry?.song;
  const key=song?.id;
  if (!validSource(id) || !(Number.isSafeInteger(key) ||
      (typeof key==='string' && key.length<=256 && /^[^\s\x00-\x1f\x7f/?#=&]+$/.test(key))) ||
      typeof song.title!=='string' || !song.title.trim()) return;
  const output={id,key:String(key),song:{id:key,title:display(song.title)||'未命名歌曲'}};
  for (const field of ['artist','album']) {
    if (typeof song[field]==='string') {
      const value=display(song[field]);
      if (value) output.song[field]=value;
    }
  }
  if (Number.isFinite(song.duration) && song.duration>0) output.song.duration=song.duration;
  return output;
}

function openLibrary(dir=join(isAbsolute(process.env.XDG_DATA_HOME||'')?process.env.XDG_DATA_HOME:join(homedir(),'.local','share'),'mf_bash'), playback) {
  const file=join(dir,'library.json');
  function read() {
    let raw;
    try { raw=fs.readFileSync(file,'utf8'); }
    catch(e) { if (e.code==='ENOENT') return {favorites:[]}; throw e; }
    const value=JSON.parse(raw);
    if (value?.version!==1 || !Array.isArray(value.favorites) ||
        (value.platform!==undefined && !validSource(value.platform))) throw Error('收藏数据格式无效');
    const favorites=new Map();
    for (const entry of value.favorites) {
      const cleanEntry=favorite(entry);
      if (!cleanEntry) throw Error('收藏条目无效');
      favorites.set(`${cleanEntry.id}:${cleanEntry.key}`,{id:cleanEntry.id,song:cleanEntry.song});
    }
    return {platform:value.platform,favorites:[...favorites.values()]};
  }
  function write(value) {
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const temp=fs.mkdtempSync(join(dir,'.library-'));
    const next=join(temp,'next.json');
    try {
      fs.writeFileSync(next,JSON.stringify({version:1,...value})+'\n',{mode:0o600,flag:'wx'});
      fs.renameSync(next,file);
    } finally {
      if (fs.existsSync(next)) fs.unlinkSync(next);
      fs.rmdirSync(temp);
    }
  }
  function setPlatform(platform) {
    if (!validSource(platform)) throw Error('未知平台');
    const data=read();
    if (data.platform!==platform) write({...data,platform});
  }
  function toggle(entry) {
    const next=favorite(entry);
    if (!next) throw Error('歌曲缺少可保存的标识');
    const data=read();
    const index=data.favorites.findIndex(({id,song})=>id===next.id && String(song.id)===next.key);
    const added=index===-1;
    if (added) data.favorites.unshift({id:next.id,song:next.song});
    else data.favorites.splice(index,1);
    write(data);
    return {added,favorites:data.favorites};
  }
  function playQueue({items:results,selected}) {
    if (!playback || !results[selected]) return false;
    const items=[];
    let start=-1;
    for (const [i,{id,song}] of results.entries()) {
      // 只从授权库取播放对象，不把列表中的地址或插件参数交给播放器。
      const track=playback.lookup(id,String(song.id),song);
      if (!track) continue;
      if (i>=selected && start<0) start=items.length;
      items.push(track);
    }
    if (!items.length) return false;
    // 顺序模式到末尾即停，其他模式允许绕回前面的可用曲目。
    if (start<0 && playback.queue.mode===0) return false;
    return playback.queue.playQueue({items,selected:Math.max(0,start)},()=>playback.play());
  }
  return {read,setPlatform,toggle,playQueue,connected:Boolean(playback)};
}

module.exports={openLibrary};
