'use strict';

// 只输出分类和受控字段，避免把带签名的 URL 或令牌带进终端。
function describe(error) {
  const msg=String(error.message || error);
  if (/无(?:可播)?版权|没有版权|版权(?:受限|限制|到期)|无权播放|无可播权限|会员专享|付费歌曲/.test(msg))
    return '版权或播放权限受限';
  if (msg==='请求次数超限' || msg==='插件等待超时') return msg;
  if (/超时|timed? ?out/i.test(msg) || error.name==='TimeoutError' || ['ETIMEDOUT','ABORT_ERR'].includes(error.code))
    return '网络超时';
  if (/^(地址|端口)拦截：/.test(msg)) {
    if (typeof error==='string') return '地址拦截';
    return msg.split(/[?#\s]/)[0];
  }
  if (/未授权使用插件令牌/.test(msg)) return '未授权使用插件令牌';
  if (/响应过大/.test(msg)) return '接口响应过大';
  if (msg==='发现仅允许元数据响应') return msg;
  if (/^HTTP \d{3}$/.test(msg)) return '接口异常 '+msg;
  if (/^E[A-Z_]+$/.test(error.code||'')) return '网络异常 '+error.code;
  if (/certificate|TLS|SSL/i.test(msg)) return 'TLS 证书或连接异常';
  return '接口异常';
}

function failure(errors, reason) {
  const causes=[...new Set(errors.map(describe))];
  const blocks=causes.filter(s=>/^(地址|端口)拦截/.test(s));
  const parts=causes.filter(s=>!blocks.includes(s));
  if (reason) {
    const category=describe(String(reason));
    if (category!=='接口异常' || !causes.length) parts.unshift(category);
  }
  if (blocks.length) parts.push(blocks.length===1?blocks[0]:'安全策略拦截 '+blocks.length+' 类地址或端口');
  if (!parts.length) parts.push('未取得播放地址');
  return Error([...new Set(parts)].join('，'));
}
module.exports={describe,failure};
