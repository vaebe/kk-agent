import type { ChannelGateway } from '../channels/gateway';
import type { CommandHandler } from './index';

export function createChannelCommands(gateway: ChannelGateway): CommandHandler[] {
  return [
    cmd => {
      const showStatus = cmd === '/channel status';
      if (cmd !== '/channel' && cmd !== '/channel list' && !showStatus) return false;
      const channels = gateway.list();
      if (!channels.length) console.log('[channels] 没有注册的通道');
      for (const channel of channels) {
        if (showStatus) console.log(`[${channel.name}] ${gateway.getStatus(channel.name)}`);
        else console.log(`[channels] ${channel.name} — ${channel.description}`);
      }
      return true;
    },
  ];
}
