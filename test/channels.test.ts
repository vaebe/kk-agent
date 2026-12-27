import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAI } from '@ai-sdk/openai';
import { WSClient } from '@larksuiteoapi/node-sdk';
import { FeishuChannel, parseFeishuMessage } from '../src/channels/feishu';
import { ChannelGateway } from '../src/channels/gateway';
import type { MessageHandler, OutgoingMessage } from '../src/channels/types';
import { createCommands } from '../src/commands';
import { createChannelCommand } from '../src/commands/channel';
import { MemoryStore } from '../src/memory/store';
import { ToolRegistry } from '../src/tools/registry';
import { UsageTracker } from '../src/usage/tracker';

function setup() {
  // 记录模型真正收到的消息，用本地流式响应代替网络请求。
  const requests: string[] = [];
  const model = createOpenAI({
    apiKey: 'offline',
    fetch: async (_, init) => {
      requests.push(String(init?.body));
      const chunks = [
        {
          choices: [
            { index: 0, delta: { content: '回复' + requests.length }, finish_reason: null },
          ],
        },
        {
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        },
      ];
      return new Response(
        chunks.map((x) => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  }).chat('offline');
  const tracker = new UsageTracker();
  const gateway = new ChannelGateway({
    model,
    registry: new ToolRegistry(),
    buildSystem: () => '通道测试',
    budget: { used: 0, limit: 500000 },
    tracker,
  });
  return { gateway, requests, tracker };
}

// 接收消息和发送回复都在内存中完成，不连接真实聊天平台。
function registerChannel(gateway: ChannelGateway, name: string) {
  const replies: OutgoingMessage[] = [];
  const events: string[] = [];
  let receive: MessageHandler;
  gateway.register({
    name,
    description: '测试通道',
    start() {
      events.push('start');
    },
    stop() {
      events.push('stop');
    },
    onMessage(handler) {
      receive = handler;
    },
    async send(message) {
      replies.push(message);
    },
  });
  return {
    replies,
    events,
    incoming(senderId: string, text: string) {
      return receive({ channelId: '群聊', senderId, senderName: senderId, text });
    },
  };
}

test('同一发送者的下一轮带上之前的问答，回复发回原通道和原会话', async () => {
  const { gateway, requests, tracker } = setup();
  const chat = registerChannel(gateway, 'chat');
  await chat.incoming('甲', '我喜欢蓝色');
  await chat.incoming('甲', '我喜欢什么颜色？');
  assert.match(requests[1], /我喜欢蓝色.*回复1.*我喜欢什么颜色/);
  assert.equal(chat.replies.length, 2);
  assert.equal(chat.replies[1].channelId, '群聊');
  assert.equal(chat.replies[1].recipientId, '甲');
  assert.equal(chat.replies[1].text, '回复2');
  assert.equal(tracker.totals().steps, 2);
});

test('同群不同发送者和不同通道的同名发送者都不共享聊天记录', async () => {
  const { gateway, requests } = setup();
  const chat = registerChannel(gateway, 'chat');
  const mail = registerChannel(gateway, 'mail');
  await chat.incoming('甲', '甲的消息');
  await chat.incoming('乙', '乙的消息');
  await mail.incoming('甲', '邮件内容');
  assert.doesNotMatch(requests[1], /甲的消息|回复1/);
  assert.doesNotMatch(requests[2], /甲的消息|乙的消息|回复1|回复2/);
  assert.deepEqual(
    chat.replies.map((reply) => reply.recipientId),
    ['甲', '乙'],
  );
  assert.deepEqual(
    mail.replies.map((reply) => reply.text),
    ['回复3'],
  );
});

test('网关统一启动、停止通道，/channel 和 /channel list 只查看通道', async (t) => {
  const { gateway, requests, tracker } = setup();
  const chat = registerChannel(gateway, 'chat');
  await gateway.startAll();
  const commands = createCommands({
    tracker,
    memoryStore: new MemoryStore(),
    showContext() {},
    extra: [createChannelCommand(gateway)],
  });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  for (const command of ['/channel', '/channel list']) {
    output.length = 0;
    assert.equal(await commands.dispatch(command), 'handled');
    assert.match(output.join('\n'), /chat/);
  }
  assert.equal(await commands.dispatch('普通提问'), 'chat');
  assert.equal(requests.length, 0);
  await gateway.stopAll();
  assert.deepEqual(chat.events, ['start', 'stop']);
});

test('/channel status 区分未配置和未连接，每次查询都读取飞书当前状态', async (t) => {
  const { gateway, tracker } = setup();
  const commands = createCommands({
    tracker,
    memoryStore: new MemoryStore(),
    showContext() {},
    extra: [createChannelCommand(gateway)],
  });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  async function checkStatus(expected: string) {
    output.length = 0;
    assert.equal(await commands.dispatch('/channel status'), 'handled');
    assert.deepEqual(output, ['[feishu] ' + expected]);
  }

  gateway.register(new FeishuChannel({ appId: '', appSecret: '' }));
  await checkStatus('未配置');
  gateway.register(new FeishuChannel({ appId: 'offline', appSecret: 'offline' }));
  await checkStatus('未连接');

  // 不建立真实连接，只改变 SDK 返回的状态，检查同一个通道的显示会不会跟着变化。
  t.mock.method(WSClient.prototype, 'start', async () => {});
  let state = 'idle';
  t.mock.method(WSClient.prototype, 'getConnectionStatus', () => ({ state, reconnectAttempts: 0 }));
  t.after(() => gateway.stopAll());
  await gateway.startAll();
  for (const [value, label] of Object.entries({
    connecting: '连接中',
    connected: '已连接',
    reconnecting: '重连中',
    failed: '连接失败',
    idle: '未连接',
  })) {
    state = value;
    await checkStatus(label);
  }
});

test('同一人连续发两条消息，第二条等第一条回答结束后再处理', async () => {
  const { gateway, requests } = setup();
  const chat = registerChannel(gateway, 'chat');
  await Promise.all([chat.incoming('甲', '第一条'), chat.incoming('甲', '第二条')]);
  assert.doesNotMatch(requests[0], /第二条/);
  assert.match(requests[1], /第一条.*回复1.*第二条/);
  assert.deepEqual(
    chat.replies.map((reply) => reply.text),
    ['回复1', '回复2'],
  );
});

test('飞书文本去掉提及标记，保留群和发送者，忽略图片、空消息及损坏的内容', () => {
  const event = {
    sender: { sender_id: { open_id: 'ou_123' } },
    message: {
      message_type: 'text',
      chat_id: 'oc_456',
      mentions: [{ key: '@_user_1' }],
      content: JSON.stringify({ text: '@_user_1 有哪些表？' }),
    },
  };
  const message = parseFeishuMessage(event);
  assert.equal(message?.channelId, 'oc_456');
  assert.equal(message?.senderId, 'ou_123');
  assert.equal(message?.text, '有哪些表？');
  assert.equal(parseFeishuMessage({ ...event, sender: undefined }), undefined);

  for (const change of [
    { chat_id: '' },
    { message_type: 'image' },
    { content: '{"text":"@_user_1"}' },
    { content: '{' },
  ]) {
    assert.equal(
      parseFeishuMessage({ ...event, message: { ...event.message, ...change } }),
      undefined,
    );
  }
});
