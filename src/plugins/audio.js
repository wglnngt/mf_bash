'use strict';

const {PassThrough}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {requestAudio}=require('./net');
const {describe}=require('./errors');

const prefetchBytes=8 * 1024 ** 2;
const maxResumes=2;
const identity = headers => !headers['content-encoding'] || headers['content-encoding'].toLowerCase()==='identity';
const nonAudio = headers => /text|json|html/i.test(headers['content-type']||'');

function resumeLength({statusCode,headers}) {
  const length=Number(headers['content-length']);
  if (statusCode===200 && !headers['content-range'] && identity(headers) &&
      /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(headers.etag||'') &&
      /^\d+$/.test(headers['content-length']||'') && Number.isSafeInteger(length) && length>0) return length;
}

function matches({stream,url}, expected, total) {
  const {headers}=stream;
  return url===expected.url && stream.statusCode===206 && headers.etag===expected.etag &&
    identity(headers) && !nonAudio(headers) && !/^\s*multipart\//i.test(headers['content-type']||'') &&
    headers['content-range']===`bytes ${expected.offset}-${total-1}/${total}` &&
    (headers['content-length']===undefined || headers['content-length']===String(total-expected.offset));
}

async function* audioChunks(id,media,onSource,signal) {
  const initial=await requestAudio(id,media,{signal}).catch(error=>{
    signal.throwIfAborted();
    throw Error('媒体请求 · '+describe(error));
  });
  let {stream}=initial;
  try {
    if (nonAudio(stream.headers)) throw Error('音源返回了非音频内容');
    const total=resumeLength(stream);
    const etag=stream.headers.etag;
    let offset=0, attempts=0;
    onSource(initial.hostname);
    for (;;) {
      try {
        for await (const chunk of stream) {
          if (total && chunk.length>total-offset) throw Error('音源数据长度不符');
          offset+=chunk.length;
          yield chunk;
        }
        if (total && offset!==total) throw Error('音源数据长度不符');
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (stream.complete || !['ECONNRESET','ETIMEDOUT','ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) throw error;
        if (!total || !offset || offset>=total) throw Error('音源传输中断');
        if (attempts===maxResumes) throw Error('音源传输中断 · 已达续传上限');
      }
      stream.destroy();
      const resume={url:initial.url,etag,offset};
      attempts++;
      const next=await requestAudio(id,media,{signal,resume}).catch(error=>{
        signal.throwIfAborted();
        throw Error('音源续传失败 · '+describe(error));
      });
      stream=next.stream;
      if (!matches(next,resume,total)) throw Error('音源续传响应不匹配');
    }
  } finally {
    stream.destroy();
  }
}

function playMedia(id,media,output,onSource=()=>{}) {
  // 重试在同一个来源迭代器内完成，不能按每个 HTTP 响应结束播放器管道。
  return pipeline(({signal})=>audioChunks(id,media,onSource,signal),
    new PassThrough({readableHighWaterMark:prefetchBytes}),output);
}

module.exports={playMedia};
