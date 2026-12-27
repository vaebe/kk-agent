import assert from 'node:assert/strict';
import test from 'node:test';
import { completions } from '../src/ui/completion';
import { createCommands } from '../src/commands';
import { createPluginCommand } from '../src/commands/plugin';
import { MemoryStore } from '../src/memory/store';
import { PluginManager } from '../src/plugins/manager';
import { supabasePlugin } from '../src/plugins/supabase-plugin';
import type { PluginDefinition } from '../src/plugins/types';
import { ToolRegistry } from '../src/tools/registry';
import { UsageTracker } from '../src/usage/tracker';

function queryPlugin(name: string, shouldDefer = false): PluginDefinition {
  return {
    name,
    version: '1.0.0',
    description: '测试查询',
    activate(api) {
      api.registerTools([
        {
          name: 'query',
          description: '查询',
          parameters: { type: 'object' },
          shouldDefer,
          execute: async () => name,
        },
      ]);
    },
  };
}

test('不同插件可以同时提供 query，重复加载和卸载不会影响其他插件', async () => {
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  assert.deepEqual(await manager.load(queryPlugin('db')), ['db__query']);
  await manager.load(queryPlugin('docs'));
  await assert.rejects(manager.load(queryPlugin('db')));
  assert.equal(await registry.get('db__query')?.execute({}), 'db');
  assert.ok(await manager.unload('db'));
  assert.equal(registry.get('db__query'), undefined);
  assert.equal(await registry.get('docs__query')?.execute({}), 'docs');
});

test('重新加载后，延迟工具需要重新搜索才能使用', async () => {
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  const plugin = queryPlugin('db', true);
  await manager.load(plugin);
  registry.searchTools('db__query');
  assert.equal(registry.getActiveTools().length, 1);
  await manager.unload('db');
  await manager.load(plugin);
  assert.equal(registry.getActiveTools().length, 0);
  assert.equal(registry.searchTools('db__query').length, 1);
});

test('激活时能读到环境变量，传入的配置可覆盖插件默认值', async (t) => {
  process.env.MINI_AGENT_PLUGIN_TEST_REGION = 'local';
  t.after(() => {
    delete process.env.MINI_AGENT_PLUGIN_TEST_REGION;
  });
  const manager = new PluginManager(new ToolRegistry());
  await manager.load(
    {
      ...queryPlugin('db'),
      config: { region: '${MINI_AGENT_PLUGIN_TEST_REGION}', limit: 10, debug: false },
      activate(api) {
        assert.deepEqual(api.getConfig(), { region: 'local', limit: 5, debug: false });
      },
    },
    { limit: 5 },
  );
});

test('插件注册工具后激活失败，不留下工具或已加载记录', async (t) => {
  t.mock.method(console, 'error', () => {});
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  const plugin = queryPlugin('db');
  await assert.rejects(
    manager.load({
      ...plugin,
      async activate(api) {
        await plugin.activate(api);
        throw new Error('初始化失败');
      },
    }),
  );
  assert.equal(manager.get('db'), undefined);
  assert.equal(registry.get('db__query'), undefined);
});

test('一个插件清理失败，仍然卸载所有插件并移除工具', async (t) => {
  t.mock.method(console, 'error', () => {});
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  await manager.load({
    ...queryPlugin('db'),
    destroy() {
      throw new Error('关闭失败');
    },
  });
  const destroy = t.mock.fn();
  await manager.load({ ...queryPlugin('docs'), destroy });
  await manager.unloadAll();
  assert.equal(destroy.mock.callCount(), 1);
  assert.deepEqual(manager.list(), []);
  assert.deepEqual(registry.getAll(), []);
});

test('/plugin 加载和卸载会改变模型可用的工具，示例查询支持筛选和限制条数', async (t) => {
  t.mock.method(console, 'log', () => {});
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  const demo = { ...supabasePlugin, config: { supabaseUrl: '', supabaseKey: '' } };
  const commands = createCommands({
    tracker: new UsageTracker(),
    memoryStore: new MemoryStore(),
    showContext() {},
    extra: [createPluginCommand(manager, new Map([[demo.name, demo]]))],
  });
  assert.equal(await commands.dispatch('/plugin'), 'handled');
  assert.equal(await commands.dispatch('/plugin load supabase'), 'handled');
  const tools = registry.toAISDKFormat();
  assert.deepEqual(Object.keys(tools).sort(), [
    'supabase__insert',
    'supabase__list_tables',
    'supabase__query',
  ]);
  const result = await tools.supabase__query.execute({
    table: 'users',
    where: 'role=user',
    select: 'name',
    limit: 1,
  });
  const { rows, total } = JSON.parse(result);
  assert.equal(total, 2);
  assert.deepEqual(rows, [{ name: '李四' }]);
  const provider = completions(commands);
  const line = '/plugin unload su';
  const suggest = (text: string) =>
    provider.getSuggestions([text], 0, text.length, {
      signal: new AbortController().signal,
      force: true,
    });
  const suggestions = await suggest(line);
  assert.ok(suggestions);
  assert.equal(suggestions.items[0].label, 'supabase');
  const completed = provider.applyCompletion(
    [line],
    0,
    line.length,
    suggestions.items[0],
    suggestions.prefix,
  );
  assert.deepEqual(completed.lines, ['/plugin unload supabase']);
  assert.equal(await suggest(completed.lines[0]), null);
  assert.equal(await suggest('/plugin load '), null);
  assert.equal(await commands.dispatch('/plugin unload supabase'), 'handled');
  assert.equal(await suggest(line), null);
  assert.equal((await suggest('/plugin load '))?.items[0].value, 'load supabase');
  assert.deepEqual(registry.toAISDKFormat(), {});
  assert.equal(await commands.dispatch('/plugin list'), 'handled');
  assert.equal(await commands.dispatch('/plugin load supabase'), 'handled');
  assert.ok(registry.get('supabase__query'));
});

test('Supabase 示例只模拟插入，配置齐全时只预览操作', async (t) => {
  t.mock.method(console, 'log', () => {});
  const registry = new ToolRegistry();
  const manager = new PluginManager(registry);
  await manager.load(supabasePlugin, { supabaseUrl: '', supabaseKey: '' });
  const tools = registry.toAISDKFormat();
  const { tables } = JSON.parse(await tools.supabase__list_tables.execute({}));
  assert.deepEqual(tables, ['users', 'posts', 'comments', 'sessions']);
  const input = { table: 'users', data: { name: '小明' } };
  const { inserted } = JSON.parse(await tools.supabase__insert.execute(input));
  assert.equal(inserted.name, '小明');
  const result = await tools.supabase__query.execute({ table: 'users', where: 'name=小明' });
  assert.equal(JSON.parse(result).total, 0);

  await manager.unload('supabase');
  await manager.load(supabasePlugin, {
    supabaseUrl: 'https://example.invalid',
    supabaseKey: 'test-key',
  });
  const preview = await registry.toAISDKFormat().supabase__query.execute({ table: 'users' });
  assert.match(preview, /未执行.*SELECT/);
  assert.doesNotMatch(preview, /test-key/);
});
