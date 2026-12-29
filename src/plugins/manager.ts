import { consoleLog, type Log } from '../log';
import type { ToolRegistry } from '../tools/registry';
import type { PluginApi, PluginConfig, PluginDefinition } from './types';

interface LoadedPlugin {
  definition: PluginDefinition;
  log: PluginApi['log'];
  // 保存注册后的完整工具名。卸载时只移除这个插件提供的工具。
  tools: string[];
}

export class PluginManager {
  private plugins = new Map<string, LoadedPlugin>();

  constructor(
    private readonly registry: ToolRegistry,
    private readonly log: Log = consoleLog,
  ) {}

  async load(definition: PluginDefinition, config?: PluginConfig): Promise<string[]> {
    const { name } = definition;
    if (this.plugins.has(name)) throw new Error(`插件 ${name} 已加载`);

    // 调用方可以覆盖插件的默认配置。合并后再把 ${SUPABASE_URL} 换成实际值。
    const resolvedConfig = this.resolveEnvVars({ ...definition.config, ...config });
    const plugin: LoadedPlugin = {
      definition,
      tools: [],
      log: (message) => this.log(`[plugin:${name}] ${message}`, undefined, 'plugin'),
    };

    // 每次加载都创建一份 API。这里的函数记住了本次加载的插件名、配置和工具清单。
    const api: PluginApi = {
      registerTools: (tools) => {
        for (const tool of tools) {
          // 两个插件都可以提供 query，注册后分别叫 supabase__query、docs__query。
          const fullName = `${name}__${tool.name}`;
          if (this.registry.get(fullName)) throw new Error(`工具 ${fullName} 已存在`);
          this.registry.register({
            ...tool,
            name: fullName,
            description: `[Plugin:${name}] ${tool.description}`,
          });
          plugin.tools.push(fullName);
        }
      },
      getConfig: () => resolvedConfig,
      log: plugin.log,
    };

    try {
      await definition.activate(api);
    } catch (error) {
      // 可能已经注册了部分工具。激活失败时也要收回它们，才能再次加载。
      await this.cleanup(plugin);
      throw error;
    }
    this.plugins.set(name, plugin);
    return plugin.tools;
  }

  async unload(name: string): Promise<boolean> {
    const plugin = this.plugins.get(name);
    if (!plugin) return false;
    await this.cleanup(plugin);
    this.plugins.delete(name);
    return true;
  }

  private async cleanup(plugin: LoadedPlugin) {
    try {
      await plugin.definition.destroy?.(plugin.log);
    } catch (error) {
      // 即使插件释放资源时出错，也要移除它的工具，并继续卸载其他插件。
      this.log(`[plugin:${plugin.definition.name}] 清理失败`, error);
    }
    for (const name of plugin.tools) this.registry.unregister(name);
  }

  async unloadAll() {
    for (const name of this.plugins.keys()) await this.unload(name);
  }

  get(name: string) {
    return this.plugins.get(name);
  }

  list() {
    return Array.from(this.plugins.values(), ({ definition, tools }) => ({
      name: definition.name,
      version: definition.version,
      description: definition.description,
      tools,
    }));
  }

  private resolveEnvVars(config: PluginConfig): PluginConfig {
    const resolved: PluginConfig = {};
    for (const [key, value] of Object.entries(config)) {
      if (typeof value === 'string' && value.startsWith('${') && value.endsWith('}')) {
        const envKey = value.slice(2, -1);
        resolved[key] = process.env[envKey] ?? '';
      } else {
        resolved[key] = value;
      }
    }
    return resolved;
  }
}
