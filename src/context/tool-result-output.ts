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
        .map(part => {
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
