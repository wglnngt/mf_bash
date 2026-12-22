'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {activeSnapshot, installedSnapshot, callPlugin, pluginDirectory, pluginIds} = require('../src/plugins/plugin-store');
const {update, rollback} = require('../src/plugins/update-plugins');

const manifest = 'https://hebijunge.github.io/musicfree-plugins/sub/padao/main.json';
const rawURL = id => 'https://raw.githubusercontent.com/hebijunge/musicfree-plugins/master/plugins/' + id + '-source.plugin.js';
const apiURL = id => 'https://api.github.com/repos/hebijunge/musicfree-plugins/contents/plugins/' + id + '-source.plugin.js?ref=master';
const plugin = (version, withLyrics = true) => Buffer.from(
  'module.exports={version:' + JSON.stringify(version) +
  ',search(){return {data:[]}},getMediaSource(){return {}}' +
  (withLyrics ? ',getLyric(){return {rawLrc:"[00:00.00]测试"}}' : '') + '};\n'
);

function fixture(t, withLocalPlugins = true) {
  const directory = fs.mkdtempSync(join(tmpdir(), 'mf-update-test-'));
  const root = join(directory, 'plugins');
  t.after(() => fs.rmSync(directory, {recursive:true, force:true}));
  const plugins = pluginIds.map(id => ({name:id, version:'1.0.0', url:'https://mirror.invalid/' + rawURL(id)}));
  const remote = new Map(pluginIds.map(id => [apiURL(id), plugin('1.0.0')]));
  if (withLocalPlugins) {
    fs.mkdirSync(root);
    fs.writeFileSync(join(root,'main.json'), JSON.stringify({plugins}));
    for (const id of pluginIds) fs.writeFileSync(join(root,id+'.js'), remote.get(apiURL(id)));
  }
  const get = async (url, limit, accept) => {
    if (url === manifest) return Buffer.from(JSON.stringify({plugins}));
    assert.ok(remote.has(url), '脚本只能从原仓库固定路径下载');
    assert.equal(accept, 'application/vnd.github.raw+json');
    return remote.get(url);
  };
  return {root, plugins, remote, get};
}

test('无本地插件时可安装第一套资源，且回退不会指向空目录', async t => {
  const {root, get} = fixture(t, false);
  assert.throws(() => installedSnapshot(root), /先运行 .*--update/);
  assert.equal(rollback(root),false);
  const changes = await update(root,get);
  assert.deepEqual(changes.map(({id,oldVersion}) => [id,oldVersion]),pluginIds.map(id => [id,null]));
  const current = installedSnapshot(root);
  assert.deepEqual(activeSnapshot(root),{current,previous:null});
  const info = await callPlugin(pluginDirectory(current,root),'kuwo','info',[]);
  assert.equal(info.version,'1.0.0');
  assert.equal(rollback(root),false);
});

test('镜像变化无需写入，恶意替换仓库路径或缺少平台时不触碰本地版本', async t => {
  const {root, plugins, get} = fixture(t);
  plugins[0].url = 'https://other-mirror.invalid/' + rawURL(pluginIds[0]);
  assert.deepEqual(await update(root,get), []);
  assert.equal(fs.existsSync(join(root,'.versions')),false);
  plugins[0].url = plugins[0].url.replace('/hebijunge/', '/other-owner/');
  await assert.rejects(update(root,get), /订阅缺少原仓库平台/);
  assert.deepEqual(activeSnapshot(root),{current:'bundled',previous:null});
});

test('完整更新后可还原，旧会话仍能读取原插件集，脚本内容变化也会更新', async t => {
  const {root, plugins, remote, get} = fixture(t);
  assert.equal(rollback(root),false);
  plugins.find(entry => entry.name === 'kuwo').version = '1.0.1';
  remote.set(apiURL('kuwo'),plugin('1.0.1'));
  remote.set(apiURL('qq'),Buffer.concat([plugin('1.0.0'),Buffer.from('// 调整脚本内容\n')]));

  const changes = await update(root,get);
  assert.deepEqual(changes.map(({id,oldVersion,version}) => [id,oldVersion,version]),
    [['kuwo','1.0.0','1.0.1'],['qq','1.0.0','1.0.0']]);
  const {current, previous} = activeSnapshot(root);
  assert.equal(previous,'bundled');
  const pinned = pluginDirectory(current,root);
  assert.equal((await callPlugin(pinned,'kuwo','info',[])).version,'1.0.1');
  assert.equal((await callPlugin(pluginDirectory(previous,root),'kuwo','info',[])).version,'1.0.0');
  assert.deepEqual(await update(root,get),[]);

  fs.mkdirSync(join(root,'.update-lock'));
  assert.throws(() => rollback(root),/已有插件切换操作/);
  assert.equal(activeSnapshot(root).current,current);
  fs.rmdirSync(join(root,'.update-lock'));
  assert.equal(rollback(root),true);
  assert.equal(activeSnapshot(root).current,'bundled');
  assert.equal((await callPlugin(pinned,'kuwo','info',[])).version,'1.0.1');
  assert.equal(rollback(root),true);
  assert.equal(activeSnapshot(root).current,current);
});

test('下载失败或任一脚本缺少歌词接口时，当前插件集保持可用', async t => {
  const {root, remote, get} = fixture(t);
  await assert.rejects(update(root, async (...args) => {
    if (args[0] === apiURL('migu')) throw Error('模拟下载中断');
    return get(...args);
  }), /migu：模拟下载中断/);
  assert.equal(fs.existsSync(join(root,'.versions')),false);

  remote.set(apiURL('migu'), plugin('1.0.1',false));
  await assert.rejects(update(root,get),/migu 加载校验失败：缺少 getLyric/);
  assert.deepEqual(activeSnapshot(root),{current:'bundled',previous:null});
  assert.deepEqual(fs.readdirSync(join(root,'.versions')),[]);
  assert.equal((await callPlugin(pluginDirectory('bundled',root),'migu','info',[])).version,'1.0.0');
});

test('校验阶段取消会清理临时版本并保留当前版本', async t => {
  const {root, remote, get} = fixture(t);
  remote.set(apiURL('kuwo'), plugin('1.0.1'));
  const controller = new AbortController();
  const makeDir = fs.mkdtempSync;
  const stage = t.mock.method(fs, 'mkdtempSync', prefix => {
    const directory = makeDir(prefix);
    queueMicrotask(() => controller.abort());
    return directory;
  });
  await assert.rejects(update(root,get,controller.signal), {name:'AbortError'});
  assert.equal(stage.mock.callCount(),1);
  assert.deepEqual(activeSnapshot(root),{current:'bundled',previous:null});
  assert.deepEqual(fs.readdirSync(join(root,'.versions')),[]);
});
