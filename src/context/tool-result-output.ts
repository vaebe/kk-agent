import type { ToolResultPart } from 'ai';

type ToolResultOutput = ToolResultPart['output'];

/** 将纯文本包装成 AI SDK 要求的工具结果格式。 */
export function textToolResultOutput(value: string): ToolResultOutput {
  return { type: 'text', value };
}

/** 提取文本供长度估算和压缩使用。非文本内容只保留占位符，无法从中还原原文件。 */
export function toolResultOutputToText(output: ToolResultOutput): string {
  switch (output.type) {
    case 'text':
    case 'error-text':
      return output.value;
    case 'json':
    case 'error-json':
      return JSON.stringify(output.value);
    case 'execution-denied':
      return output.reason ?? 'Tool execution denied';
    case 'content':
      return output.value
        .map((part) => {
          if (part.type === 'text') {
            return part.text;
          }

          // file-id 等引用没有 mediaType，file-url 也可能省略它。
          if ('mediaType' in part && part.mediaType) {
            return `[media: ${part.mediaType}]`;
          }

          return `[${part.type}]`;
        })
        .join('\n');
  }
}

/** 省略提示也占空间。上限很小时避免 slice(-0) 返回全文。 */
export function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 0) return '';
  const marker = limit >= 32 ? '\n… [已截断] …\n' : '…';
  const available = limit - marker.length;
  const head = Math.ceil(available * 0.6);
  const tail = available - head;
  return text.slice(0, head) + marker + text.slice(text.length - tail);
}

export function isFailure(output: ToolResultOutput): boolean {
  if (
    output.type === 'error-text' ||
    output.type === 'error-json' ||
    output.type === 'execution-denied'
  )
    return true;
  // 本地工具也会直接返回错误字符串，避免把源码里出现的 error 当成执行失败。
  return /^(?:命令执行失败|请求失败|抓取失败|错误[：:]|文件不存在|目录不存在|未找到匹配内容|找到 \d+ 处匹配|error\b|permission denied|timeout\b)/i.test(
    toolResultOutputToText(output).trimStart(),
  );
}
