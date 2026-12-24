import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkersAiClient } from '../src/ai/workers-ai.client.js';

let server: Server;
let received: { url?: string; authorization?: string; body?: any };

async function clientFor(status: number, reply: string) {
  received = {};
  server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    received = { url: req.url, authorization: req.headers.authorization, body: JSON.parse(text) };
    res.writeHead(status, { 'content-type': 'application/json' }).end(reply);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return new WorkersAiClient({
    accountId: 'acc',
    apiToken: 'secret-token',
    model: '@cf/test/model',
    baseUrl: `http://127.0.0.1:${port}`,
  });
}
afterEach(() => server.close());

const signal = AbortSignal.timeout(2000);
const tools = [{ name: 'get_order_status', description: 'd' }];

describe('WorkersAiClient', () => {
  it('sends tools and reads back tool calls', async () => {
    const message = {
      content: null,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }],
    };
    const client = await clientFor(200, JSON.stringify({ choices: [{ message }] }));
    const reply = await client.chat([{ role: 'user', content: 'hi' }], tools, signal);

    expect(reply).toEqual({ content: '', toolCalls: [{ id: 'c1', name: 'get_order_status' }] });
    expect(received.url).toBe('/accounts/acc/ai/v1/chat/completions');
    expect(received.authorization).toBe('Bearer secret-token');
    expect(received.body.model).toBe('@cf/test/model');
    expect(received.body.tools[0]).toMatchObject({ type: 'function', function: { name: 'get_order_status' } });
  });

  it('sends tool results back in the format the API expects', async () => {
    const client = await clientFor(200, JSON.stringify({ choices: [{ message: { content: 'Done' } }] }));
    const reply = await client.chat(
      [
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_order_status' }] },
        { role: 'tool', toolCallId: 'c1', content: '{"a":1}' },
      ],
      tools,
      signal,
    );
    expect(reply).toEqual({ content: 'Done', toolCalls: [] });
    expect(received.body.messages).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_order_status', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"a":1}' },
    ]);
  });

  it('fails without leaking the token or the reply when the quota is used up', async () => {
    const client = await clientFor(429, '{"errors":[{"message":"private details"}]}');
    const error = await client.chat([], tools, signal).catch((e: Error) => e);
    expect(String(error)).toBe('Error: Workers AI returned 429');
  });

  it('fails on a reply it does not understand', async () => {
    const client = await clientFor(200, '{"unexpected":true}');
    await expect(client.chat([], tools, signal)).rejects.toThrow();
  });
});
