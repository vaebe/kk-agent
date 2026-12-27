import { normalizeUsage, readCacheHit, type UsageTracker } from '../usage/tracker';
import { generateText, type LanguageModel, type ModelMessage } from 'ai';
import { estimateMessageTokens } from './defense';
import { isFailure, textToolResultOutput, toolResultOutputToText } from './tool-result-output';

/**
 * 将整条消息转成压缩器用于估算 token 和生成摘要的文本。
 * 同一个工具可能连续调用多次，保留 toolCallId 才能把每次调用和结果配对。
 */
function messageToText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;

  return message.content
    .map((part) => {
      switch (part.type) {
        case 'text':
        case 'reasoning':
          return part.text;
        case 'tool-call':
          return `[调用 ${part.toolName} #${part.toolCallId}] ${JSON.stringify(part.input)}`;
        case 'tool-result':
          // 成功和失败可能返回相同的文字，额外保留 output.type 供摘要模型区分。
          return `[结果 ${part.toolName} #${part.toolCallId} ${part.output.type}] ${toolResultOutputToText(part.output)}`;
        case 'tool-approval-request':
          return `[请求审批 ${part.approvalId} #${part.toolCallId}] ${part.reason ?? ''}`;
        case 'tool-approval-response':
          return `[审批${part.approved ? '通过' : '拒绝'} ${part.approvalId}] ${part.reason ?? ''}`;
        default:
          return `[${part.type}]`;
      }
    })
    .join('\n');
}

// 第一层：本地清理旧工具结果，无需调用模型。

const CLEARABLE_TOOLS = new Set([
  'read_file',
  'bash',
  'grep',
  'glob',
  'list_directory',
  'edit_file',
  'write_file',
]);
const KEEP_RECENT_TOOL_RESULTS = 3;
const CLEARED_TEXT = '[tool result cleared]';

/**
 * 只替换旧结果的输出，保留调用 ID 和消息顺序。
 * cleared 统计本次新清理的结果数，一条消息可以贡献多个结果。
 */
export function microcompact(messages: ModelMessage[]): {
  messages: ModelMessage[];
  cleared: number;
} {
  const result = messages.slice();
  let seen = 0;
  let cleared = 0;

  // 一条消息可能包含多个结果。倒序逐项计数，审批等其他内容不占保留名额。
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'tool' && msg.role !== 'assistant') continue;
    const copy = { ...msg };
    if (typeof copy.content === 'string') continue;

    for (let j = copy.content.length - 1; j >= 0; j--) {
      const part = copy.content[j];
      if (part.type !== 'tool-result') continue;
      // 最近 3 个名额按所有工具结果计算，包括失败和不允许清理的结果。
      seen++;
      if (seen <= KEEP_RECENT_TOOL_RESULTS || !CLEARABLE_TOOLS.has(part.toolName)) continue;

      // 保留失败和拒绝信息，避免把它们改写成普通的成功结果。
      const { output } = part;
      if (isFailure(output) || toolResultOutputToText(output).length <= CLEARED_TEXT.length)
        continue;
      if (output.type === 'text' && output.value === CLEARED_TEXT) continue;

      // 仅在首次清理时复制内容数组，避免改动原始历史。
      if (copy.content === msg.content) copy.content = copy.content.slice();
      copy.content[j] = { ...part, output: textToolResultOutput(CLEARED_TEXT) };
      result[i] = copy;
      cleared++;
    }
  }

  return { messages: result, cleared };
}

// 第二层：调用模型，将较早的对话合并成摘要。

const COMPRESS_PROMPT = `你是一个对话压缩系统。你的任务是把 Agent 和用户之间的对话历史压缩成一份结构化摘要，确保后续对话能够无缝继续。

请严格按照以下模板输出，每个字段都要填写。如果某个字段没有相关内容，写"无"：

## 用户意图
（用户在这次对话中想要完成什么）

## 已完成的操作
（Agent 执行了哪些工具调用、产生了什么结果）

## 关键发现
（读取的文件内容要点、搜索结果、命令输出中的关键信息）

## 当前状态
（对话进行到哪一步了、还有什么没做完）

## 需要保留的细节
（文件路径、变量名、配置值、错误信息等不能丢失的具体内容）

注意事项：
- 用对话中使用的语言（中文或英文）输出
- 文件路径、UUID、版本号等标识符必须原样保留，不要翻译或改写
- 不要写笼统的概述，只保留具体的、可操作的信息
- 总长度控制在 800 字以内`;

const KEEP_RECENT_MESSAGES = 6;

export interface CompactionResult {
  messages: ModelMessage[];
  summary: string;
  /** 本轮被摘要替换的原始消息数，不含已识别的上轮摘要。 */
  compressedCount: number;
  usedTokens: number;
}

function formatSummary(summary: string): string {
  return `[以下是之前对话的压缩摘要]\n\n${summary}\n\n[摘要结束，以下是最近的对话]`;
}

/**
 * 用新摘要替换较早的对话。模型调用失败或摘要为空时保留原历史。
 * 连续压缩时，将上轮返回的 summary 作为 existingSummary 传入。
 */
export async function summarize(
  model: LanguageModel,
  messages: ModelMessage[],
  existingSummary?: string,
  windowSize = Infinity,
  tracker?: UsageTracker,
  log: (text: string) => void = () => {},
  signal?: AbortSignal,
): Promise<CompactionResult> {
  const unchanged = { messages, summary: existingSummary ?? '', compressedCount: 0, usedTokens: 0 };

  // 至少保留最近 6 条消息，再向前找到用户发言，避免拆开工具调用和结果。
  let alignedIdx = messages.length - KEEP_RECENT_MESSAGES;
  while (alignedIdx > 0 && messages[alignedIdx].role !== 'user') {
    alignedIdx--;
  }
  if (alignedIdx <= 0) return unchanged;

  // 上轮返回的消息可能已经包含同一份摘要，只向模型传一次。
  const first = messages[0];
  const hasSummary =
    existingSummary && first.role === 'user' && first.content === formatSummary(existingSummary);
  const start = hasSummary ? 1 : 0;
  if (alignedIdx <= start) return unchanged;

  const conversationText = messages
    .slice(start, alignedIdx)
    .map((msg) => {
      const content = messageToText(msg);
      return content.trim() ? `**${msg.role}**: ${content}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

  if (!conversationText) return unchanged;

  const userPrompt = existingSummary
    ? `## 已有摘要（上一次压缩的结果）\n\n${existingSummary}\n\n## 需要压缩的新对话\n\n${conversationText}`
    : conversationText;

  // 恢复的历史可能连摘要请求也装不下，避免直接发送已知超限的请求。
  const promptTokens = estimateMessageTokens([
    { role: 'system', content: COMPRESS_PROMPT },
    { role: 'user', content: userPrompt },
  ]);
  if (promptTokens >= windowSize) return unchanged;

  try {
    const {
      text: summary,
      usage,
      response,
    } = await generateText({
      model,
      abortSignal: signal,
      include: { responseBody: true },
      system: COMPRESS_PROMPT,
      prompt: userPrompt,
    });

    // 即使摘要为空，模型也已经产生了用量。
    tracker?.record(
      typeof model === 'string' ? model : model.modelId,
      normalizeUsage(usage, readCacheHit(response.body)),
    );
    const usedTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    if (!summary.trim()) return { ...unchanged, usedTokens };

    const summaryMessage: ModelMessage = {
      role: 'user',
      content: formatSummary(summary),
    };

    return {
      messages: [summaryMessage, ...messages.slice(alignedIdx)],
      summary,
      compressedCount: alignedIdx - start,
      usedTokens,
    };
  } catch (err) {
    signal?.throwIfAborted();
    log('[上下文] 摘要失败：' + String(err));
    return unchanged;
  }
}
