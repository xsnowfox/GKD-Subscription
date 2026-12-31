import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSON5 from 'json5';
import { checkSubscription } from '@gkd-kit/tools';
import type { RawSubscription, RawApp } from '@gkd-kit/api';
import { mergeUpstreamApps, readPersonalApps } from './upstreams.ts';

const id = 183210609;
const base = 'https://raw.githubusercontent.com/xsnowfox/GKD-Subscription/main/dist';
const meta = {
  id, name: 'SnowFox 自定义订阅', author: 'xsnowfox',
  updateUrl: base + '/gkd.json5',
  checkUpdateUrl: base + '/gkd.version.json5',
  supportUri: 'https://github.com/xsnowfox/GKD-Subscription/issues',
  globalGroups: [],
};
type Obj = Record<string, unknown>;
function object(x: unknown, label: string): Obj {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(label + ': 必须是对象');
  return x as Obj;
}
function array(x: unknown, label: string): unknown[] {
  if (!Array.isArray(x)) throw new Error(label + ': 必须是数组');
  return x;
}
function key(x: unknown, label: string): number {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0 || x > 2147483647) throw new Error(label + ': 必须是非负 32 位整数');
  return x;
}
function ruleKey(x: unknown, label: string): number {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < -2147483648 || x > 2147483647) throw new Error(label + ': 必须是 32 位整数');
  return x;
}
function name(x: unknown, label: string): string {
  if (typeof x !== 'string' || !x.trim()) throw new Error(label + ': 必须是非空字符串');
  return x;
}
function selectors(x: unknown, label: string): string[] {
  const items = Array.isArray(x) ? x : [x];
  if (!items.length) throw new Error(label + ': 必须含选择器');
  return items.map(v => name(v, label));
}
function unique(set: Set<number|string>, val: number|string, label: string) {
  if (set.has(val)) throw new Error(label + ': 重复 ' + val);
  set.add(val);
}
function normalized(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(normalized);
  if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => [k,normalized(v)]));
  if (typeof x === 'number' && !Number.isFinite(x)) throw new Error('禁止 NaN 与 Infinity');
  return x;
}
const signature = (x: unknown) => JSON.stringify(normalized(x));
function summarizeApps(items: string[]): string {
  if (!items.length) return '无';
  if (items.length <= 20) return items.join('、');
  return items.slice(0, 20).join('、') + ' 等（共 ' + items.length + ' 个）';
}

export function validateApps(input: unknown[], categories: NonNullable<RawSubscription['categories']> = []): RawApp[] {
  const ids = new Set<number|string>();
  for (const value of input) {
    const app = object(value, '应用');
    const appId = name(app.id, '应用 ID');
    if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(appId)) throw new Error('非法包名: ' + appId);
    unique(ids, appId, '应用 ID');
    if (app.name !== undefined) name(app.name, appId + ' name');
    const groupKeys = new Set<number|string>();
    const groups = array(app.groups, appId + ' groups');
    if (!groups.length) throw new Error(appId + ': 应用必须含规则组');
    for (const g of groups) {
      const group = object(g, appId + ' group');
      const groupKey = key(group.key, '规则组 key');
      unique(groupKeys, groupKey, appId + ' 规则组 key');
      name(group.name, '规则组 name');
      if (typeof group.enable !== 'boolean') throw new Error('必须显式声明规则组 enable（未真机确认建议 false）');
      const rules = array(group.rules, 'rules');
      if (!rules.length) throw new Error('规则组必须含规则');
      const ruleKeys = new Set<number|string>(), ruleSigs = new Set<number|string>();
      for (const r of rules) {
        const rule = object(r, 'rule');
        unique(ruleKeys, ruleKey(rule.key, '规则 key'), '规则 key');
        const matches = rule.matches === undefined ? [] : selectors(rule.matches, 'matches');
        const anyMatches = rule.anyMatches === undefined ? [] : selectors(rule.anyMatches, 'anyMatches');
        if (!matches.length && !anyMatches.length) throw new Error('规则必须含 matches 或 anyMatches');
        const excludes = rule.excludeMatches === undefined ? [] : selectors(rule.excludeMatches, 'excludeMatches');
        const { key: _key, name: _name, snapshotUrls: _snap, exampleUrls: _example, ...rest } = rule;
        unique(ruleSigs, signature({...rest, matches, anyMatches, excludeMatches: excludes}), '组内重复规则');
      }
    }
  }
  const apps = input as RawApp[];
  signature(apps);
  checkSubscription({...meta, categories, version: 1, apps});
  return apps;
}

export function build(root: string, check = false) {
  const merged = mergeUpstreamApps(root, readPersonalApps(root), false);
  const apps = validateApps(merged.apps, merged.categories);
  const dist = join(root, 'dist');
  const output = join(dist, 'gkd.json5');
  const versionFile = join(dist, 'gkd.version.json5');
  const log = join(root, 'CHANGELOG.md');
  const old = existsSync(output) ? JSON5.parse(readFileSync(output, 'utf8')) as RawSubscription : undefined;
  if (old && (old.id !== id || key(old.version, '旧版本号') < 1)) throw new Error('历史订阅 ID/版本异常');
  if (old) {
    const marker = JSON5.parse(readFileSync(versionFile, 'utf8'));
    if (marker.id !== old.id || marker.version !== old.version) throw new Error('版本文件与订阅不一致');
  }
  const candidate: RawSubscription = {...meta, categories: merged.categories, apps, version: old?.version ?? 1};
  const changed = !old || signature(old) !== signature(candidate);
  if (!changed) {
    console.log('订阅内容未变化，保持 v' + candidate.version);
    return candidate;
  }
  if (old) candidate.version = key(old.version + 1, '新版本号');
  if (check) { console.log('规则校验通过，预计发布 v' + candidate.version); return candidate; }
  const before = new Map((old?.apps ?? []).map(a => [a.id,a]));
  const after = new Map(apps.map(a => [a.id,a]));
  const added = apps.filter(a => !before.has(a.id)).map(a => a.id);
  const removed = [...before.keys()].filter(k => !after.has(k));
  const modified = apps.filter(a => before.has(a.id) && signature(before.get(a.id)) !== signature(a)).map(a => a.id);
  const changes = [
    '## v' + candidate.version,
    '',
    old ? '订阅内容更新。' : '初始化空规则订阅。',
    '- 新增应用：' + summarizeApps(added),
    '- 修改应用：' + summarizeApps(modified),
    '- 删除应用：' + summarizeApps(removed),
    '- 当前应用：' + apps.length + '；规则组：' + apps.reduce((n,a) => n+a.groups.length,0),
    '- 上游来源：' + (merged.sourceStats.map((source) => source.source + ' v' + source.version).join('、') || '无'),
    '- 同名行为差异：' + merged.conflicts.length + '；暂缓全局组：' + merged.globalGroupsSkipped,
    '',
  ].join('\n');
  const prior = existsSync(log) ? readFileSync(log,'utf8').replace(/^# 更新日志\s*/, '') : '';
  mkdirSync(dist, {recursive:true});
  // 标准 JSON 也是合法 JSON5，便于客户端和其他工具读取。
  writeFileSync(output, JSON.stringify(candidate,null,2)+'\n');
  writeFileSync(versionFile, JSON.stringify({id,version:candidate.version},null,2)+'\n');
  writeFileSync(log, '# 更新日志\n\n'+changes+'\n'+prior);
  console.log('构建完成：v'+candidate.version);
  return candidate;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  build(process.cwd(), process.argv.includes('--check'));
}

