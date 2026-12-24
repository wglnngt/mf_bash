'use strict';

const methods=new Map([
  ['tags',['getRecommendPlaylistTags','getRecommendSheetTags']],
  ['recommend',['getRecommendPlaylistsByTag','getRecommendSheetsByTag']],
  ['playlist',['getPlaylistInfo','getMusicSheetInfo']],
  ['charts',['getTopLists']],
  ['chart',['getTopListDetail']]
]);
const validId=id=>typeof id==='string' || Number.isSafeInteger(id);
const isItem=item=>item && typeof item==='object' && validId(item.id) &&
  typeof item.title==='string' && item.title.trim();

function discoveryArgs(op,item,page) {
  if (!methods.has(op)) throw Error('未知发现操作');
  if (op==='tags' || op==='charts') return [];
  if (!isItem(item) || !Number.isSafeInteger(page) || page<1 ||
      (op!=='recommend' && item.id==='')) throw Error('发现参数无效');
  return [item,page];
}

function normalizeDiscovery(op,id,value) {
  const bad=()=>{throw Error('发现结果格式不兼容');};
  const list=items=>{
    if (!Array.isArray(items)) return bad();
    const valid=items.filter(item=>isItem(item) && item.id!=='');
    if (items.length && !valid.length) return bad();
    return valid;
  };
  const groups=value=>{
    if (!Array.isArray(value)) return bad();
    return value.flatMap(group=>list(group?.data));
  };
  let entries,end=true;
  if (op==='charts') entries=groups(value);
  else if (!value || typeof value!=='object' || Array.isArray(value)) return bad();
  else if (op==='tags') {
    entries=[...list(value.pinned??[]),...groups(value.data??[])];
    const seen=new Set();
    entries=entries.filter(item=>{
      const key=String(item.id);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } else {
    entries=list(op==='recommend'?value.data:value.musicList);
    end=!entries.length || value.isEnd!==false;
  }
  return {end,items:entries.map(item=>op==='playlist'||op==='chart'?{id,song:item}:{id,item})};
}

module.exports={methods,discoveryArgs,normalizeDiscovery};
