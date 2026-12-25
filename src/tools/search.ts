import type { ToolDefinition } from './tool-registry.js';
import { Keenable } from "keenable";

const keenableAiclient = new Keenable({ apiKey: process.env.KEENABLE_AI });

export const webSearchTool: ToolDefinition = {
  name: 'web_search',
  description: '搜索互联网获取最新信息。返回相关网页的标题、链接和内容摘要',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
      max_results: { type: 'number', description: '返回结果数量，默认 5' },
    },
    required: ['query'],
  },
  isConcurrencySafe: true,
  isReadOnly: true,
  maxResultChars: 3000,
  execute: async ({ query, max_results = 5 }: { query: string; max_results?: number }) => {
    const results = await keenableAiclient.search(query, {
      maxResults: max_results,
      snippetMaxLength: 500,
    });
    console.log(results.toContext());

    return results.toContext() || '没有找到相关结果';
  },
};

export const fetchUrlTool: ToolDefinition = {
  name: 'fetch_url',
  description: '抓取指定 URL 的网页内容并转换为纯文本（自动剥离 HTML 标签）。让 Agent 阅读外部资料、文档、博客',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: '完整 URL，必须以 http:// 或 https:// 开头' },
    },
    required: ['url'],
    additionalProperties: false,
  },
  isConcurrencySafe: true,
  isReadOnly: true,
  maxResultChars: 1500,
  execute: async ({ url }: { url: string }) => {
    try {
      const response = await keenableAiclient.fetch([url]);
      const page = response.results[0];
      if (page.error) {
        return `请求失败：HTTP ${page.error.code},${page.error.message}`;
      }
      return `${page.title},${page.content},${page.author}` || '页面无文本内容';
    } catch (err: any) {
      return `抓取失败：${err.message}`;
    }
  },
};
