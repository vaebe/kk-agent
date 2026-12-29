import { createOpenAI } from '@ai-sdk/openai';
import { agentLoop } from './agent/loop';
import type { TurnOptions } from './agent/events';
import { ChannelGateway } from './channels/gateway';
import { FeishuChannel } from './channels/feishu';
import { createCommands } from './commands';
import { createChannelCommand } from './commands/channel';
import { createPluginCommand } from './commands/plugin';
import { Conversation } from './context/conversation';
import { TokenTracker } from './context/defense';
import {
  PromptBuilder,
  coreRules,
  toolGuide,
  deferredTools,
  sessionContext,
} from './context/prompt-builder';
import { ragContext } from './context/prompt-pipes';
import { buildContextSnapshot, renderContextView } from './context/view';
import type { Log } from './log';
import { MemoryStore } from './memory/store';
import { PluginManager } from './plugins/manager';
import { supabasePlugin } from './plugins/supabase-plugin';
import { embeddingConfig } from './rag/embedder';
import { createKnowledgeBase } from './rag/knowledge-base';
import { SessionStore } from './session/store';
import { SkillLoader } from './skills/loader';
import { createToolRegistry } from './tools';
import { startMcp } from './tools/mcp-client';
import { stopPreview } from './tools/utility-tools';
import { UsageTracker } from './usage/tracker';

// 终端和飞书共用工具、提示词和用量统计。每个发送者的对话仍由网关单独保存。
export function createApplication(resume: boolean, log: Log) {
  const env = process.env;
  if (!env.OPEN_AI_MODEL) throw new Error('OPEN_AI_MODEL 未配置！');
  const model = createOpenAI({ baseURL: env.OPEN_AI_BASE_URL, apiKey: env.OPEN_AI_API_KEY }).chat(
    env.OPEN_AI_MODEL,
  );
  const memoryStore = new MemoryStore();
  memoryStore.init();
  const skills = new SkillLoader();
  skills.load();
  const activeSkills = new Set<string>();

  const store = new SessionStore();
  const entries = resume ? store.loadEntries() : [];
  const tokens = new TokenTracker(
    env.CONTEXT_WINDOW === undefined ? undefined : Number(env.CONTEXT_WINDOW),
  );
  const conversation = new Conversation(store, tokens, entries);
  const tracker = new UsageTracker('.usage/today.jsonl', log);
  const budget = { used: 0, limit: 500000 };

  const kb = createKnowledgeBase('.', embeddingConfig(env));
  const registry = createToolRegistry(memoryStore, kb);
  const plugins = new PluginManager(registry, log);
  const available = new Map([[supabasePlugin.name, supabasePlugin]]);
  const builder = new PromptBuilder()
    .pipe('coreRules', coreRules())
    .pipe('toolGuide', toolGuide())
    .pipe('deferredTools', deferredTools())
    .pipe('memoryContext', (ctx) => ctx.memorySection ?? null)
    .pipe('ragContext', ragContext(kb))
    .pipe('skillContext', () => skills.buildPromptSection(activeSkills))
    .pipe('sessionContext', sessionContext());

  function promptContext(sessionId = 'default', sessionMessageCount = conversation.history.length) {
    return {
      sessionId,
      sessionMessageCount,
      toolCount: registry.getActiveTools().length,
      deferredToolSummary: registry.getDeferredToolSummary(),
      memorySection: memoryStore.buildPromptSection(),
    };
  }

  function snapshot() {
    const ctx = promptContext();
    return buildContextSnapshot({
      model: model.modelId,
      windowTokens: tokens.windowSize,
      system: builder.build(ctx),
      memory: ctx.memorySection,
      tools: registry.describeActiveTools(),
      messages: conversation.history,
    });
  }

  const gateway = new ChannelGateway({
    model,
    registry,
    budget,
    tracker,
    log,
    windowSize: tokens.windowSize,
    buildSystem: (id, count) => builder.build(promptContext(id, count)),
  });
  gateway.register(
    new FeishuChannel({
      appId: env.FEISHU_APP_ID || '',
      appSecret: env.FEISHU_APP_SECRET || '',
      log,
      onReady: () => log('[feishu] 长连接已建立', undefined, 'lifecycle'),
    }),
  );

  async function start() {
    await kb.syncDocs(log);
    for (const plugin of available.values()) {
      try {
        await plugins.load(plugin);
      } catch (error) {
        log(`[plugins] 加载 ${plugin.name} 失败`, error);
      }
    }
    await gateway.startAll();
  }

  const commands = createCommands({
    kb,
    tracker,
    memoryStore,
    log,
    skills: { loader: skills, active: activeSkills },
    extra: [createChannelCommand(gateway), createPluginCommand(plugins, available)],
    showContext: () => log(renderContextView(snapshot())),
    showDebug() {
      const count = registry.getActiveTools().length;
      const estimate = registry.countTokenEstimate();
      log(
        `活跃工具 ${count} (~${estimate.active} tokens) · 延迟工具 ${registry.getAll().length - count} (~${estimate.deferred} tokens)\n${builder.debug(promptContext())}`,
      );
    },
  });

  async function submit(input: string, options: TurnOptions) {
    // 普通输入、/dream 和技能共用此入口。取消只影响这次提交，不会中断飞书。
    const runTurn = (prompt: string) =>
      gateway.runInOrder(async () => {
        options.signal?.throwIfAborted();
        conversation.append([{ role: 'user', content: prompt }]);
        const system = builder.build(promptContext());
        await agentLoop(model, registry, conversation, system, budget, tracker, options);
      });
    const result = await commands.dispatch(input, runTurn);
    if (result === 'chat') await runTurn(input);
    return result;
  }

  const mcp = new AbortController();
  async function close() {
    mcp.abort();
    try {
      await gateway.stopAll();
      await plugins.unloadAll();
      await registry.closeAllMCP();
    } finally {
      stopPreview();
      kb.close();
    }
  }

  return {
    start,
    startMcp(progress: (completed: number, total: number) => void) {
      startMcp(registry, log, mcp.signal, progress);
    },
    submit,
    close,
    commands,
    history: entries.map((entry) => entry.message),
    status() {
      const { model, usedTokens, windowTokens } = snapshot();
      return {
        model,
        usedTokens,
        windowTokens,
        cost: tracker.totals().cost,
        tools: registry.getActiveTools().length,
        skills: skills.list().length,
        feishu: gateway.getStatus('feishu'),
      };
    },
  };
}

export type Application = ReturnType<typeof createApplication>;
