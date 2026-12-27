import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { MemoryEntry } from './store';

export interface ValidationIssue {
  kind: 'stale_path' | 'never_used' | 'duplicate_name';
  message: string;
}

export interface ValidationReport {
  entry: MemoryEntry;
  issues: ValidationIssue[];
}

// 项目决策通常比用户偏好变得快。超过天数只提醒复核，体检本身不会改动记忆。
const TTL_DAYS: Record<MemoryEntry['type'], number> = {
  user: 365,
  feedback: 90,
  project: 30,
  reference: 14,
};

// 从正文里找出类似 src/legacy/auth.ts 和 scripts/deploy.sh 的路径。
const PATH_RE = /[\w./-]+\.(?:tsx?|jsx?|json|mdx?|sql|ya?ml|toml|env|sh|py)\b/g;

export function extractPaths(content: string): string[] {
  const paths = content.match(PATH_RE) ?? [];
  return [...new Set(paths)];
}

export function validateEntry(
  entry: MemoryEntry,
  baseDir = '.',
  now = Date.now(),
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const path of extractPaths(entry.content)) {
    // 相对路径从项目根目录算起，绝对路径保持原样。
    if (!existsSync(resolve(baseDir, path))) {
      issues.push({ kind: 'stale_path', message: `引用的路径不存在：${path}` });
    }
  }

  const days = (now - entry.lastReadAt) / (24 * 60 * 60 * 1000);
  const ttl = TTL_DAYS[entry.type];
  if (days > ttl) {
    issues.push({
      kind: 'never_used',
      message: `上次读取距今约 ${Math.floor(days)} 天，已超过 ${entry.type} 类型的 ${ttl} 天期限`,
    });
  }
  return issues;
}

export function lintAll(
  entries: MemoryEntry[],
  baseDir = '.',
  now = Date.now(),
): ValidationReport[] {
  // 先统计所有名字，这样同名的第一条也能收到提醒。
  const counts = new Map<string, number>();
  for (const { name } of entries) counts.set(name, (counts.get(name) ?? 0) + 1);

  const reports: ValidationReport[] = [];
  for (const entry of entries) {
    const issues = validateEntry(entry, baseDir, now);
    const count = counts.get(entry.name) ?? 0;
    if (count > 1) {
      issues.push({
        kind: 'duplicate_name',
        message: `有 ${count} 条同名记忆，请核对类型和内容后再判断是否合并`,
      });
    }
    if (issues.length) reports.push({ entry, issues });
  }
  return reports;
}
