import type { PluginManager } from '../plugins/manager';
import type { PluginDefinition } from '../plugins/types';
import type { CommandHandler } from './index';

export function createPluginCommands(
  pluginManager: PluginManager,
  availablePlugins: Map<string, PluginDefinition>,
): CommandHandler[] {
  return [
    // 卸载只会改变 pluginManager 里的状态。保留插件定义，稍后才能再次加载。
    cmd => {
      if (cmd !== '/plugin' && cmd !== '/plugin list') return false;
      const loaded = pluginManager.list();
      const unloaded = Array.from(availablePlugins.values()).filter(p => !pluginManager.get(p.name));
      if (!loaded.length && !unloaded.length) console.log('[plugins] 没有可用的插件');
      for (const plugin of loaded) {
        console.log(`[已加载] ${plugin.name} v${plugin.version} — ${plugin.description}`);
        console.log('  工具：' + plugin.tools.join(', '));
      }
      for (const plugin of unloaded) {
        console.log(`[可加载] ${plugin.name} v${plugin.version} — ${plugin.description}`);
      }
      return true;
    },

    // 等 activate 完成再接受下一次输入，确保下一轮对话已经能使用新工具。
    async cmd => {
      const match = cmd.match(/^\/plugin\s+load\s+(\S+)$/);
      if (!match) return false;
      const name = match[1];
      const plugin = availablePlugins.get(name);
      if (!plugin) {
        console.log('[plugins] 找不到插件 ' + name);
        return true;
      }
      if (pluginManager.get(name)) {
        console.log(`[plugins] ${name} 已加载`);
        return true;
      }
      try {
        const tools = await pluginManager.load(plugin);
        console.log(`[plugins] 已加载 ${name}，注册了 ${tools.length} 个工具：${tools.join(', ')}`);
      } catch (error) {
        console.error(`[plugins] 加载 ${name} 失败`, error instanceof Error ? error.message : error);
      }
      return true;
    },

    async cmd => {
      const match = cmd.match(/^\/plugin\s+unload\s+(\S+)$/);
      if (!match) return false;
      const name = match[1];
      const removed = await pluginManager.unload(name);
      console.log(removed ? `[plugins] 已卸载 ${name}，相关工具已移除` : `[plugins] ${name} 未加载`);
      return true;
    },

    // 漏写插件名时在终端显示用法，避免把管理命令发给模型。
    cmd => {
      if (!cmd.startsWith('/plugin ')) return false;
      console.log('用法 /plugin list、/plugin load <名称>、/plugin unload <名称>');
      return true;
    },
  ];
}
