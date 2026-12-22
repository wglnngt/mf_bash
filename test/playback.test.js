'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {target, publicIP, request} = require('../src/plugins/net');
const {describe, failure} = require('../src/plugins/errors');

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
