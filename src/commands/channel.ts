import type { ChannelGateway } from '../channels/gateway';
import type { Command, CommandContext } from './types';

export function createChannelCommand(gateway: ChannelGateway): Command {
  function list({ log }: CommandContext, status = false) {
    const channels = gateway.list();
    if (!channels.length) log('[channels] 没有注册的通道');
    for (const channel of channels) {
      if (status) log(`[${channel.name}] ${gateway.getStatus(channel.name)}`);
      else log(`[channels] ${channel.name} — ${channel.description}`);
    }
  }

  return {
    name: 'channel',
    description: '查看通道',
    execute(ctx) {
      list(ctx);
    },
    children: [
      {
        name: 'list',
        description: '列出通道',
        execute(ctx) {
          list(ctx);
        },
      },
      {
        name: 'status',
        description: '查看连接状态',
        execute(ctx) {
          list(ctx, true);
        },
      },
    ],
  };
}
