import type { UsageTracker } from '../usage/tracker';
import type { LanguageModel, ModelMessage } from 'ai';
import type { SessionEntry, SessionStore } from '../session/store';
import { microcompact, summarize } from './compressor';
import { applyDefense, estimateMessageTokens, TokenTracker } from './defense';

// 会话文件只追加原消息。这里的工作副本可以随时缩短，不依赖数组长度推算哪些消息需要保存。
export class Conversation {
  private messages: ModelMessage[] = [];
  // key 是消息在 messages 里的下标，value 是记录这条消息时的时间戳（毫秒）。
  // 例如 messages[2] 是读文件的结果，ttlPrune 就用 timestamps.get(2) 查它是什么时候读的。
  private timestamps = new Map<number, number>();
  private summary = '';
  private overhead = '';

  constructor(
    private store: Pick<SessionStore, 'appendAll'>,
    private tracker: TokenTracker,
    entries: SessionEntry[] = [],
  ) {
    for (const entry of entries) {
      // 用存档里的原始时间。若改用 Date.now()，重启后所有旧结果都会从零开始计时。
      this.timestamps.set(this.messages.length, Date.parse(entry.timestamp));
      this.messages.push(entry.message);
    }
    tracker.addMessages(this.messages);
  }

  append(messages: ModelMessage[], inputTokens?: number) {
    if (inputTokens !== undefined) this.tracker.updateFromAPI(inputTokens);
    this.store.appendAll(messages);
    for (const message of messages) {
      // push 前的数组长度正好是新消息的下标。例如已有 2 条消息，新消息就会放在 messages[2]。
      this.timestamps.set(this.messages.length, Date.now());
      this.messages.push(message);
    }
    this.tracker.addMessages(messages);
  }

  private replace(messages: ModelMessage[]) {
    this.tracker.replaceMessages(this.messages, messages);
    this.messages = messages;
  }

  // 看板只读当前历史，不能因为查看用量就触发修剪或调用摘要模型。
  get history(): readonly ModelMessage[] {
    return this.messages;
  }

  async prepare(
    model: LanguageModel,
    system: string,
    tools: string,
    usageTracker?: UsageTracker,
    log: (text: string) => void = () => {},
    signal?: AbortSignal,
  ) {
    // 首次估算系统提示和工具定义。API 校准后只计工具列表变化的差额。
    const overhead = system + tools;
    if (overhead !== this.overhead) {
      this.tracker.replaceMessages(
        [{ role: 'system', content: this.overhead }],
        [{ role: 'system', content: overhead }],
      );
      this.overhead = overhead;
    }

    const window = this.tracker.windowSize;
    const config = this.tracker.truncationConfig(this.messages);
    const defense = applyDefense(this.messages, this.timestamps, config);
    this.replace(defense.messages);
    const { truncated, compacted, softPruned, hardPruned } = defense;
    if (truncated || compacted || softPruned || hardPruned) {
      log(
        `[上下文] 截断 ${truncated}，预算清理 ${compacted}，软修剪 ${softPruned}，过期 ${hardPruned}`,
      );
    }

    let usedTokens = 0;
    if (this.tracker.status.needsAction) {
      this.replace(microcompact(this.messages).messages);
    }
    if (this.tracker.status.needsAction) {
      const result = await summarize(
        model,
        this.messages,
        this.summary,
        window,
        usageTracker,
        log,
        signal,
      );
      usedTokens = result.usedTokens;
      if (
        result.compressedCount &&
        estimateMessageTokens(result.messages) < estimateMessageTokens(this.messages)
      ) {
        // 例如前 4 条消息合成 1 条摘要，数组就少了 3 条（shift = 3）。
        // 原来的 messages[4] 现在是 messages[1]，所以要把旧下标 4 的时间记到新下标 1。
        const shift = this.messages.length - result.messages.length;
        const times = new Map<number, number>();
        // 下标 0 是新摘要，TTL 只检查工具结果，所以从下标 1 开始复制时间戳。
        for (let i = 1; i < result.messages.length; i++) {
          const timestamp = this.timestamps.get(i + shift);
          if (timestamp !== undefined) times.set(i, timestamp);
        }
        this.timestamps = times;
        this.summary = result.summary;
        this.replace(result.messages);
        log(`[上下文] 已摘要 ${result.compressedCount} 条历史消息`);
      }
    }
    const { tokens } = this.tracker.status;
    return { messages: this.messages.slice(), usedTokens, full: tokens >= window };
  }
}
