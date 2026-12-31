import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import JSON5 from 'json5';
import { build } from './build.ts';
import { conflictReport, mergeUpstreamApps, readPersonalApps } from './upstreams.ts';

type Source = { key: string; repo: string; ref: string; path: string; url: string };
type SourceState = { commit: string | null; sha256: string; version: number };
type State = { schemaVersion: number; generatedAt?: string; sources: Record<string, SourceState> };

function getSources(root: string): Source[] {
  const parsed = JSON5.parse(readFileSync(join(root, 'upstreams/sources.json5'), 'utf8')) as { sources?: unknown };
  if (!Array.isArray(parsed.sources)) throw new Error('upstreams/sources.json5 缺少 sources 数组');
  return parsed.sources as Source[];
}

async function latestCommit(source: Source): Promise<string | null> {
  const apiUrl = 'https://api.github.com/repos/' + source.repo + '/commits?path=' + encodeURIComponent(source.path) + '&per_page=1';
  try {
    const response = await fetch(apiUrl, { headers: { accept: 'application/vnd.github+json' } });
    if (!response.ok) return null;
    const items = await response.json() as Array<{ sha?: string }>;
    return items[0]?.sha ?? null;
  } catch {
    return null;
  }
}

export async function syncUpstreams(root: string): Promise<void> {
  const cacheDir = join(root, 'upstreams/cache');
  mkdirSync(cacheDir, { recursive: true });
  const statePath = join(root, 'upstreams/state.json');
  const oldState = existsSync(statePath)
    ? JSON.parse(readFileSync(statePath, 'utf8')) as State
    : { schemaVersion: 1, sources: {} };
  const nextSources: Record<string, SourceState> = {};

  for (const source of getSources(root)) {
    const commit = await latestCommit(source);
    const feedUrl = commit
      ? 'https://raw.githubusercontent.com/' + source.repo + '/' + commit + '/' + source.path
      : source.url;
    const response = await fetch(feedUrl, { headers: { accept: 'application/json,text/plain,*/*' } });
    if (!response.ok) throw new Error(source.key + ' feed 请求失败: HTTP ' + response.status);
    const raw = await response.text();
    const parsed = JSON5.parse(raw) as { version?: unknown; apps?: unknown };
    if (!Array.isArray(parsed.apps) || !Number.isSafeInteger(parsed.version)) {
      throw new Error(source.key + ' feed 缺少有效 apps 或 version');
    }
    const digest = createHash('sha256').update(raw).digest('hex');
    nextSources[source.key] = {
      commit,
      sha256: digest,
      version: parsed.version as number,
    };
    writeFileSync(join(cacheDir, source.key + '.json5'), raw.endsWith('\n') ? raw : raw + '\n');
  }

  const state: State = {
    schemaVersion: 1,
    sources: nextSources,
  };
  const oldWithoutDate = JSON.stringify({ schemaVersion: oldState.schemaVersion, sources: oldState.sources });
  const nextWithoutDate = JSON.stringify(state);
  if (oldWithoutDate !== nextWithoutDate) state.generatedAt = new Date().toISOString();
  else if (oldState.generatedAt) state.generatedAt = oldState.generatedAt;
  writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');

  const merged = mergeUpstreamApps(root, readPersonalApps(root), true);
  writeFileSync(join(root, 'upstreams/conflicts.md'), conflictReport(merged));
  build(root, true);
  console.log('上游同步校验完成：应用 ' + merged.apps.length + '，规则组 ' +
    merged.apps.reduce((sum, app) => sum + (app.groups?.length ?? 0), 0) +
    '，同名行为冲突 ' + merged.conflicts.length + '，跳过空占位组 ' + merged.emptyGroupsSkipped +
    '，暂缓全局组 ' + merged.globalGroupsSkipped);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  syncUpstreams(process.cwd()).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
