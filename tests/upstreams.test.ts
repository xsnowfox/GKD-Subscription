import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeUpstreamApps, readPersonalApps } from '../scripts/upstreams.ts';

const writeJson = (path: string, value: unknown) => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'gkd-upstreams-'));
  mkdirSync(join(root, 'rules/apps'), { recursive: true });
  writeJson(join(root, 'upstreams/sources.json5'), {
    sources: [
      { key: 'primary', repo: 'one/repo', ref: 'main', path: 'dist/a.json5', url: 'https://example.com/a' },
      { key: 'secondary', repo: 'two/repo', ref: 'main', path: 'dist/b.json5', url: 'https://example.com/b' },
    ],
  });
  writeJson(join(root, 'upstreams/key-map.json'), { groups: {}, categories: {} });
  writeJson(join(root, 'rules/apps/test.example.json5'), {
    id: 'test.example',
    name: '测试应用',
    groups: [
      { key: 20261023, name: '个人签到', enable: true, rules: [{ key: 0, matches: '[text="签到"]' }] },
    ],
  });
  const primary = {
    id: 1,
    version: 10,
    categories: [
      { key: 0, name: '功能类', enable: false },
      { key: 1, name: '开屏广告', enable: true },
    ],
    globalGroups: [{ key: 0, name: '全局开屏', rules: [{ key: 0, matches: '[text="跳过"]' }] }],
    apps: [{
      id: 'test.example',
      name: '测试应用',
      groups: [
        { key: 7, name: '开屏广告-弹窗', enable: false, snapshotUrls: ['https://snap/one'], rules: [
          { key: 0, matches: '[text="关闭"]', snapshotUrls: ['https://rule/one'] },
          { key: 1, matches: '[text="关闭"]', snapshotUrls: ['https://rule/duplicate'] },
        ] },
        { key: 9, name: '冲突组', enable: true, rules: [{ key: 0, matches: '[text="主源"]' }] },
        { key: 11, name: '功能类-基础', rules: [{ key: -1, matches: '[text="基础"]' }] },
      ],
    }],
  };
  const secondary = {
    id: 2,
    version: 20,
    categories: [
      { key: 4, name: '开屏广告', enable: true },
      { key: 5, name: '功能类', enable: false },
    ],
    globalGroups: [],
    apps: [{
      id: 'test.example',
      name: '另一个应用名',
      groups: [
        { key: 7, name: '开屏广告-弹窗', snapshotUrls: ['https://snap/two'], rules: [{ key: 0, matches: '[text="关闭"]' }] },
        { key: 8, name: '跨组引用', scopeKeys: [7], enable: false, rules: [{ key: 0, matches: '[text="下一步"]' }] },
        { key: 9, name: '冲突组', enable: false, rules: [{ key: 0, matches: '[text="副源"]' }] },
        { key: 10, name: '功能类-补充', rules: [{ key: 0, matches: '[text="补充"]' }] },
      ],
    }],
  };
  writeJson(join(root, 'upstreams/cache/primary.json5'), primary);
  writeJson(join(root, 'upstreams/cache/secondary.json5'), secondary);
  return { root, secondary };
}

test('合并保留个人规则、主源冲突优先、合并快照并映射 scopeKeys', () => {
  const { root } = makeRoot();
  try {
    const personal = readPersonalApps(root);
    const merged = mergeUpstreamApps(root, personal, true);
    const app = merged.apps.find((item) => item.id === 'test.example')!;
    const groups = app.groups!;
    const byName = (name: string) => groups.find((group) => group.name === name)!;

    assert.equal(byName('个人签到').key, 20261023);
    assert.equal(byName('冲突组').enable, true);
    assert.equal((byName('冲突组').rules as Array<{ matches: string }>)[0].matches, '[text="主源"]');
    assert.equal(byName('功能类-基础').enable, false);
    assert.equal(byName('功能类-补充').enable, false);
    assert.deepEqual(byName('开屏广告-弹窗').snapshotUrls, ['https://snap/one', 'https://snap/two']);
    assert.equal((byName('开屏广告-弹窗').rules as unknown[]).length, 1);
    assert.deepEqual(byName('跨组引用').scopeKeys, [byName('开屏广告-弹窗').key]);
    assert.equal(merged.conflicts.length, 1);
    assert.equal(merged.conflicts[0].winner, 'primary');
    assert.equal(merged.conflicts[0].candidate, 'secondary');
    assert.equal(merged.globalGroupsSkipped, 1);
    assert.equal(merged.categories.length, 5);
    assert.ok(merged.categories.some((category) => category.name === '个人签到'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('上游新组加入后，已有规则组 key 不变', () => {
  const { root, secondary } = makeRoot();
  try {
    const personal = readPersonalApps(root);
    const first = mergeUpstreamApps(root, personal, true);
    const firstKey = first.apps.find((app) => app.id === 'test.example')!.groups!.find((group) => group.name === '跨组引用')!.key;
    secondary.apps[0].groups.push({ key: 12, name: '新规则组', enable: false, rules: [{ key: 0, matches: '[text="新规则"]' }] });
    writeJson(join(root, 'upstreams/cache/secondary.json5'), secondary);

    const second = mergeUpstreamApps(root, personal, true);
    const secondGroups = second.apps.find((app) => app.id === 'test.example')!.groups!;
    assert.equal(secondGroups.find((group) => group.name === '跨组引用')!.key, firstKey);
    assert.ok(secondGroups.some((group) => group.name === '新规则组'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
