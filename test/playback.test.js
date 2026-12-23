'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {once} = require('node:events');
const {join} = require('node:path');
const {setImmediate: nextTurn} = require('node:timers/promises');
const {Readable, Writable} = require('node:stream');
const {target, publicIP, request} = require('../src/plugins/net');
const {describe, failure} = require('../src/plugins/errors');
const {playMedia} = require('../src/plugins/audio');

test('mf.js play 中途断流后仍在同一输出管道交付完整音频',()=>{
  const probe=spawnSync(process.execPath,['-e',String.raw`
    const assert=require('node:assert/strict');
    const {Readable}=require('node:stream');
    const {setImmediate}=require('node:timers/promises');
    const store=require('./src/plugins/plugin-store');
    store.installedSnapshot=()=> 'bundled';
    store.callPlugin=async()=>({url:'https://m701.music.126.net/song.mp3'});
    require('node:dns').promises.lookup=async()=>({address:'8.8.8.8'});
    require('node:https').request=(url,{headers},response)=>({
      on(){},setTimeout(){},end(){
        const partial=!!headers.range;
        if(partial) {
          assert.equal(headers.range,'bytes=3-');
          assert.equal(headers['if-range'],'"original"');
        }
        const stream=Readable.from((async function*(){
          yield Buffer.from(partial?'defghi':'abc');
          if(!partial){
            await setImmediate();
            throw Object.assign(Error('aborted'),{code:'ECONNRESET'});
          }
        })(),{objectMode:false});
        Object.assign(stream,{statusCode:partial?206:200,complete:partial,headers:{
          'content-type':'audio/mpeg',etag:'"original"','content-length':partial?'6':'9',
          ...(partial?{'content-range':'bytes 3-8/9'}:{})
        }});
        response(stream);
      }
    });
    process.argv.push('mf.js','play');
    require('./mf.js');
  `],{cwd:join(__dirname,'..'),input:JSON.stringify({id:'netease',song:{id:1}}),encoding:'utf8',timeout:5000});
  assert.ifError(probe.error);
  assert.equal(probe.stdout,'abcdefghi',probe.stderr);
  assert.equal(probe.status,0,probe.stderr);
});

test('B 站媒体 8082 仅向已核实的 HTTPS CDN 开放', () => {
  const cdn = 'https://xy124x161x167x218xy.mcdn.bilivideo.cn:8082/audio';
  assert.equal(target('bilibili', cdn, 'audio').port, '8082');
  assert.equal(target('bilibili','https://xy113x207x85x213xy.edge.mountaintoys.cn:8082/audio','audio').port,'8082');
  for(const u of [cdn.replace('8082','8081'), cdn.replace('https','http'),
      cdn.replace('.cn:', '.cn.invalid:'), 'https://api.bilibili.com:8082/']) {
    assert.throws(()=>target('bilibili',u,'audio'));
  }
  assert.throws(()=>target('qq',cdn,'audio'));
  assert.throws(()=>target('bilibili',cdn));
});

test('解析服务只允许取链阶段指定接口，不接受凭证或任意参数', () => {
  const qq = 'https://api.vkeys.cn/music/tencent/song/link?mid=abc&quality=4';
  const wy = 'https://api.qijieya.cn/meting/?server=netease&type=url&id=123&br=128';
  assert.equal(target('qq',qq,'resolve').hostname,'api.vkeys.cn');
  assert.equal(target('netease',wy,'resolve').hostname,'api.qijieya.cn');
  for(const u of [qq+'&key=x',qq+'&mid=other',qq.replace('link','other'),qq.replace('https:','http:'),
    qq.replace('api.', 'user@api.'), wy, 'https://175.27.166.236/kgqq1/qq.php']) {
    assert.throws(()=>target('qq',u,'resolve'));
  }
  assert.throws(()=>target('qq',qq,'audio'));
  assert.throws(()=>target('qq',qq));
});

test('仅允许平台媒体跳转到公网 IPv4，拒绝间接内网、共享地址和本机', () => {
  const endpoint = 'https://8.8.8.8/song';
  assert.equal(target('kugou',endpoint,'mediaRedirect').hostname,'8.8.8.8');
  assert.throws(()=>target('kugou',endpoint,'audio'));
  assert.throws(()=>target('kugou',endpoint,'resolve'));
  for(const host of ['127.1','2130706433','[::1]','[::ffff:127.0.0.1]','169.254.169.254',
    '10.0.1.2','172.16.0.1','192.168.0.2','100.64.0.1','198.18.0.1','0.0.0.0','192.0.2.1']) {
    assert.throws(()=>target('kugou','https://'+host+'/song','mediaRedirect'));
  }
  assert.equal(publicIP('8.8.8.8',{'test':[{address:'8.8.8.8'}]}),false);
});

test('酷狗原插件的酷我匹配仅限指定查询、取链和音频路径', () => {
  const search='https://www.kuwo.cn/search/searchMusicBykeyWord?all=music&pn=0';
  const convert='https://mobi.kuwo.cn/mobi.s?type=convert_url_with_sign&rid=123&br=128kmp3';
  const media='https://kw-bj.kuwo.cn/abc/def/lu/resource/a1/2/6/1809643904.aac';
  assert.equal(target('kugou',search,'resolve').hostname,'www.kuwo.cn');
  assert.equal(target('kugou',convert,'resolve').hostname,'mobi.kuwo.cn');
  assert.equal(target('kugou',media,'audio').hostname,'kw-bj.kuwo.cn');
  assert.throws(()=>target('kugou',search,'resolve','POST'));
  assert.throws(()=>target('kugou',convert+'&sig=x','resolve'));
  assert.throws(()=>target('kugou',media.replace('aac','html'),'audio'));
  assert.throws(()=>target('kugou',search,'audio'));
});

function mockNetwork(t, responses) {
  const calls=[];
  t.mock.method(require('node:dns').promises,'lookup',async host=>({
    address:host==='private.kuwo.cn'?'127.0.0.1':'8.8.8.8', family:4
  }));
  t.mock.method(require('node:https'),'request',(url,opts,done)=>{
    calls.push({url,opts});
    const res=responses.shift();
    assert.ok(res,'不应再发请求');
    return {on(){}, setTimeout(){}, end(){done(res)}};
  });
  return calls;
}
const redirect=location=>({statusCode:302,headers:{location},destroy(){}});

const audioURL='https://www.kuwo.cn/song.mp3';
const initialURL='https://www.kuwo.cn/link';
const audioHeaders={'content-type':'audio/mpeg',etag:'"original"','content-length':'9'};
const partialHeaders={'content-range':'bytes 3-8/9','content-length':'6'};
function mediaBody(statusCode,data,headers={},broken=false) {
  const stream=Readable.from((async function*(){
    yield Buffer.from(data);
    if (broken) {
      await nextTurn();
      throw Object.assign(Error('aborted'),{code:'ECONNRESET'});
    }
  })(),{objectMode:false});
  return Object.assign(stream,{statusCode,headers:{...audioHeaders,...headers},complete:!broken});
}
function collectAudio() {
  const chunks=[];
  const output=new Writable({write(chunk,_,done){chunks.push(chunk);done();}});
  return {output,text:()=>Buffer.concat(chunks).toString()};
}

test('续传只向同一最终 URL 发送范围和版本，第二次用新偏移',async t=>{
  const calls=mockNetwork(t,[redirect(audioURL), mediaBody(200,'abc',{},true),
    redirect(audioURL), mediaBody(206,'def',partialHeaders,true),
    redirect(audioURL), mediaBody(206,'ghi',{'content-range':'bytes 6-8/9','content-length':'3'})]);
  const {output,text}=collectAudio();
  await playMedia('kuwo',{url:initialURL,headers:{'If-Range':'"ignored"'}},output);
  assert.equal(text(),'abcdefghi');
  assert.deepEqual(calls.map(({url,opts:{headers}})=>[url.href,headers.range,headers['if-range']]),[
    [initialURL,undefined,undefined],[audioURL,undefined,undefined],
    [initialURL,undefined,undefined],[audioURL,'bytes=3-','"original"'],
    [initialURL,undefined,undefined],[audioURL,'bytes=6-','"original"']
  ]);
});

test('拒绝从头发送、错位、版本变化、编码变化和 416，不写入任何错误片段',async t=>{
  for(const [name,status,headers] of [
    ['忽略范围',200,{}], ['无效范围',416,{}],
    ['偏移不同',206,{'content-range':'bytes 4-8/9'}],
    ['总长不同',206,{'content-range':'bytes 3-8/10'}],
    ['响应长度不同',206,{'content-length':'5'}],
    ['版本不同',206,{etag:'"new"'}], ['有内容编码',206,{'content-encoding':'gzip'}],
    ['多段',206,{'content-type':'multipart/byteranges'}]
  ]) await t.test(name,async st=>{
    const part=mediaBody(status,'wrong',{...partialHeaders,...headers});
    const calls=mockNetwork(st,[mediaBody(200,'abc',{},true),part]);
    const {output,text}=collectAudio();
    await assert.rejects(playMedia('kuwo',{url:audioURL},output),/续传/);
    assert.equal(calls.length,2);
    assert.equal(text(),'abc');
    assert.ok(part.destroyed);
  });
});

test('续传源变更：拒绝媒体自身再重定向，中转改指其他 URL 时不发送条件',async t=>{
  await t.test('最终地址变化',async st=>{
    const different=audioURL+'?variant=new';
    const calls=mockNetwork(st,[redirect(audioURL),mediaBody(200,'abc',{},true),
      redirect(different),mediaBody(206,'wrong',partialHeaders)]);
    const {output,text}=collectAudio();
    await assert.rejects(playMedia('kuwo',{url:initialURL},output),/续传响应不匹配/);
    assert.equal(calls.at(-1).url.href,different);
    assert.equal(calls.at(-1).opts.headers.range,undefined);
    assert.equal(calls.at(-1).opts.headers['if-range'],undefined);
    assert.equal(text(),'abc');
  });
  await t.test('最终地址发出跳转',async st=>{
    const calls=mockNetwork(st,[mediaBody(200,'abc',{},true),redirect(audioURL+'?variant=new')]);
    const {output,text}=collectAudio();
    await assert.rejects(playMedia('kuwo',{url:audioURL},output),/音源续传失败/);
    assert.equal(calls.length,2);
    assert.equal(text(),'abc');
  });
});

test('第三次中断、首包前中断和无强校验的音源不再续传',async t=>{
  await t.test('重试上限',async st=>{
    const calls=mockNetwork(st,[mediaBody(200,'abc',{},true),
      mediaBody(206,'de',partialHeaders,true),
      mediaBody(206,'fg',{'content-range':'bytes 5-8/9','content-length':'4'},true)]);
    const {output,text}=collectAudio();
    await assert.rejects(playMedia('kuwo',{url:audioURL},output),/已达续传上限/);
    assert.equal(calls.length,3);
    assert.equal(text(),'abcdefg');
  });
  for(const [name,data,headers] of [['无强 ETag','abc',{etag:'W/"original"'}],
    ['未收到内容','',{}],['总长未知','abc',{'content-length':undefined}]]) await t.test(name,async st=>{
    const calls=mockNetwork(st,[mediaBody(200,data,headers,true)]);
    const {output,text}=collectAudio();
    await assert.rejects(playMedia('kuwo',{url:audioURL},output),/音源传输中断/);
    assert.equal(calls.length,1);
    assert.equal(text(),data);
  });
  await t.test('正常结束的试听响应',async st=>{
    const calls=mockNetwork(st,[mediaBody(200,'abc',{'content-length':'3',etag:undefined})]);
    const {output,text}=collectAudio();
    await playMedia('kuwo',{url:audioURL},output);
    assert.equal(calls.length,1);
    assert.equal(text(),'abc');
  });
});

test('慢读时先开始播、预读有界，关闭播放器停止读取且不续传',async t=>{
  const chunkBytes=64*1024;
  const bodyBytes=12*1024**2;
  let bytes=0, ack;
  const firstWrite=new Promise(resolve=>{ack=resolve;});
  const body=Readable.from((async function*(){
    for(let i=0;i<bodyBytes/chunkBytes;i++){
      bytes+=chunkBytes;
      yield Buffer.alloc(chunkBytes);
    }
  })(),{objectMode:false});
  Object.assign(body,{statusCode:200,complete:false,headers:{...audioHeaders,'content-length':String(bodyBytes)}});
  const calls=mockNetwork(t,[body]);
  const output=new Writable({highWaterMark:1,write(_chunk,_,done){ack(done);}});
  const result=playMedia('kuwo',{url:audioURL},output);
  const end=assert.rejects(result,{code:'EPIPE'});
  const done=await firstWrite;
  await nextTurn();
  assert.ok(bytes>=8*1024**2 && bytes<=8*1024**2+5*chunkBytes,`预读 ${bytes} 字节`);
  output.destroy(Object.assign(Error('播放器已关闭'),{code:'EPIPE'}));
  done();
  await end;
  assert.ok(body.destroyed);
  assert.ok(calls[0].opts.signal.aborted);
  assert.equal(calls.length,1);
});

test('播放器在等续传响应头时退出，立即取消本次请求',async t=>{
  let pending;
  const requested=new Promise(resolve=>{pending=resolve;});
  const calls=mockNetwork(t,[mediaBody(200,'abc',{},true)]);
  const mocked=require('node:https').request;
  t.mock.method(require('node:https'),'request',(url,opts,reply)=>{
    if (!opts.headers.range) return mocked(url,opts,reply);
    let onError;
    return {
      on(_type,handler){onError=handler;},setTimeout(){},end(){
        opts.signal.addEventListener('abort',()=>onError(Error('已取消')),{once:true});
        pending(opts);
      }
    };
  });
  const {output,text}=collectAudio();
  const result=assert.rejects(playMedia('kuwo',{url:audioURL},output),{code:'EPIPE'});
  const opts=await requested;
  const cancellation=once(opts.signal,'abort');
  output.destroy(Object.assign(Error('播放器退出'),{code:'EPIPE'}));
  await cancellation;
  await result;
  assert.equal(text(),'abc');
  assert.equal(calls.length,1);
  assert.equal(opts.headers.range,'bytes=3-');
});

test('跳转逐次核验域名、DNS 与公网 IP 的来源，认证不可关闭',async t=>{
  const cdn='https://8.8.8.8/song';
  const calls=mockNetwork(t,[redirect('https://private.kuwo.cn/a'),redirect(cdn),
    redirect('https://1.1.1.1/song')]);
  const c={url:'https://www.kuwo.cn/song',headers:{Referer:'https://www.kuwo.cn/'}};
  await assert.rejects(request('kuwo',c,'audio'),/非公网或本机/);
  assert.equal(calls.length,1);
  await assert.rejects(request('kuwo',c,'audio'),/地址拦截：1.1.1.1/);
  assert.equal(calls.length,3);
  assert.equal(calls[2].url.href,cdn);
  assert.equal(calls[2].opts.headers.referer,undefined);
  assert.equal(calls[2].opts.rejectUnauthorized,true);
  calls[0].opts.lookup('www.kuwo.cn',{},(err,addr)=>assert.equal(addr,'8.8.8.8'));
});

test('取链合并参数后再校验，第三方不接收插件自定义请求头',async t=>{
  const calls=mockNetwork(t,[{statusCode:403,headers:{},destroy(){}}]);
  const c={url:'https://api.vkeys.cn/music/tencent/song/link?mid=abc',params:{quality:4},
    headers:{Referer:'https://y.qq.com/',Cookie:'test','User-Agent':'other'}};
  await assert.rejects(request('qq',{...c,params:{quality:4,mid:'other'}},'resolve'),/地址拦截/);
  assert.equal(calls.length,0);
  await assert.rejects(request('qq',c,'resolve'),/HTTP 403/);
  assert.deepEqual(calls[0].opts.headers,{'user-agent':'Mozilla/5.0','accept-encoding':'identity'});
});

test('咪咕取链跳转至音频时关闭预读，播放时重新请求流，接口仍限 4 MiB',async t=>{
  const url='https://freetyst.nf.migu.cn/song.mp3';
  const stream={statusCode:200,headers:{'content-type':'audio/mpeg'},destroy(){this.closed=true}};
  const data={statusCode:200,headers:{},async *[Symbol.asyncIterator](){yield Buffer.alloc(4194305)}};
  const calls=mockNetwork(t,[redirect(url),stream,{...stream},data]);
  assert.deepEqual(await request('migu',{url:'https://c.musicapp.migu.cn/strategy/listen-song/v2.3'},'resolve'),{mediaURL:url});
  assert.equal(stream.closed,true);
  const audio = await request('migu',{url},'audio');
  assert.equal(audio.stream.closed,undefined);
  assert.equal(audio.hostname,'freetyst.nf.migu.cn');
  assert.equal(calls[2].url.href,url);
  await assert.rejects(request('migu',{url:'https://c.musicapp.migu.cn/search'}),/响应过大/);
});

test('网易云取链跳转到平台音频时不缓冲整曲，Range 探测仍交回插件',async t=>{
  const url='https://m801.music.126.net/song.mp3';
  const c={url:'https://api.qijieya.cn/meting/?server=netease&type=url&id=123&br=128'};
  const stream={statusCode:200,headers:{'content-type':'audio/mpeg'},destroy(){this.closed=true},
    async *[Symbol.asyncIterator](){yield Buffer.alloc(4332717)}};
  mockNetwork(t,[redirect(url),stream,redirect(url),{...stream,statusCode:206,
    async *[Symbol.asyncIterator](){yield Buffer.from('ID3')}}]);
  assert.deepEqual(await request('netease',c,'resolve'),{mediaURL:url});
  assert.equal(stream.closed,true);
  const probe=await request('netease',{...c,headers:{Range:'bytes=0-2'}},'resolve');
  assert.equal(probe.status,206);
  assert.equal(probe.data,'ID3');
});

test('多次失败保留不同原因，不把 403 当版权限制，不输出插件原始内容',()=>{
  const blocked=Error('地址拦截：other.example');
  const timeout=Object.assign(Error('The operation was aborted'),{code:'ABORT_ERR'});
  assert.equal(failure([blocked,timeout,blocked,Error('HTTP 403')]).message,
    '网络超时，接口异常 HTTP 403，地址拦截：other.example');
  assert.equal(describe(Error('暂无版权')),'版权或播放权限受限');
  assert.equal(describe(Error('获取版权信息失败')),'接口异常');
  assert.equal(failure([],'failure https://example.org/song?token=example').message,'接口异常');
  assert.match(failure([blocked],'请求次数超限').message,/请求次数超限/);
});
