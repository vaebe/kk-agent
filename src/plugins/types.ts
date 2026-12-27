import type { ToolDefinition } from '../tools/registry';

export interface PluginConfig {
  [key: string]: string | number | boolean;
}

// Agent 提供给插件的三个操作。插件只需交出工具，命名和卸载都由管理器负责。
export interface PluginApi {
  registerTools(tools: ToolDefinition[]): void;
  getConfig(): PluginConfig;
  log(message: string): void;
}

// 每个插件都按这个约定写。管理器在加载时调用 activate，卸载时调用 destroy。
export interface PluginDefinition {
  name: string;
  version: string;
  description: string;
  config?: PluginConfig;
  activate(api: PluginApi): void | Promise<void>;
  destroy?(log: PluginApi['log']): void | Promise<void>;
}
