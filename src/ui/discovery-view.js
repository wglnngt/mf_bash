'use strict';

const {pluginIds}=require('../plugins/plugin-store');
const defaultTag={id:'',title:'默认推荐'};
const blank=(kind,props={})=>({kind,items:[],selected:0,page:0,end:true,notice:'',...props});

const norm=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase():'';
const artistOf=song=>typeof song?.artist==='string'?song.artist:Array.isArray(song?.artists)?song.artists.join(' / '):'';
function matchLevel(entry,row) {
  if (!row || row.id!==entry?.id) return 0;
  const title=norm(entry?.song?.title);
  if (!title || norm(row?.song?.title)!==title) return 0;
  const artist=norm(artistOf(entry?.song));
  if (artist && norm(artistOf(row?.song))===artist) {
    const album=norm(entry?.song?.album);
    return album && norm(row?.song?.album)===album?3:2;
  }
  return 1;
}
// 同名同平台的结果按 歌名/演唱者/专辑全符 > 歌名+演唱者 > 仅歌名 的顺序尝试。
function rankMatches(entry,items) {
  return (items||[]).map((row,index)=>({row,index,level:matchLevel(entry,row)}))
    .filter(x=>x.level>0)
    .sort((a,b)=>b.level-a.level||a.index-b.index)
    .map(x=>x.row);
}
function validMatch(row) {
  const key=row?.song?.id, title=row?.song?.title;
  return (Number.isSafeInteger(key) || (typeof key==='string' && key.trim())) &&
    typeof title==='string' && title.trim();
}

function createDiscovery({source,library,load,draw,random=Math.random,playMatch,onListPlay}) {
  let platform=source==='all'?'netease':source;
  let view=null, pending, matching, recommended, lastPick;
  const history=[];
  if (source==='all') {
    try { platform=library.read().platform||platform; } catch {} // 损坏的收藏不阻止浏览。
  }
  function show(next) {
    cancelMatch();
    const previous=pending;
    pending=null;
    previous?.cancel?.();
    view=next;
  }
  // null 表示搜索页；只在真正进入新页面时记录，翻页和重试不改变返回路径。
  function visit(next, replace=false) {
    if (next===view) return;
    if (!replace) history.push(view);
    show(next);
  }
  function fetch(next, op, item, page, accept, restoring=false) {
    show(next);
    next.notice='';
    const req={};
    pending=req;
    const done=(error,result)=>{
      if (pending!==req) return;
      pending=null;
      if (error) next.notice=error;
      else {
        const items=result.items;
        if (page>1) {
          if (items.length) next.selected=next.items.length;
          next.items.push(...items);
        } else {
          next.items=items;
          next.selected=0;
        }
        next.page=page;
        next.end=result.end || !items.length;
        accept?.(next,restoring);
      }
      draw();
    };
    next.retry=(resume=false)=>fetch(next,op,item,page,accept,resume);
    req.cancel=load(platform,op,item,page,done);
  }
  function recPage(next, page, accept) { fetch(next,'recommend',next.tag,page,accept); }
  function recommendations(tag=defaultTag, accept) {
    recommended=blank('recommend',{tag});
    visit(recommended);
    recPage(recommended,1,accept);
  }
  function open() {
    if (!recommended) recommendations();
    else {
      visit(recommended);
      if (!recommended.page && !pending) recPage(recommended,1);
    }
  }
  function detail(entry, parent, shuffled=false, replace=false) {
    const kind=parent.kind==='charts'?'chart':'playlist';
    const next=blank(kind,{parent,entry,shuffled});
    visit(next,replace);
    fetch(next,kind,entry.item,1,shuffled?shuffle:undefined);
  }
  function requestPlayback(next) {
    if (!next.items.length) return false;
    const started=library.playQueue(next);
    if (started) onListPlay?.(next);
    next.notice=started?'':library.connected?'没有可继续播放的匹配曲目':'未接入授权音乐库，回车可查找歌曲';
    return started;
  }
  function cancelMatch() {
    const request=matching;
    matching=null;
    request?.cancel?.();
  }
  function searchTrack(entry) {
    cancelMatch();
    const {id,song}=entry;
    const origin=view;
    origin.notice='';
    const request={};
    matching=request;
    request.cancel=load(id,'search',song.title.trim(),1,(error,result)=>{
      if (matching!==request) return;
      matching=null;
      if (origin.items[origin.selected]!==entry) return;
      if (error) origin.notice=error;
      else {
        const ranked=rankMatches(entry,result.items);
        if (!ranked.length) origin.notice='同平台搜索没有返回歌曲';
        else {
          let started=false, invalid=0;
          for (const match of ranked) {
            if (!validMatch(match)) { invalid++; continue; }
            if (playMatch ? playMatch(match,origin) : library.playQueue({items:[match],selected:0})) {
              started=true;
              break;
            }
          }
          if (started) origin.notice='';
          else if (invalid===ranked.length) origin.notice='搜索结果均无效，已跳过';
          else origin.notice=library.connected?'已找到歌曲，库内没有对应音频':'已找到歌曲，未接入授权音乐库';
        }
      }
      draw();
    });
  }
  function shuffle(next,restoring) {
    for (let i=next.items.length-1;i>0;i--) {
      const j=Math.floor(random()*(i+1));
      [next.items[i],next.items[j]]=[next.items[j],next.items[i]];
    }
    if (!restoring) requestPlayback(next);
  }
  function surprise() {
    const origin=view;
    const replace=Boolean(view?.shuffled);
    const pick=(next,restoring)=>{
      if (restoring) return;
      if (!next.items.length) { next.notice='当前分类没有可随机的推荐歌单'; return; }
      const key=entry=>`${entry.id}:${entry.item.id}`;
      const other=next.items.filter(entry=>key(entry)!==lastPick);
      const pool=other.length?other:next.items;
      const item=pool[Math.floor(random()*pool.length)];
      lastPick=key(item);
      // 首次加载推荐只是随机选单的准备步骤，返回应到原页面。
      detail(item,next,true,replace || (view===next && next!==origin));
    };
    if (!recommended) recommendations(defaultTag,pick);
    else if (!recommended.page) {
      visit(recommended);
      recPage(recommended,1,pick);
    } else pick(recommended);
  }
  function favorites() {
    if (view?.kind==='favorites') return;
    const next=blank('favorites');
    try { next.items=library.read().favorites; }
    catch { next.notice='读取收藏失败，原文件未修改'; }
    visit(next);
  }
  function toggle(entry) {
    if (!entry?.song) return '没有可收藏的歌曲';
    try {
      const result=library.toggle(entry);
      if (view?.kind==='favorites') {
        cancelMatch();
        view.items=result.favorites;
        view.selected=Math.max(0,Math.min(view.selected,view.items.length-1));
      }
      return result.added?'已加入「我喜欢」':'已取消收藏';
    } catch { return '收藏未保存：请检查歌曲标识或数据文件权限'; }
  }
  function select() {
    if (!view) return;
    const entry=view.items[view.selected];
    if (!entry) { if (!pending && view.page===0) view.retry?.(); return; }
    switch (view.kind) {
      case 'platforms': {
        const next=entry.id;
        let rejected=false;
        try { library.setPlatform(next); } catch { rejected=true; }
        if (next!==platform) {
          platform=next; recommended=null; lastPick=null;
          // 旧页面属于旧平台，不能再用新平台继续加载它们。
          history.length=0;
          show(null);
        }
        open();
        if (rejected) view.preferenceError='本次已切换，平台偏好未保存';
        else delete view.preferenceError;
        break;
      }
      case 'tags': recommendations(entry.item); break;
      case 'recommend': case 'charts': detail(entry,view); break;
      case 'playlist': case 'chart': case 'favorites':
        searchTrack(entry);
        break;
    }
  }
  function move(delta) {
    const to=view.selected+delta;
    if (to>=view.items.length && !view.end && !pending) {
      const page=view.page+1;
      if (view.kind==='recommend') recPage(view,page);
      else if (view.entry) fetch(view,view.kind,view.entry.item,page);
    } else {
      const selected=Math.max(0,Math.min(to,view.items.length-1));
      if (selected!==view.selected) cancelMatch();
      view.selected=selected;
    }
  }
  function handle(key,size) {
    if (key==='d') { open(); return true; }
    if (key==='r') { surprise(); return true; }
    if (key==='l') { favorites(); return true; }
    if (!view) return false;
    switch (key) {
      case 't':
        if (view.kind!=='platforms') visit(blank('platforms',{parent:view,items:pluginIds.map(id=>({id,item:{id}})),selected:pluginIds.indexOf(platform)}));
        break;
      case 'c': {
        const next=blank('tags',{parent:recommended??null});
        visit(next);
        fetch(next,'tags',undefined,1,next=>{
          next.items.unshift({id:platform,item:defaultTag});
        });
        break;
      }
      case 'b': {
        const next=blank('charts',{parent:recommended??null});
        visit(next);
        fetch(next,'charts',undefined,1);
        break;
      }
      case 'escape':
        show(history.length?history.pop():null);
        if (view?.page===0 && view.retry && !pending) view.retry(true);
        break;
      case 'return': case 'enter': select(); break;
      case 'up': case 'k': move(-1); break;
      case 'down': case 'j': move(1); break;
      case 'left': case 'p': move(-size); break;
      case 'right': case 'n': move(size-view.selected%size); break;
      default: return false;
    }
    return true;
  }
  return {
    handle,toggle,close:()=>{history.length=0; show(null);},
    feedback(message) { if (view) view.notice=message; },
    get view() { return view && {...view,platform,loading:Boolean(pending)}; }
  };
}

module.exports={createDiscovery,rankMatches,validMatch};
