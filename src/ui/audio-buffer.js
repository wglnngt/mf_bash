'use strict';

const fs = require('node:fs');

const limitBytes = 64 * 1024 ** 2;
const blockBytes = 64 * 1024;

function openAudioBuffer(path, limit = limitBytes) {
  const fd = fs.openSync(path, 'wx+', 0o600);
  try {
    // 目录项在播放前移除，进程被强制终止时由系统释放文件。
    fs.unlinkSync(path);
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
  return {
    close: () => fs.closeSync(fd),
    track(source, onLimit, onError) {
      fs.ftruncateSync(fd, 0);
      return bufferTrack(fd, source, limit, onLimit, onError);
    }
  };
}

function bufferTrack(fd, source, limit, onLimit, onError) {
  let size = 0, limited = false, stopped = false, scheduled, reader;
  function schedule() {
    if (!stopped && !scheduled) scheduled = setImmediate(pump);
  }
  function attach(output) {
    reader?.output.off('drain', drain);
    reader = output && {output, offset:0, ready:true};
    output?.on('drain', drain);
    schedule();
  }
  function drain() {
    reader.ready = true;
    schedule();
  }
  function deliver(chunk) {
    reader.ready = reader.output.write(chunk);
  }
  function pump() {
    scheduled = null;
    let progressed = false;
    try {
      if (!limited && source.readableLength) {
        const chunk = source.read(Math.min(source.readableLength, blockBytes, limit-size));
        if (chunk?.length) {
          const written = fs.writeSync(fd, chunk, 0, chunk.length, size);
          if (written !== chunk.length) throw Error('缓冲写入不完整');
          size += written;
          progressed = true;
        }
      }
      if (!limited && size === limit && source.readableLength > 0) {
        limited = true;
        onLimit();
      }
      if (reader?.ready && !reader.output.destroyed) {
        if (reader.offset < size) {
          const chunk = Buffer.allocUnsafe(Math.min(blockBytes, size-reader.offset));
          const read = fs.readSync(fd, chunk, 0, chunk.length, reader.offset);
          if (read !== chunk.length) throw Error('缓冲读取不完整');
          reader.offset += read;
          deliver(chunk);
          progressed = true;
        } else if (limited && source.readableLength) {
          const chunk = source.read(Math.min(blockBytes, source.readableLength));
          if (chunk?.length) { deliver(chunk); progressed = true; }
        } else if (source.readableEnded) {
          const {output} = reader;
          attach(null);
          output.end();
        }
      }
      // 读出恰好剩余的字节后，通知 Readable 推进待发的 end 事件。
      if (!source.readableLength && !source.readableEnded) source.read(0);
    } catch {
      stop();
      onError();
      return;
    }
    if (progressed) schedule();
  }
  function stop() {
    stopped = true;
    clearImmediate(scheduled);
    source.off('readable', schedule).off('end', schedule);
    reader?.output.off('drain', drain);
    reader = null;
  }
  source.on('readable', schedule).on('end', schedule);
  schedule();
  return {attach, stop, get limited() {return limited;}};
}

module.exports = {openAudioBuffer};
