var module={exports:{}}, exports=module.exports, deps=[];
var console={log(){},warn(){},error(){},info(){},debug(){}};
function require(name){
  deps.push(name);
  if(name==="he")return he;
  if(name==='crypto-js')return CryptoJS;
  if(name==='axios')return axios;
  throw Error('缺少依赖 '+name);
}
var pending=[],active={},serial=0,result;
function axios(c,opts){
  if(typeof c==='string')c={...opts,url:c};
  return new Promise((resolve,reject)=>{
    const key=++serial;
    active[key]={resolve,reject};
    pending.push({key,url:c.url,method:c.method||'get',params:c.params,data:c.data,headers:c.headers,responseType:c.responseType});
  });
}
axios.get=(url,c)=>axios(url,c);
axios.post=(url,data,c)=>axios({ ...c,url,data,method:'post'});
axios.request=axios;
axios.create=()=>axios;
function finish(key,value,error){
  const a=active[key];delete active[key];
  if(error)a.reject(Error(error));else a.resolve(value);
}
async function start(args){
  try{result={value:await module.exports[args.fn](...args.params)}}
  catch(e){result={error:String(e)}}
}
var global=globalThis, env={}, timers=new Map();
CryptoJS.default=CryptoJS;
axios.default=axios;
he.default=he;
function setTimeout(fn,ms,...args){
  const key=++serial;
  timers.set(key,{at:Date.now()+(Number(ms)||0),run:()=>fn(...args)});
  return key;
}
function clearTimeout(key){timers.delete(key)}
function nextTimer(){
  return Math.min(...[...timers.values()].map(t=>t.at))-Date.now();
}
function tick(){
  for(const [key,t] of timers)if(t.at<=Date.now()){timers.delete(key);t.run();break}
}
