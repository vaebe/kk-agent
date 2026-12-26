import { renderUsageView } from '../context/view';
import type { CommandHandler } from './index';

export const contextCommands: CommandHandler = (input, { tracker, showContext }) => {
  const cmd = input.toLowerCase();
  if (cmd === 'context') showContext();
  else if (cmd === 'usage') console.log(renderUsageView(tracker));
  else if (cmd === 'cache off' || cmd === 'cache on') {
    tracker.cacheEnabled = cmd === 'cache on';
    console.log(tracker.cacheEnabled ? '后续按接口报告的缓存用量估算费用' : '后续按未命中全价模拟，不改变服务端缓存');
  } else return false;
  return true;
};
