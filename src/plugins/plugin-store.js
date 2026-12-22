'use strict';

const {execFile} = require('node:child_process');
const {existsSync, readFileSync} = require('node:fs');
const {join} = require('node:path');

const pluginsRoot = join(__dirname, '..', '..', 'plugins');
const pluginIds = ['kugou','kuwo','qq','migu','netease','qishui','bilibili'];
const pointerFile = '.active.json';

function pluginDirectory(snapshot, root = pluginsRoot) {
  if (snapshot === 'bundled') return root;
  if (typeof snapshot === 'string' && /^set-[A-Za-z0-9]{6}$/.test(snapshot)) {
    return join(root, '.versions', snapshot);
  }
  throw Error('无效的插件集标识');
}

function activeSnapshot(root = pluginsRoot) {
  let raw;
  try {
    raw = readFileSync(join(root, pointerFile), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {current:'bundled', previous:null};
    throw error;
  }
  const {current, previous} = JSON.parse(raw);
  pluginDirectory(current, root);
  if (previous !== null) pluginDirectory(previous, root);
  return {current, previous};
}

function installedSnapshot(root = pluginsRoot) {
  const {current} = activeSnapshot(root);
  if (!existsSync(join(pluginDirectory(current, root), 'main.json'))) {
    throw Error('缺少本地平台插件，请先运行 ./mf-ui.sh --update');
  }
  return current;
}

function callPlugin(directory, id, fn, params) {
  return new Promise((resolve, reject) => {
    const proc = execFile(process.execPath,
      ['--max-old-space-size=112', join(__dirname, 'worker.js'), id, directory],
      {timeout:35000, killSignal:'SIGKILL', maxBuffer:2**20, env:{}}, (error, out, err) => {
        if (error) {
          const message = err.replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ').trim().slice(0,160);
          return reject(Error(error.killed ? '插件超时或输出过大' : message || '插件异常'));
        }
        try { resolve(JSON.parse(out)); }
        catch { reject(Error('无效插件输出')); }
      });
    proc.stdin.on('error', () => {});
    proc.stdin.end(JSON.stringify({fn, params}));
  });
}

module.exports = {pluginsRoot, pluginIds, pointerFile, activeSnapshot, installedSnapshot, pluginDirectory, callPlugin};
