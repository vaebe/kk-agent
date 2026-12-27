import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelMessage } from 'ai';

const SESSION_DIR = '.sessions';
const DEFAULT_SESSION = 'default';

export interface SessionEntry {
  type: 'message';
  timestamp: string;
  message: ModelMessage;
}

// 每个会话对应一个 JSONL 文件，每行一条消息，追加时无需重写历史记录。
export class SessionStore {
  private dir: string;
  private sessionId: string;

  constructor(sessionId: string = DEFAULT_SESSION) {
    this.sessionId = sessionId;
    this.dir = SESSION_DIR;
    if (!existsSync(this.dir)) {
      mkdirSync(this.dir, { recursive: true });
    }
  }

  private get filePath(): string {
    return join(this.dir, `${this.sessionId}.jsonl`);
  }

  append(message: ModelMessage): void {
    const entry: SessionEntry = {
      type: 'message',
      timestamp: new Date().toISOString(),
      message,
    };
    appendFileSync(this.filePath, JSON.stringify(entry) + '\n', 'utf-8');
  }

  appendAll(messages: ModelMessage[]): void {
    for (const msg of messages) {
      this.append(msg);
    }
  }

  load(): ModelMessage[] {
    return this.loadEntries().map((entry) => entry.message);
  }

  // 恢复时沿用写入时间，避免重启后让过期工具结果重新变新。
  loadEntries(): SessionEntry[] {
    if (!existsSync(this.filePath)) return [];

    const content = readFileSync(this.filePath, 'utf-8').trim();
    if (!content) return [];

    const entries: SessionEntry[] = [];
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try {
        const entry: SessionEntry = JSON.parse(line);
        if (entry.type === 'message') {
          entries.push(entry);
        }
      } catch {
        // 写入中断可能留下不完整的 JSON，跳过这一行，继续恢复其他消息。
      }
    }
    return entries;
  }

  exists(): boolean {
    return existsSync(this.filePath);
  }

  getMessageCount(): number {
    return this.load().length;
  }
}
