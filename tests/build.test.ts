import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, validateApps } from '../scripts/build.ts';

const app = () => ({ id:'test.example', groups:[{key:1,name:'测试',enable:false,rules:[{key:1,matches:'[text="测试"]'}]}] });
test('空订阅首次 v1，重复构建不增加版本，新增及回退递增', () => {
  const dir = mkdtempSync(join(tmpdir(),'gkd-'));
  try {
    mkdirSync(join(dir,'rules/apps'),{recursive:true});
    assert.equal(build(dir).version,1);
    assert.equal(build(dir).version,1);
    const path=join(dir,'rules/apps/test.example.json5');
    writeFileSync(path,JSON.stringify(app()));
    assert.equal(build(dir,true).version,2);
    assert.equal(JSON.parse(readFileSync(join(dir,'dist/gkd.json5'),'utf8')).version,1);
    assert.equal(build(dir).version,2);
    assert.equal(build(dir).version,2);
    rmSync(path);
    assert.equal(build(dir).version,3);
    assert.equal(JSON.parse(readFileSync(join(dir,'dist/gkd.version.json5'),'utf8')).version,3);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('拒绝重复包名、重复规则 key、非法选择器、未声明启用状态', () => {
  assert.throws(()=>validateApps([app(),app()]),/重复/);
  const duplicate=app(); duplicate.groups[0].rules.push({...duplicate.groups[0].rules[0]});
  assert.throws(()=>validateApps([duplicate]),/重复/);
  const invalid=app(); invalid.groups[0].rules[0].matches='[';
  assert.throws(()=>validateApps([invalid]),/selector/);
  const missing=app(); Reflect.deleteProperty(missing.groups[0],'enable');
  assert.throws(()=>validateApps([missing]),/enable/);
});
test('失败不改已发布文件',()=>{
  const dir=mkdtempSync(join(tmpdir(),'gkd-'));
  try {
    mkdirSync(join(dir,'rules/apps'),{recursive:true}); build(dir);
    const file=join(dir,'dist/gkd.json5'), before=readFileSync(file,'utf8');
    writeFileSync(join(dir,'rules/apps/test.example.json5'),'{ broken');
    assert.throws(()=>build(dir));
    assert.equal(readFileSync(file,'utf8'),before);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
