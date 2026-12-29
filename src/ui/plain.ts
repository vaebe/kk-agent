import { createInterface } from 'node:readline';
import type { AgentEvent } from '../agent/events';
import type { Application } from '../application';
import { consoleLog, errorText } from '../log';

function printEvent(event: AgentEvent) {
  switch (event.type) {
    case 'text':
      process.stdout.write(event.text);
      break;
    case 'step':
      console.log(`\n--- Step ${event.step} ---`);
      break;
    case 'tool-start':
      console.log(`\n[调用: ${event.name}(${JSON.stringify(event.input)})]`);
      break;
    case 'tool-end':
      console.log(`[${event.failed ? '失败' : '结果'}: ${JSON.stringify(event.output)}]`);
      break;
    case 'notice':
      console.log(event.text);
      break;
    case 'retry':
      console.log(`\n[重试] 第 ${event.attempt} 次失败，${event.delay}ms 后重试`);
      break;
    case 'usage':
      console.log(`\n[Token] ${event.used}/${event.limit}`);
      if (event.cached) {
        const cost = event.cost == null ? '未配置单价' : '$' + event.cost.toFixed(8);
        console.log(`[cache hit] ${event.cached} tokens，本步估算 ${cost}`);
      }
      break;
  }
}

export function createPlain() {
  async function run(app: Application) {
    const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: '\n你：' });
    let active: AbortController | undefined;
    rl.on('SIGINT', () => (active ? active.abort() : rl.close()));
    const status = app.status();
    console.log(
      `Mini Agent · ${status.model} · 飞书${status.feishu} · 已恢复 ${app.history.length} 条消息 · /help 查看命令`,
    );
    app.startMcp((completed, total) => {
      if (rl.terminal)
        console.log(
          completed < total ? `正在初始化 MCP（${completed}/${total}）` : 'MCP 初始化结束',
        );
    });
    if (rl.terminal) rl.prompt();
    try {
      // 逐行消费，管道一次传入多行时也要等上一轮结束。
      for await (const line of rl) {
        const input = line.trim();
        if (!input) break;
        active = new AbortController();
        try {
          const result = await app.submit(input, { emit: printEvent, signal: active.signal });
          if (result === 'exit') break;
        } catch (error) {
          console.error(active.signal.aborted ? '已取消' : errorText(error));
        } finally {
          active = undefined;
        }
        if (rl.terminal) rl.prompt();
      }
    } finally {
      rl.close();
    }
  }
  return { log: consoleLog, run };
}
