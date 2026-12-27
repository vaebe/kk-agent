import {
  CombinedAutocompleteProvider,
  fuzzyFilter,
  type AutocompleteProvider,
} from '@earendil-works/pi-tui';
import { globby } from 'globby';
import type { Application } from '../application';
import { clean } from './theme';

function inCommandArguments(text: string) {
  return /^\s*\/[^/\s]+ /.test(text);
}

export function completions(commands: Application['commands']): AutocompleteProvider {
  const provider = new CombinedAutocompleteProvider(
    commands.list().map((c) => ({
      name: clean(c.name),
      description: clean(c.description),
      async getArgumentCompletions(prefix: string) {
        const items = await commands.complete(c.name, prefix);
        // 参数已完整时让 Enter 直接提交，避免确认一次完全相同的补全。
        if (items.length === 1 && items[0].value === prefix) return null;
        return items
          .filter((item) => clean(item.value) === item.value && !/[\r\n\t]/.test(item.value))
          .slice(0, 30);
      },
    })),
    process.cwd(),
  );

  // 连续输入 @src/... 时复用同一次扫描，下次打开菜单再读取文件变化。
  let files: Promise<string[]> | undefined;
  return {
    applyCompletion: provider.applyCompletion.bind(provider),
    shouldTriggerFileCompletion(lines, row, col) {
      return (
        inCommandArguments(lines[row].slice(0, col)) ||
        provider.shouldTriggerFileCompletion(lines, row, col)
      );
    },
    async getSuggestions(lines, row, col, options) {
      const prefix = lines[row].slice(0, col).match(/(?:^|\s)(@[^\s]*)$/)?.[1];
      if (!prefix) {
        // 空格后按 Tab 时 Pi 默认强制补全文件。命令参数仍按自己的候选补全。
        const slash = inCommandArguments(lines[row].slice(0, col));
        return provider.getSuggestions(
          lines,
          row,
          col,
          slash ? { ...options, force: false } : options,
        );
      }

      // 沿用项目的 globby，不要求用户安装 fd。只插入路径，不读取文件内容。
      if (!files || prefix === '@') {
        files = globby('**/*', {
          gitignore: true,
          followSymbolicLinks: false,
          ignore: ['**/node_modules/**'],
        }).catch(() => []);
      }
      const paths = await files;
      if (options.signal.aborted) return null;
      const matches = fuzzyFilter(paths, prefix.slice(1), (path) => path).slice(0, 30);
      const items = matches
        .filter((path) => clean(path) === path && !/[\r\n\t]/.test(path))
        .map((path) => ({ label: path, value: /\s/.test(path) ? JSON.stringify(path) : path }));
      return items.length ? { prefix, items } : null;
    },
  };
}
