import { consoleLog, type Log } from '../log';
import type { LanguageModel } from 'ai';
import { agentLoop, type BudgetState } from '../agent/loop';
import { Conversation } from '../context/conversation';
import { TokenTracker } from '../context/defense';
import type { ToolRegistry } from '../tools/registry';
import type { UsageTracker } from '../usage/tracker';
import type { ChannelDefinition, IncomingMessage } from './types';

interface GatewayOptions {
  log?: Log;
  model: LanguageModel;
  registry: ToolRegistry;
  buildSystem: (sessionId: string, messageCount: number) => string;
  budget: BudgetState;
  tracker?: UsageTracker;
  windowSize?: number;
}

export class ChannelGateway {
  private channels = new Map<string, ChannelDefinition>();
  private sessions = new Map<string, Conversation>();

  private readonly log: Log;

  constructor(private readonly options: GatewayOptions) {
    this.log = options.log ?? consoleLog;
  }

  register(channel: ChannelDefinition) {
    this.channels.set(channel.name, channel);
    channel.onMessage?.((msg) => this.runInOrder(() => this.handleIncoming(channel, msg)));
  }

  // 终端和飞书共用一个 Agent。上一轮还没结束就开始下一轮，会重置循环检测的记录。
  private pending = Promise.resolve();

  runInOrder(turn: () => Promise<void>): Promise<void> {
    const current = this.pending.then(turn);
    // 让调用方处理本轮错误，下一条消息仍能继续。
    this.pending = current.catch(() => {});
    return current;
  }

  private async handleIncoming(channel: ChannelDefinition, msg: IncomingMessage) {
    this.log(`\n[${channel.name}] ${msg.senderName}: ${msg.text}`);

    // 同一个通道里，每位发送者都有自己的对话。
    const sessionKey = `${channel.name}:${msg.senderId}`;
    let conversation = this.sessions.get(sessionKey);
    if (!conversation) {
      // 本课的通道历史只留在内存里，不写入终端的 .sessions/default.jsonl。
      conversation = new Conversation(
        { appendAll() {} },
        new TokenTracker(this.options.windowSize),
      );
      this.sessions.set(sessionKey, conversation);
    }

    conversation.append([{ role: 'user', content: msg.text }]);
    const { model, registry, buildSystem, budget, tracker } = this.options;
    const system = buildSystem(sessionKey, conversation.history.length);
    await agentLoop(model, registry, conversation, system, budget, tracker);

    // 模型的最后一条回复可能是字符串，也可能包含推理、工具调用和正文。只回传正文。
    const last = conversation.history.at(-1);
    if (last?.role !== 'assistant') return;
    const text =
      typeof last.content === 'string'
        ? last.content
        : last.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('');
    if (!text.trim()) return;

    await channel.send({
      channelId: msg.channelId,
      recipientId: msg.senderId,
      text,
    });
    this.log(`[${channel.name}] → ${text.slice(0, 80)}${text.length > 80 ? '…' : ''}`);
  }

  list() {
    return Array.from(this.channels.values(), ({ name, description }) => ({ name, description }));
  }

  getStatus(name: string) {
    return this.channels.get(name)?.getStatus?.() ?? '不支持查询';
  }

  async startAll() {
    for (const channel of this.channels.values()) {
      try {
        await channel.start();
      } catch (error) {
        // 一个通道启动失败，仍可继续使用终端。
        this.log(
          `[gateway] ${channel.name} 启动失败`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  async stopAll() {
    for (const channel of this.channels.values()) {
      try {
        await channel.stop();
      } catch (error) {
        this.log(`[gateway] ${channel.name} 停止失败`, error);
      }
    }
    await this.pending;
  }
}
