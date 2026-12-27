import 'dotenv/config';
import { createApplication } from './application';
import { errorText } from './log';
import { createPlain } from './ui/plain';

async function main() {
  const interactive =
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.env.TERM !== 'dumb' &&
    !process.argv.includes('--plain');
  const ui = interactive ? (await import('./ui/tui')).createTui() : createPlain();
  const app = createApplication(process.argv.includes('--continue'), ui.log);
  try {
    await app.start();
    await ui.run(app);
  } finally {
    await app.close();
  }
}

try {
  await main();
} catch (error) {
  console.error('Mini Agent 启动或运行失败：' + errorText(error));
  process.exitCode = 1;
}
