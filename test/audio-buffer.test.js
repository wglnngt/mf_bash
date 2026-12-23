'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {once} = require('node:events');
const {PassThrough, Writable} = require('node:stream');
const {openAudioBuffer} = require('../src/ui/audio-buffer');

function collect() {
  const chunks = [];
  const output = new Writable({highWaterMark:1, write(chunk, _, done) { chunks.push(chunk); done(); }});
  return {output, text:() => Buffer.concat(chunks).toString()};
}

function setup(t, limit) {
  const dir = fs.mkdtempSync(join(tmpdir(),'mf-buffer-test-'));
  const path = join(dir,'audio');
  t.after(() => fs.rmdirSync(dir));
  const buffer = openAudioBuffer(path, limit);
  t.after(() => buffer.close());
  return {buffer, dir};
}

test('在缓冲达到上限时不丢字节；清空同一个文件后可重新定位', async t => {
  const {buffer, dir} = setup(t, 8);
  let limited = 0;
  const source = new PassThrough();
  const track = buffer.track(source, () => limited++, assert.fail);
  const first = collect();
  track.attach(first.output);
  source.end('1234567890');
  await once(first.output,'finish');
  assert.equal(limited,1);
  assert.equal(first.text(),'1234567890');
  assert.ok(track.limited);
  track.stop();

  const next = new PassThrough();
  const replay = buffer.track(next, assert.fail, assert.fail);
  const nextPlayer = collect();
  next.end('abc');
  replay.attach(nextPlayer.output);
  await once(nextPlayer.output,'finish');
  assert.equal(nextPlayer.text(),'abc');
  const again = collect();
  replay.attach(again.output);
  await once(again.output,'finish');
  assert.equal(again.text(),'abc');
  assert.deepEqual(fs.readdirSync(dir),[]);
  replay.stop();
});

test('缓冲不可写时报告一次错误，不向播放端提交损坏数据', async t => {
  const {buffer} = setup(t, 8);
  const source = new PassThrough();
  const {output,text} = collect();
  const written = [];
  t.mock.method(fs,'writeSync',(_fd,_chunk,_offset,length)=>{written.push(length);return length-1;});
  let failed;
  const error = new Promise(resolve=>{failed=resolve;});
  const track = buffer.track(source, assert.fail, failed);
  track.attach(output);
  source.end('abc');
  await error;
  assert.deepEqual(written,[3]);
  assert.equal(text(),'');
  output.destroy();
});
