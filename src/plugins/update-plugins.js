'use strict';

const fs = require('node:fs');
const {basename, join} = require('node:path');
const {pluginsRoot, pluginIds, pointerFile, activeSnapshot, pluginDirectory, callPlugin} = require('./plugin-store');

const subscription = 'https://hebijunge.github.io/musicfree-plugins/sub/padao/main.json';
const repo = 'https://raw.githubusercontent.com/hebijunge/musicfree-plugins/master/plugins/';
const fileURL = id => repo + id + '-source.plugin.js';
const contentsURL = id => 'https://api.github.com/repos/hebijunge/musicfree-plugins/contents/plugins/' +
  id + '-source.plugin.js?ref=master';
const rawMediaType = 'application/vnd.github.raw+json';
const manifestLimit = 128 * 1024;
const pluginLimit = 2 * 1024 * 1024;
const downloadTimeout = 20000;

function catalog(raw) {
  const {plugins} = JSON.parse(raw);
  if (!Array.isArray(plugins)) throw Error('订阅缺少插件清单');
  const entries = new Map();
  for (const entry of plugins) {
    let url;
    try { url = new URL(entry?.url); }
    catch { continue; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) continue;
    // 允许订阅更换镜像，但实际请求始终使用固定的原仓库地址。
    const id = pluginIds.find(id => url.href === fileURL(id) || url.pathname === '/' + fileURL(id));
    if (!id) continue;
    if (entries.has(id)) throw Error('订阅重复的平台：' + id);
    const {name, version} = entry;
    if (typeof name !== 'string' || !name.trim() || /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(name) ||
        typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      throw Error('无效的清单元数据：' + id);
    }
    entries.set(id, {name, version, url:fileURL(id)});
  }
  for (const id of pluginIds) {
    if (!entries.has(id)) throw Error('订阅缺少原仓库平台：' + id);
  }
  return entries;
}

async function download(url, limit, accept = 'application/json', cancel) {
  const timeout = AbortSignal.timeout(downloadTimeout);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  let response;
  try {
    response = await fetch(url, {headers:{accept}, redirect:'error', signal});
  } catch (error) {
    const code = error.cause?.code;
    if (error.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT') throw Error('下载连接超时');
    if (code) throw Error('下载连接失败：' + code);
    throw error;
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    throw Error('下载失败，HTTP ' + response.status);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw Error('下载内容超出大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function readCatalog(directory) {
  return catalog(fs.readFileSync(join(directory, 'main.json'), 'utf8'));
}

function ensureSameSnapshot(root, expected) {
  const actual = activeSnapshot(root);
  if (actual.current !== expected.current || actual.previous !== expected.previous) {
    throw Error('插件集已被另一操作切换，请重新运行');
  }
}

function activate(root, expected, next) {
  const lock = join(root, '.update-lock');
  try { fs.mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('已有插件切换操作，锁目录：' + lock);
    throw error;
  }
  const temp = join(lock, 'selection.json');
  try {
    ensureSameSnapshot(root, expected);
    fs.writeFileSync(temp, JSON.stringify(next) + '\n', {flag:'wx'});
    fs.renameSync(temp, join(root, pointerFile));
  } finally {
    try {
      fs.rmSync(temp, {force:true});
      fs.rmdirSync(lock);
    } catch (error) {
      console.error('无法清理更新锁目录 ' + lock + '：' + error.message);
    }
  }
}

async function validate(directory) {
  const results = await Promise.allSettled(pluginIds.map(id => callPlugin(directory,id,'validate',[])));
  return results.map((result, index) => {
    if (result.status === 'rejected') throw Error(pluginIds[index] + ' 加载校验失败：' + result.reason.message);
    return result.value.version;
  });
}

async function update(root = pluginsRoot, get = download, signal) {
  signal?.throwIfAborted();
  const current = activeSnapshot(root);
  const previousDir = pluginDirectory(current.current, root);
  let previous;
  try { previous = readCatalog(previousDir); }
  catch (error) {
    if (current.current !== 'bundled' || current.previous || error.code !== 'ENOENT') throw error;
    // 公开仓库只包含播放器，初次安装时没有本地清单或插件。
    previous = null;
  }
  const remote = catalog((await get(subscription, manifestLimit, undefined, signal)).toString('utf8'));
  const resources = await Promise.all(pluginIds.map(async id => {
    const entry = remote.get(id);
    let content;
    try { content = await get(contentsURL(id), pluginLimit, rawMediaType, signal); }
    catch (error) { throw Error(entry.name + '：' + error.message); }
    const oldEntry = previous?.get(id);
    const scriptChanged = !oldEntry || !content.equals(fs.readFileSync(join(previousDir,id+'.js')));
    return {id, entry, oldVersion:oldEntry?.version ?? null, content, scriptChanged,
      changed:scriptChanged || entry.version !== oldEntry.version || entry.name !== oldEntry.name};
  }));
  signal?.throwIfAborted();
  if (!resources.some(item => item.changed)) {
    ensureSameSnapshot(root, current);
    return [];
  }

  const versions = join(root, '.versions');
  fs.mkdirSync(versions, {recursive:true});
  const directory = fs.mkdtempSync(join(versions, 'set-'));
  const files = ['main.json', ...pluginIds.map(id => id + '.js')];
  let activated = false;
  try {
    for (const item of resources) fs.writeFileSync(join(directory,item.id+'.js'), item.content, {flag:'wx'});
    const manifest = {plugins:resources.map(item => item.entry)};
    fs.writeFileSync(join(directory,'main.json'), JSON.stringify(manifest,null,2) + '\n', {flag:'wx'});
    const loadedVersions = await validate(directory);
    signal?.throwIfAborted();
    activate(root, current, {current:basename(directory), previous:previous ? current.current : null});
    activated = true;
    return resources.flatMap(({id,entry,oldVersion,scriptChanged,changed}, index) =>
      changed ? [{id, entry, oldVersion, scriptChanged, version:loadedVersions[index]}] : []);
  } finally {
    if (!activated) {
      for (const filename of files) fs.rmSync(join(directory,filename), {force:true});
      fs.rmdirSync(directory);
    }
  }
}

function rollback(root = pluginsRoot) {
  const current = activeSnapshot(root);
  if (!current.previous) return false;
  const directory = pluginDirectory(current.previous, root);
  readCatalog(directory);
  for (const id of pluginIds) fs.accessSync(join(directory,id+'.js'), fs.constants.R_OK);
  activate(root, current, {current:current.previous, previous:current.current});
  return true;
}

async function main(action) {
  if (action === '--rollback') {
    console.log(rollback() ? '已切换至上一套插件。重新启动播放器后生效。' : '没有可恢复的上一套插件。');
    return;
  }
  if (action !== '--update') throw Error('请使用 --update 或 --rollback');
  const changes = await update();
  if (!changes.length) {
    console.log('7 个平台的插件资源与订阅一致。');
    return;
  }
  for (const {entry,oldVersion,scriptChanged,version} of changes) {
    const change = oldVersion === null ? '已安装 ' + entry.version :
      entry.version !== oldVersion ? oldVersion + ' → ' + entry.version :
      scriptChanged ? entry.version + '（脚本内容已更新）' : entry.version + '（清单信息已更新）';
    console.log(entry.name + ' · ' + change + (version === entry.version ? '' : '，脚本自报 ' + version));
  }
  console.log('已切换完整插件集。重新启动播放器后生效。');
}

async function runForUI() {
  if (!process.connected) return;
  const cancel = new AbortController();
  process.once('disconnect', () => cancel.abort());
  let result;
  try {
    const changes = await update(pluginsRoot, download, cancel.signal);
    const restart = activeSnapshot().current !== process.env.MF_BASH_PLUGIN_SNAPSHOT;
    result = {changes, restart};
  } catch (error) {
    if (cancel.signal.aborted) return;
    result = {error:error.message};
    process.exitCode = 1;
  }
  // 界面退出时 IPC 会关闭。已完成的原子切换保留，未切换的临时目录由 update 清理。
  if (process.connected) process.send(result, () => {
    if (process.connected) process.disconnect();
  });
}

async function entryPoint(action) {
  if (action === '--update' && process.send) return runForUI();
  return main(action);
}

if (require.main === module) entryPoint(process.argv[2]).catch(error => {
  console.error('插件操作失败 · ' + error.message);
  process.exitCode = 1;
});
module.exports = {update, rollback};
