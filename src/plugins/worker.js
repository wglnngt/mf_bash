'use strict';
const fs = require('node:fs');
const {join} = require('node:path');
const {getQuickJS} = require('quickjs-emscripten');
const {failure}=require('./errors');
const {methods,normalizeDiscovery}=require('./discovery');
const {installedSnapshot, pluginDirectory, pluginIds}=require('./plugin-store');
const id = process.argv[2];
if (!pluginIds.includes(id)) process.exit(2);
async function run() {
  const q = await getQuickJS();
  const vm = q.newContext();
  const rt = vm.runtime;
  rt.setMemoryLimit(64 * 1024 ** 2);
  rt.setMaxStackSize(1024 * 1024);
  const end = Date.now()+30000;
  rt.setInterruptHandler(() => Date.now() > end);
  function evaluate(code, name='host.js') {
    const h = vm.unwrapResult(vm.evalCode(code,name));
    try { return vm.typeof(h)==='string' ? vm.getString(h) : undefined; }
    finally { h.dispose(); }
  }
  try {
    evaluate(fs.readFileSync(require.resolve('crypto-js/crypto-js.js'),'utf8'));
    evaluate(fs.readFileSync(require.resolve("he"),"utf8"));
    evaluate(fs.readFileSync(__dirname+'/guest.js','utf8'));
    const directory = process.argv[3] || pluginDirectory(installedSnapshot());
    evaluate(fs.readFileSync(join(directory,id+'.js'),'utf8'),id+'.js');
    const args=JSON.parse(fs.readFileSync(0,'utf8'));
    if(args.fn==='info')return {version:evaluate('String(module.exports.version)'),deps:JSON.parse(evaluate('JSON.stringify(deps)'))};
    if (args.fn === 'validate') {
      const version = evaluate('String(module.exports.version)');
      if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('无效的脚本版本');
      for (const method of ['search','getMediaSource','getLyric']) {
        if (evaluate('typeof module.exports.' + method) !== 'function') throw Error('缺少 ' + method);
      }
      return {version};
    }
    const discover=methods.has(args.fn);
    const op=args.fn;
    if (discover) {
      args.fn=evaluate(JSON.stringify(methods.get(op))+'.find(n=>typeof module.exports[n]==="function")');
      if (!args.fn) throw Error('此插件未提供该发现接口');
    }
    evaluate('start(JSON.parse('+JSON.stringify(JSON.stringify(args))+'));void 0');
    const errors=[];
    const resolving=args.fn==='getMediaSource';
    for(let n=0;n<=12;n++){
      rt.executePendingJobs().unwrap();
      const state=JSON.parse(evaluate('JSON.stringify({result,p:pending.shift()})'));
      if(state.result){
        if(state.result.error){
          if (discover && !errors.length) throw Error('插件发现接口异常');
          throw failure(errors,state.result.error);
        }
        const v=state.result.value;
        if (discover) {
          let normalized;
          try { normalized=normalizeDiscovery(op,id,v); }
          catch(e) { if (errors.length) throw failure(errors); throw e; }
          if (!normalized.items.length && errors.length) throw failure(errors);
          return normalized;
        }
        const usable = args.fn === 'search' ? v?.data?.length :
          args.fn === 'getLyric' ? typeof v?.rawLrc === 'string' && v.rawLrc.trim() : v?.url;
        if (!usable && errors.length) throw failure(errors);
        return v||{};
      }
      const p=state.p;
      if(!p){
        const delay=Number(evaluate("String(nextTimer())"));
        if(!Number.isFinite(delay)||Date.now()+delay>end)throw failure(errors,'插件等待超时');
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,delay)));
        evaluate("tick()");continue;
      }
      let answer;
      try {
        const response=await require('./net').request(id,p,discover?'discovery':resolving?'resolve':'api');
        if (response.mediaURL) return {url:response.mediaURL};
        answer=[p.key,response];
      } catch(e) {
        errors.push(e);
        answer=[p.key,null,e.message];
      }
      evaluate('finish(...JSON.parse('+JSON.stringify(JSON.stringify(answer))+'))');
    }
    throw failure(errors,'请求次数超限');
  } finally {vm.dispose();}
}
run().then(v=>process.stdout.write(JSON.stringify(v))).catch(e=>{
  console.error(String(e.message).replace(/[\r\n].*/s,'').slice(0,150));process.exitCode=1;
});
