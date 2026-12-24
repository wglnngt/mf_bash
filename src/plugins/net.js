'use strict';
const https = require('node:https');
const dns = require('node:dns').promises;
const ip = require('ipaddr.js');
const {isIPv4} = require('node:net');
const {networkInterfaces} = require('node:os');
const platforms = {
  qq:['y.qq.com','qqmusic.qq.com','qqmusic.tc.qq.com','music.tc.qq.com','qqmusic.gtimg.com'],
  kuwo:['kuwo.cn'], kugou:['kugou.com'], migu:['migu.cn'],
  netease:['music.163.com','music.126.net'],
  qishui:['music.douyin.com','open.douyin.com','qishui.com'],
  bilibili:['api.bilibili.com','www.bilibili.com','bilivideo.com','bilivideo.cn']
};
function publicIP(address, local = networkInterfaces()) {
  return isIPv4(address) && ip.parse(address).range()==='unicast' &&
    !Object.values(local).some(group=>group?.some(entry=>entry.address===address));
}
const platformHost = (id,host) => platforms[id].some(h=>host===h || host.endsWith('.'+h));
// 只放行插件实际使用的公开 GET 参数，查询串与 axios.params 合并后再检查。
function resolver(id,u) {
  const params=u.searchParams;
  const only = keys => [...params.keys()].every(k=>keys.includes(k) && params.getAll(k).length===1);
  if (id==='kugou' && u.host==='www.kuwo.cn' && u.pathname==='/search/searchMusicBykeyWord')
    return !!params.get('all') && only(['all','pn','rn','ft','client','encoding','rformat','mobi',
      'vipver','cluster','strategy','issubtitle','show_copyright_off','correct','spPrivilege',
      'newver','p2p','notrace','searchapi','vermerge']);
  if (id==='kugou' && u.host==='mobi.kuwo.cn' && u.pathname==='/mobi.s')
    return params.get('type')==='convert_url_with_sign' && /^\d+$/.test(params.get('rid')||'') &&
      only(['f','type','br','rid','user','source','from']);
  if (id==='qq' && u.host==='api.vkeys.cn' && u.pathname==='/music/tencent/song/link')
    return only(['mid','quality']) && /^[a-zA-Z0-9]{1,40}$/.test(params.get('mid')||'') &&
      /^\d{1,2}$/.test(params.get('quality')||'');
  if (id==='netease' && u.host==='api.qijieya.cn' && u.pathname==='/meting/')
    return only(['server','type','id','br']) && params.get('type')==='url' &&
      params.get('server')==='netease' && /^\d+$/.test(params.get('id')||'') &&
      /^\d+$/.test(params.get('br')||'');
  return false;
}
function target(id, raw, purpose='api', method='GET') {
  const u=new URL(raw);
  const host=u.hostname;
  const native=platformHost(id,host);
  if (u.username || u.password) throw Error('地址拦截：包含凭证');
  const media=method==='GET' && ['audio','mediaRedirect'].includes(purpose);
  const matchedMedia=id==='kugou' && method==='GET' && (media || purpose==='resolve') &&
    u.host==='kw-bj.kuwo.cn' && /\/resource\/[\w/-]+\.(aac|mp3|flac|m4a)$/i.test(u.pathname);
  const biliEdge=media && id==='bilibili' && u.protocol==='https:' && u.port==='8082' &&
    /^xy\d+x\d+x\d+x\d+xy\.(mcdn\.bilivideo\.cn|edge\.mountaintoys\.cn)$/.test(host);
  if (u.port && !biliEdge) throw Error('端口拦截：'+host+':'+u.port);
  if (native && u.protocol==='http:') u.protocol='https:';
  if (u.protocol!=='https:') throw Error('地址拦截：仅支持 HTTPS');
  if (isIPv4(host) && !publicIP(host)) throw Error('地址拦截：非公网或本机');
  if (!native && !biliEdge && !matchedMedia &&
      !(media && purpose==='mediaRedirect' && isIPv4(host)) &&
      !(purpose==='resolve' && method==='GET' && resolver(id,u)))
    throw Error('地址拦截：'+host);
  return u;
}
function request(id, c, purpose='api') {
  return requestURL(id,c,purpose,0);
}
function requestAudio(id,c,options) {
  return requestURL(id,c,'audio',0,options);
}
async function requestURL(id, c, purpose, hops, options = {}) {
  const {signal,resume}=options;
  signal?.throwIfAborted();
  const raw=new URL(c.url);
  const audio=purpose==='audio' || purpose==='mediaRedirect';
  const method=String(c.method||'GET').toUpperCase();
  if (!['GET','POST'].includes(method)) throw Error('不支持该请求方式');
  for (const [k,v] of Object.entries(c.params||{})) {
    if(v!=null)raw.searchParams.append(k,typeof v==='object'?JSON.stringify(v):String(v));
  }
  const url=target(id,raw,purpose,method);
  const headers={'user-agent':'Mozilla/5.0','accept-encoding':'identity'};
  for (const [key,v] of Object.entries(c.headers||{})) {
    const k=key.toLowerCase();
    if (k==='access-token' && v) throw Error('未授权使用插件令牌');
    if (k==='range' && /^bytes=\d+-\d*$/.test(v)) headers.range=String(v);
    if (platformHost(id,url.hostname) && ['user-agent','referer','origin','content-type','accept','range'].includes(k)) headers[k]=String(v);
  }
  if (resume) {
    // 续传条件由宿主生成，只在已确认的完整媒体 URL 上发送。
    delete headers.range;
    if (url.href===resume.url) {
      headers.range='bytes='+resume.offset+'-';
      headers['if-range']=resume.etag;
    }
  }
  let body;
  if (method==='POST') {
    if (!headers['content-type']) headers['content-type']='application/json';
    body=typeof c.data==='string'?c.data:JSON.stringify(c.data||{});
  }
  const {address}=await dns.lookup(url.hostname,{family:4});
  signal?.throwIfAborted();
  if (!publicIP(address)) throw Error('地址拦截：非公网或本机');
  // 固定本次已核验的地址，TLS 仍校验原始主机名。
  const res=await new Promise((resolve,reject)=>{
    const req=https.request(url,{method,headers,agent:false,family:4,rejectUnauthorized:true,
      lookup:(_h,_o,cb)=>cb(null,address,4),
      signal:audio?signal:AbortSignal.timeout(9000)},response=>{
      // 若响应头后立即断开，异步迭代仍能读出已记录的流错误。
      if (audio) response.on?.('error',()=>{});
      resolve(response);
    });
    req.on('error',reject);
    req.setTimeout(12000,()=>req.destroy(Error('连接超时')));
    req.end(body);
  });
  const status=res.statusCode;
  if (status>=300 && status<400 && res.headers.location) {
    res.destroy();
    if(hops>=4 || method!=='GET' || url.href===resume?.url) throw Error('拒绝重定向');
    const next=audio && platformHost(id,url.hostname) ? 'mediaRedirect' : audio?'audio':purpose;
    return requestURL(id,{url:new URL(res.headers.location,url).href,headers},next,hops+1,options);
  }
  if (status<200 || status>=300) { res.destroy();throw Error('HTTP '+status); }
  if (audio) return {stream:res, hostname:url.hostname, url:url.href};
  if (purpose==='discovery' && !/^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml|javascript)(?:\s*;|$))/i.test(res.headers['content-type']||'')) {
    res.destroy();
    throw Error('发现仅允许元数据响应');
  }
  // 取链请求有时直接跳到音频。只交回已验证的地址，播放阶段重新校验并流式读取。
  const mediaHost=(id==='migu' && url.hostname==='freetyst.nf.migu.cn') ||
    (id==='netease' && url.hostname.endsWith('.music.126.net'));
  if (purpose==='resolve' && method==='GET' && hops>0 && mediaHost &&
      status===200 && !headers.range && /^audio\//i.test(res.headers['content-type']||'')) {
    res.destroy();
    return {mediaURL:url.href};
  }
  const chunks=[];
  let size=0;
  for await (const b of res) {
    size+=b.length;
    if(size>4*1024*1024)throw Error('响应过大');
    chunks.push(b);
  }
  let data=Buffer.concat(chunks).toString();
  try { data=JSON.parse(data); } catch {}
  return {data,status,headers:{'content-type':res.headers['content-type']}};
}
module.exports={request,requestAudio,target,publicIP,platforms};
