'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {existsSync}=require('node:fs');
const {join}=require('node:path');
const {target,publicIP}=require('../src/plugins/net');
const {activeSnapshot,pluginDirectory}=require('../src/plugins/plugin-store');
test('仅接受同平台 HTTPS、标准端口及无凭证地址',()=>{
  assert.equal(target('kuwo','http://car-er.kuwo.cn/play').href,'https://car-er.kuwo.cn/play');
  for(const u of ['file:///etc/hosts','https://127.0.0.1','https://kuwo.cn.example.com',
    'https://www.kuwo.cn:8080','https://u@kuwo.cn','https://music.163.com']){
    assert.throws(()=>target('kuwo',u));
  }
  for(const ip of ['127.0.0.1','169.254.169.254','10.1.2.3','192.168.1.1','100.64.1.2','0.0.0.0'])
    assert.equal(publicIP(ip),false);
  assert.equal(publicIP('8.8.8.8'),true);
});
const hasLocalPlugins=existsSync(join(pluginDirectory(activeSnapshot().current),'main.json'));
test('七个已安装的原始插件可独立离线加载',
  {skip:hasLocalPlugins ? false : '需先通过 --update 安装原始插件'},()=>{
  const info=JSON.parse(execFileSync(process.execPath,[join(__dirname,'..','mf.js'),'info']));
  assert.deepEqual(info.map(p=>p.id).sort(),['bilibili','kugou','kuwo','migu','netease','qishui','qq']);
  for(const p of info) {
    assert.match(p.version,/^\d+\.\d+\.\d+$/);
    assert.ok(p.deps.includes('axios'));
  }
});
