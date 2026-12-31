import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import JSON5 from 'json5';
import type { RawApp, RawSubscription } from '@gkd-kit/api';

type Obj = Record<string, unknown>;
type Source = { key: string; repo: string; ref: string; path: string; url: string };
type InputApp = RawApp & Obj;
type Group = Obj & { key: number; name: string; rules: unknown[] };
type KeyMap = { groups: Record<string, number>; categories: Record<string, number> };
type Candidate = {
  source: string;
  appId: string;
  appName?: string;
  group: Group;
  sourceKey: number;
  identity: string;
};
type Conflict = {
  appId: string;
  groupName: string;
  winner: string;
  candidate: string;
  winnerHash: string;
  candidateHash: string;
};

export type MergeResult = {
  apps: RawApp[];
  categories: NonNullable<RawSubscription['categories']>;
  conflicts: Conflict[];
  globalGroupsSkipped: number;
  emptyGroupsSkipped: number;
  sourceStats: Array<{ source: string; version: number; apps: number; groups: number; globalGroups: number }>;
};

const sourcesFile = (root: string) => join(root, 'upstreams/sources.json5');
const cacheDir = (root: string) => join(root, 'upstreams/cache');
const keyMapFile = (root: string) => join(root, 'upstreams/key-map.json');
const identityKey = (appId: string, groupName: string) => JSON.stringify([appId, groupName]);
const sourceKey = (source: string, appId: string) => JSON.stringify([source, appId]);

function asObject(value: unknown, label: string): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' 必须是对象');
  return value as Obj;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(label + ' 必须是数组');
  return value;
}

function signedKey(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < -2147483648 || value > 2147483647) {
    throw new Error(label + ' 必须是 32 位整数');
  }
  return value;
}

function readJson5(path: string): Obj {
  return asObject(JSON5.parse(readFileSync(path, 'utf8')), path);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readSources(root: string): Source[] {
  const config = readJson5(sourcesFile(root));
  const items = asArray(config.sources, 'upstreams.sources');
  return items.map((value) => {
    const item = asObject(value, 'upstream source');
    for (const field of ['key', 'repo', 'ref', 'path', 'url']) {
      if (typeof item[field] !== 'string' || !item[field]) throw new Error('upstream source 缺少 ' + field);
    }
    return item as unknown as Source;
  });
}

function readKeyMap(root: string): KeyMap {
  const path = keyMapFile(root);
  if (!existsSync(path)) return { groups: {}, categories: {} };
  const value = readJson5(path);
  const groups = asObject(value.groups ?? {}, 'key-map.groups') as Record<string, number>;
  const categories = asObject(value.categories ?? {}, 'key-map.categories') as Record<string, number>;
  for (const [identity, key] of Object.entries(groups)) {
    if (!Number.isSafeInteger(key) || key < 0 || key > 2147483647) throw new Error('key-map 规则组 key 无效: ' + identity);
  }
  for (const [name, key] of Object.entries(categories)) {
    if (!Number.isSafeInteger(key) || key < 0 || key > 2147483647) throw new Error('key-map 分类 key 无效: ' + name);
  }
  return { groups: { ...groups }, categories: { ...categories } };
}

function writeKeyMap(root: string, value: KeyMap): void {
  writeFileSync(keyMapFile(root), JSON.stringify(value, null, 2) + '\n');
}

function normalizeRules(value: unknown, label: string): unknown[] {
  const input = Array.isArray(value) ? value : [value];
  if (!input.length) throw new Error(label + ' 规则列表为空');
  const explicit = new Set<number>();
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const existing = (item as Obj).key;
    if (existing === undefined) continue;
    const ruleKey = signedKey(existing, label + ' rule key');
    if (explicit.has(ruleKey)) throw new Error(label + ' rule key 重复: ' + ruleKey);
    explicit.add(ruleKey);
  }
  const keys = new Set(explicit);
  let nextImplicitKey = 0;
  const normalized = input.map((item, index) => {
    let rule: Obj;
    if (typeof item === 'string') {
      if (!item.trim()) throw new Error(label + ' 含空选择器');
      rule = { matches: item };
    } else {
      rule = clone(asObject(item, label + ' rule'));
    }
    if (rule.key === undefined) {
      while (keys.has(nextImplicitKey)) nextImplicitKey++;
      rule.key = nextImplicitKey;
      keys.add(nextImplicitKey++);
    }
    const ruleKey = signedKey(rule.key, label + ' rule key');
    if (!explicit.has(ruleKey) && !keys.has(ruleKey)) keys.add(ruleKey);
    const hasMatches = rule.matches !== undefined || rule.anyMatches !== undefined;
    if (!hasMatches) throw new Error(label + ' rule 缺少 matches 或 anyMatches');
    return rule;
  });
  const uniqueRules: Obj[] = [];
  const byBehavior = new Map<string, Obj>();
  const aliases = new Map<number, number>();
  for (const rule of normalized) {
    const signature = JSON.stringify(behaviorShape(rule));
    const existing = byBehavior.get(signature);
    if (!existing) {
      byBehavior.set(signature, rule as Obj);
      uniqueRules.push(rule as Obj);
      continue;
    }
    aliases.set(rule.key as number, existing.key as number);
    unionUrls(existing, rule as Obj);
  }
  if (aliases.size) {
    for (const rule of uniqueRules) {
      for (const field of ['preKeys', 'actionCdKey', 'actionMaximumKey']) {
        const value = rule[field];
        if (typeof value === 'number') rule[field] = aliases.get(value) ?? value;
        else if (Array.isArray(value)) rule[field] = value.map((key) => typeof key === 'number' ? aliases.get(key) ?? key : key);
      }
    }
  }
  return uniqueRules;
}

function effectiveEnable(group: Obj, categories: Obj[], groupName: string): boolean {
  const matched = categories
    .filter((category) => typeof category.name === 'string' && groupName.startsWith(category.name))
    .sort((a, b) => String(b.name).length - String(a.name).length)[0];
  if (matched?.enable === true || matched?.enable === false) return matched.enable;
  if (group.enable === true || group.enable === false) return group.enable;
  return true;
}

function normalizeGroup(value: unknown, categories: Obj[], appId: string, index: number): Group {
  const raw = asObject(value, appId + ' group');
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(appId + ' group name 无效');
  const key = signedKey(raw.key === undefined ? index : raw.key, appId + ' group key');
  const group = clone(raw) as Group;
  group.key = key;
  group.rules = normalizeRules(raw.rules, appId + '/' + raw.name);
  group.enable = effectiveEnable(raw, categories, raw.name);
  return group;
}

function behaviorShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(behaviorShape);
  if (value && typeof value === 'object') {
    const ignored = new Set(['key', 'name', 'desc', 'snapshotUrls', 'exampleUrls']);
    const output: Obj = {};
    for (const [field, child] of Object.entries(value as Obj).sort(([a], [b]) => a.localeCompare(b))) {
      if (!ignored.has(field)) output[field] = behaviorShape(child);
    }
    return output;
  }
  return value;
}

function behaviorSignature(group: Group): string {
  return JSON.stringify(behaviorShape(group));
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
}

function unionUrls(target: Obj, source: Obj): void {
  for (const field of ['snapshotUrls', 'exampleUrls', 'excludeSnapshotUrls']) {
    const left = target[field] === undefined ? [] : Array.isArray(target[field]) ? target[field] as unknown[] : [target[field]];
    const right = source[field] === undefined ? [] : Array.isArray(source[field]) ? source[field] as unknown[] : [source[field]];
    if (right.length) target[field] = [...new Set([...left, ...right])];
  }
}

function mergeMetadata(target: Group, source: Group): void {
  unionUrls(target, source);
  if (target.rules.length !== source.rules.length) return;
  for (let index = 0; index < target.rules.length; index++) {
    const left = target.rules[index];
    const right = source.rules[index];
    if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
      unionUrls(left as Obj, right as Obj);
    }
  }
}

function parseIdentity(value: string): [string, string] | undefined {
  try {
    const parsed = JSON.parse(value) as unknown[];
    if (typeof parsed[0] === 'string' && typeof parsed[1] === 'string') return [parsed[0], parsed[1]];
  } catch {
    return undefined;
  }
  return undefined;
}

function reserveExistingKeys(keyMap: KeyMap, personalApps: RawApp[]): Map<string, Set<number>> {
  const used = new Map<string, Set<number>>();
  const get = (appId: string) => {
    let keys = used.get(appId);
    if (!keys) {
      keys = new Set<number>();
      used.set(appId, keys);
    }
    return keys;
  };
  for (const appValue of personalApps) {
    const app = appValue as InputApp;
    for (const groupValue of asArray(app.groups, String(app.id) + ' groups')) {
      const group = asObject(groupValue, String(app.id) + ' group');
      if (typeof group.key === 'number') get(String(app.id)).add(group.key);
    }
  }
  for (const [identity, key] of Object.entries(keyMap.groups)) {
    const parts = parseIdentity(identity);
    if (parts) get(parts[0]).add(key);
  }
  return used;
}

function allocateKey(identity: string, appId: string, keyMap: KeyMap, used: Map<string, Set<number>>, updateKeyMap: boolean): number {
  const existing = keyMap.groups[identity];
  const reserved = used.get(appId) ?? new Set<number>();
  if (existing !== undefined) {
    const duplicateForDifferentIdentity = [...Object.entries(keyMap.groups)].some(([other, value]) => other !== identity && value === existing && parseIdentity(other)?.[0] === appId);
    if (duplicateForDifferentIdentity) throw new Error('key-map 同一应用存在重复 key: ' + appId + '/' + existing);
    reserved.add(existing);
    used.set(appId, reserved);
    return existing;
  }
  if (!updateKeyMap) throw new Error('缺少稳定规则组 key 映射，请运行 npm run sync:upstreams: ' + identity);
  const hash = createHash('sha256').update(identity).digest().readUInt32BE(0);
  const minimum = 1000000000;
  const width = 900000000;
  let key = minimum + (hash % width);
  while (reserved.has(key)) key = minimum + ((key - minimum + 1) % width);
  reserved.add(key);
  used.set(appId, reserved);
  keyMap.groups[identity] = key;
  return key;
}

function allocateCategoryKey(name: string, keyMap: KeyMap, used: Set<number>, updateKeyMap: boolean): number {
  const existing = keyMap.categories[name];
  if (existing !== undefined) return existing;
  if (!updateKeyMap) throw new Error('缺少稳定分类 key 映射，请运行 npm run sync:upstreams: ' + name);
  let key = 2000000000;
  while (used.has(key)) key++;
  if (key > 2147483647) throw new Error('分类 key 空间耗尽');
  used.add(key);
  keyMap.categories[name] = key;
  return key;
}

function loadCachedSources(root: string): Array<{ source: Source; feed: Obj; categories: Obj[] }> {
  const loaded: Array<{ source: Source; feed: Obj; categories: Obj[] }> = [];
  if (!existsSync(sourcesFile(root))) return loaded;
  for (const source of readSources(root)) {
    const path = join(cacheDir(root), source.key + '.json5');
    if (!existsSync(path)) continue;
    const feed = readJson5(path);
    if (!Array.isArray(feed.apps)) throw new Error(source.key + ' feed.apps 必须是数组');
    if (!Array.isArray(feed.categories ?? [])) throw new Error(source.key + ' feed.categories 必须是数组');
    loaded.push({ source, feed, categories: (feed.categories ?? []) as Obj[] });
  }
  return loaded;
}

export function mergeUpstreamApps(root: string, personalApps: RawApp[], updateKeyMap: boolean): MergeResult {
  const keyMap = readKeyMap(root);
  const loaded = loadCachedSources(root);
  const groupsByIdentity = new Map<string, { group: Group; source: string; candidate?: Candidate; personal: boolean }>();
  const personalById = new Map<string, InputApp>();
  for (const value of personalApps) {
    const app = value as InputApp;
    const appId = String(app.id);
    personalById.set(appId, app);
    for (const valueGroup of asArray(app.groups, appId + ' groups')) {
      const group = asObject(valueGroup, appId + ' group') as Group;
      groupsByIdentity.set(identityKey(appId, group.name), { group: clone(group), source: '个人规则', personal: true });
    }
  }

  const candidates: Candidate[] = [];
  const conflicts: Conflict[] = [];
  const sourceStats: MergeResult['sourceStats'] = [];
  let globalGroupsSkipped = 0;
  let emptyGroupsSkipped = 0;
  const allCategoryNames = new Set<string>();

  for (const loadedSource of loaded) {
    const { source, feed, categories } = loadedSource;
    const feedApps = asArray(feed.apps, source.key + ' apps');
    const seenApps = new Set<string>();
    let feedGroupCount = 0;
    for (const valueApp of feedApps) {
      const app = asObject(valueApp, source.key + ' app');
      if (typeof app.id !== 'string' || !app.id) throw new Error(source.key + ' 应用 id 无效');
      if (seenApps.has(app.id)) throw new Error(source.key + ' feed 重复应用: ' + app.id);
      seenApps.add(app.id);
      const groups = asArray(app.groups, source.key + '/' + app.id + ' groups');
      const sourceGroupKeys = new Set<number>();
      for (let index = 0; index < groups.length; index++) {
        const rawGroup = asObject(groups[index], source.key + '/' + app.id + ' group');
        if (Array.isArray(rawGroup.rules) && rawGroup.rules.length === 0) {
          emptyGroupsSkipped++;
          continue;
        }
        const group = normalizeGroup(rawGroup, categories, app.id, index);
        if (sourceGroupKeys.has(group.key)) throw new Error(source.key + '/' + app.id + ' 重复 group key: ' + group.key);
        sourceGroupKeys.add(group.key);
        feedGroupCount++;
        const identity = identityKey(app.id, group.name);
        const candidate: Candidate = { source: source.key, appId: app.id, appName: typeof app.name === 'string' ? app.name : undefined, group, sourceKey: group.key, identity };
        candidates.push(candidate);
        const previous = groupsByIdentity.get(identity);
        if (!previous) {
          groupsByIdentity.set(identity, { group: clone(group), source: source.key, candidate, personal: false });
          continue;
        }
        if (behaviorSignature(previous.group) === behaviorSignature(group)) {
          if (!previous.personal) mergeMetadata(previous.group, group);
          continue;
        }
        conflicts.push({
          appId: app.id,
          groupName: group.name,
          winner: previous.source,
          candidate: source.key,
          winnerHash: digest(behaviorShape(previous.group)),
          candidateHash: digest(behaviorShape(group)),
        });
      }
    }
    const globals = Array.isArray(feed.globalGroups) ? feed.globalGroups : [];
    globalGroupsSkipped += globals.length;
    sourceStats.push({
      source: source.key,
      version: typeof feed.version === 'number' ? feed.version : 0,
      apps: feedApps.length,
      groups: feedGroupCount,
      globalGroups: globals.length,
    });
    for (const category of categories) {
      if (typeof category.name === 'string' && category.name.trim()) allCategoryNames.add(category.name);
    }
  }

  const used = reserveExistingKeys(keyMap, personalApps);
  const identities = [...groupsByIdentity.keys()].sort((a, b) => a.localeCompare(b));
  const outputKeys = new Map<string, number>();
  for (const identity of identities) {
    const winner = groupsByIdentity.get(identity)!;
    if (winner.personal) {
      outputKeys.set(identity, winner.group.key);
      continue;
    }
    const parts = parseIdentity(identity);
    if (!parts) throw new Error('无法解析规则组 identity: ' + identity);
    outputKeys.set(identity, allocateKey(identity, parts[0], keyMap, used, updateKeyMap));
  }

  const sourceKeyMaps = new Map<string, Map<string, Map<number, number>>>();
  for (const candidate of candidates) {
    let apps = sourceKeyMaps.get(candidate.source);
    if (!apps) {
      apps = new Map();
      sourceKeyMaps.set(candidate.source, apps);
    }
    let keys = apps.get(candidate.appId);
    if (!keys) {
      keys = new Map();
      apps.set(candidate.appId, keys);
    }
    const outputKey = outputKeys.get(candidate.identity);
    if (outputKey === undefined) throw new Error('无法为规则组分配输出 key: ' + candidate.identity);
    if (keys.has(candidate.sourceKey)) throw new Error(candidate.source + '/' + candidate.appId + ' group key 重复: ' + candidate.sourceKey);
    keys.set(candidate.sourceKey, outputKey);
  }

  const outputApps = new Map<string, { id: string; name?: string; groups: Group[] }>();
  for (const app of personalApps as InputApp[]) {
    outputApps.set(String(app.id), { id: String(app.id), name: typeof app.name === 'string' ? app.name : undefined, groups: clone(asArray(app.groups, String(app.id) + ' groups')) as Group[] });
  }
  for (const identity of identities) {
    const winner = groupsByIdentity.get(identity)!;
    const parts = parseIdentity(identity)!;
    const appId = parts[0];
    let outApp = outputApps.get(appId);
    if (!outApp) {
      const candidate = winner.candidate;
      outApp = { id: appId, name: candidate?.appName, groups: [] };
      outputApps.set(appId, outApp);
    }
    if (winner.personal) continue;
    const group = clone(winner.group);
    group.key = outputKeys.get(identity)!;
    if (group.scopeKeys !== undefined) {
      const candidate = winner.candidate;
      if (!candidate) throw new Error('规则组缺少来源信息: ' + identity);
      const map = sourceKeyMaps.get(candidate.source)?.get(appId);
      const scopes = Array.isArray(group.scopeKeys) ? group.scopeKeys : [group.scopeKeys];
      group.scopeKeys = scopes.map((scopeKey) => {
        if (typeof scopeKey !== 'number' || map?.get(scopeKey) === undefined) {
          throw new Error(candidate.source + '/' + appId + '/' + group.name + ' scopeKeys 无法映射: ' + String(scopeKey));
        }
        return map.get(scopeKey);
      });
    }
    outApp.groups.push(group);
  }

  const apps = [...outputApps.values()]
    .map((app) => ({ ...app, groups: app.groups.sort((a, b) => a.key - b.key) }))
    .sort((a, b) => a.id.localeCompare(b.id)) as RawApp[];
  if (loaded.length > 0) {
    for (const app of apps as InputApp[]) {
      for (const group of app.groups as Group[]) {
        if ([...allCategoryNames].some((name) => group.name.startsWith(name))) continue;
        allCategoryNames.add(group.name);
      }
    }
  }
  const categoryKeysUsed = new Set<number>(Object.values(keyMap.categories));
  const categoriesOutput = [...allCategoryNames].sort((a, b) => a.localeCompare(b)).map((name) => ({
    key: allocateCategoryKey(name, keyMap, categoryKeysUsed, updateKeyMap),
    name,
  }));
  if (updateKeyMap) writeKeyMap(root, keyMap);

  return {
    apps,
    categories: categoriesOutput as NonNullable<RawSubscription['categories']>,
    conflicts,
    globalGroupsSkipped,
    emptyGroupsSkipped,
    sourceStats,
  };
}

export function conflictReport(result: MergeResult): string {
  const lines = [
    '# 上游同步报告',
    '',
    '## 当前来源',
    '',
    '| 来源 | feed 版本 | 应用 | 规则组 | 全局组 |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...result.sourceStats.map((item) => '| ' + item.source + ' | ' + item.version + ' | ' + item.apps + ' | ' + item.groups + ' | ' + item.globalGroups + ' |'),
    '',
    '## 合并结果',
    '',
    '- 同名但行为不同的规则组：' + result.conflicts.length,
    '- 空规则占位组：' + result.emptyGroupsSkipped,
    '- 暂不输出的上游全局组：' + result.globalGroupsSkipped,
    '- 冲突策略：按 sources.json5 顺序保留先出现的规则组；个人规则优先。',
    '- 上游分类默认状态已写入规则组 enable，输出分类不覆盖规则组状态。',
    '',
    '## 同名行为冲突',
    '',
  ];
  if (!result.conflicts.length) lines.push('无冲突。');
  else {
    lines.push('| 应用包名 | 规则组 | 保留来源 | 待审来源 | 保留摘要 | 候选摘要 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const item of result.conflicts) {
      lines.push('| ' + item.appId + ' | ' + item.groupName.replaceAll('|', '\\|') + ' | ' + item.winner + ' | ' + item.candidate + ' | ' + item.winnerHash + ' | ' + item.candidateHash + ' |');
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function readPersonalApps(root: string): RawApp[] {
  const dir = join(root, 'rules/apps');
  return readdirSync(dir).filter((file) => file.endsWith('.json5')).sort().map((file) => {
    const value = JSON5.parse(readFileSync(join(dir, file), 'utf8')) as Obj;
    if (value.id + '.json5' !== file) throw new Error('文件名必须与应用包名一致: ' + file);
    return value as unknown as RawApp;
  });
}

