import type { PluginManager } from '../plugins/manager';
import type { PluginDefinition } from '../plugins/types';
import type { Command, CommandContext } from './types';

export function createPluginCommand(
  manager: PluginManager,
  available: Map<string, PluginDefinition>,
): Command {
  // 卸载只改变 manager 的状态，保留定义才能再次加载。
  const unloaded = () =>
    Array.from(available.values()).filter((plugin) => !manager.get(plugin.name));

  function list({ log }: CommandContext) {
    const loaded = manager.list();
    const remaining = unloaded();
    if (!loaded.length && !remaining.length) log('[plugins] 没有可用的插件');
    for (const plugin of loaded) {
      log(`[已加载] ${plugin.name} v${plugin.version} — ${plugin.description}`);
      log('  工具：' + plugin.tools.join(', '));
    }
    for (const plugin of remaining)
      log(`[可加载] ${plugin.name} v${plugin.version} — ${plugin.description}`);
  }

  return {
    name: 'plugin',
    description: '查看和管理插件',
    execute: list,
    children: [
      { name: 'list', description: '列出插件', execute: list },
      {
        name: 'load',
        description: '加载插件',
        argument: { kind: 'word', label: '名称', suggest: () => unloaded().map((p) => p.name) },
        async execute({ log }, name) {
          const plugin = available.get(name);
          if (!plugin) return log('[plugins] 找不到插件 ' + name);
          if (manager.get(name)) return log(`[plugins] ${name} 已加载`);
          try {
            const tools = await manager.load(plugin);
            log(`[plugins] 已加载 ${name}，注册了 ${tools.length} 个工具：${tools.join(', ')}`);
          } catch (error) {
            log(`[plugins] 加载 ${name} 失败`, error);
          }
        },
      },
      {
        name: 'unload',
        description: '卸载插件',
        argument: { kind: 'word', label: '名称', suggest: () => manager.list().map((p) => p.name) },
        async execute({ log }, name) {
          const removed = await manager.unload(name);
          log(removed ? `[plugins] 已卸载 ${name}，相关工具已移除` : `[plugins] ${name} 未加载`);
        },
      },
    ],
  };
}
