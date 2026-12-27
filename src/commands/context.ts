import { renderUsageView } from '../context/view';
import type { Command } from './types';

export const contextCommands: Command[] = [
  {
    name: 'context',
    description: '上下文占用和自动压缩线',
    allowBare: true,
    ignoreCase: true,
    execute({ showContext }) {
      showContext();
    },
  },
  {
    name: 'usage',
    description: '本次用量和估算费用',
    allowBare: true,
    ignoreCase: true,
    execute({ tracker, log }) {
      log(renderUsageView(tracker));
    },
  },
  {
    name: 'cache',
    description: '模拟缓存优惠',
    allowBare: true,
    ignoreCase: true,
    argument: { kind: 'word', label: '开关', choices: ['on', 'off'] },
    execute({ tracker, log }, value) {
      tracker.cacheEnabled = value === 'on';
      log(
        tracker.cacheEnabled
          ? '后续按接口报告的缓存用量估算费用'
          : '后续按未命中全价模拟，不改变服务端缓存',
      );
    },
  },
];
