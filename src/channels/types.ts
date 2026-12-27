// 不同平台发来的消息格式各不相同。通道先把它们转成网关能读懂的字段。
export interface IncomingMessage {
  channelId: string;  // 消息来自哪个会话，例如飞书的 chat_id
  senderId: string;   // 谁发的，例如飞书用户的 open_id
  senderName: string;
  text: string;
  raw?: unknown;
}

export interface OutgoingMessage {
  channelId: string;
  recipientId: string;
  text: string;
}

export type MessageHandler = (message: IncomingMessage) => void | Promise<void>;

export interface ChannelDefinition {
  name: string;
  description: string;
  start(): void | Promise<void>;
  stop(): void | Promise<void>;
  send(message: OutgoingMessage): Promise<void>;
  getStatus?(): string;
  // 网关把处理函数交给通道。等通道收到消息时，再调用这个函数。
  onMessage?(handler: MessageHandler): void;
}
