import { consoleLog, type Log } from '../log';
import type { Client, WSClient } from '@larksuiteoapi/node-sdk';
import type { ChannelDefinition, IncomingMessage, MessageHandler, OutgoingMessage } from './types';

interface FeishuConfig {
  appId: string;
  appSecret: string;
  log?: Log;
  onReady?: () => void;
}

// 只列出收到飞书消息时需要读取的字段。
interface FeishuEvent {
  message: {
    message_type: string;
    content: string;
    chat_id: string;
    mentions?: { key: string }[];
  };
  sender?: { sender_id?: { open_id?: string }; sender_type?: string };
}

export function parseFeishuMessage(event: FeishuEvent): IncomingMessage | undefined {
  const message = event?.message;
  if (message?.message_type !== 'text' || event.sender?.sender_type === 'app') return;

  // 外层的事件已经是对象，但 content 仍是一段 JSON 字符串。
  let text: string;
  try {
    const content = JSON.parse(message.content);
    if (typeof content?.text !== 'string') return;
    text = content.text;
  } catch {
    return;
  }
  for (const mention of message.mentions ?? []) {
    text = text.replaceAll(mention.key, '');
  }
  text = text.trim();

  const channelId = message.chat_id;
  const senderId = event.sender?.sender_id?.open_id;
  if (!text || !channelId || !senderId) return;
  return { channelId, senderId, senderName: senderId, text, raw: event };
}

export class FeishuChannel implements ChannelDefinition {
  name = 'feishu';
  description = '飞书 Bot 消息通道（长连接模式）';
  private messageHandler?: MessageHandler;
  private wsClient?: WSClient;
  private larkClient?: Client;

  private readonly log: Log;

  constructor(private readonly config: FeishuConfig) {
    this.log = config.log ?? consoleLog;
  }

  getStatus() {
    if (!this.config.appId || !this.config.appSecret) return '未配置';
    if (!this.wsClient) return '未连接';

    // 启动后也可能断线，每次查询都读取 SDK 此刻的状态。
    const { state } = this.wsClient.getConnectionStatus();
    const labels = {
      idle: '未连接',
      connecting: '连接中',
      connected: '已连接',
      reconnecting: '重连中',
      failed: '连接失败',
    };
    return labels[state];
  }

  onMessage(handler: MessageHandler) {
    this.messageHandler = handler;
  }

  private async receive(event: FeishuEvent) {
    try {
      const msg = parseFeishuMessage(event);
      if (msg) await this.messageHandler?.(msg);
    } catch (error) {
      this.log('[feishu] 处理消息失败', error instanceof Error ? error.message : error);
    }
  }

  async start() {
    const { appId, appSecret } = this.config;
    if (!appId || !appSecret) return;

    // WSClient 负责收事件，Client 负责把文字发回原来的群聊或私聊。
    const lark = await import('@larksuiteoapi/node-sdk');
    // SDK 也要走同一条输出路径，否则重连日志会覆盖正在编辑的文本。
    const warn = (...args: unknown[]) => this.log('[feishu] ' + args.join(' '));
    const logger = { warn, error: warn, info() {}, debug() {}, trace() {} };
    this.larkClient = new lark.Client({ appId, appSecret, logger });
    const dispatcher = new lark.EventDispatcher({ logger });
    dispatcher.register({
      // 先确认收到事件，让模型在后台继续处理，避免飞书等待整轮回答。
      'im.message.receive_v1': (event) => {
        void this.receive(event);
      },
    });
    this.wsClient = new lark.WSClient({
      appId,
      appSecret,
      logger,
      loggerLevel: lark.LoggerLevel.warn,
      onReady: this.config.onReady,
    });
    await this.wsClient.start({ eventDispatcher: dispatcher });
  }

  async send(message: OutgoingMessage) {
    if (!this.larkClient) throw new Error('飞书客户端尚未初始化');
    const result = await this.larkClient.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: message.channelId,
        msg_type: 'text',
        content: JSON.stringify({ text: message.text }),
      },
    });
    // 长连接正常时，发送接口仍可能因为权限不足而拒绝这条回复。
    if (result.code !== 0) throw new Error(`飞书错误 ${result.code} · ${result.msg}`);
  }

  stop() {
    this.wsClient?.close();
  }
}
