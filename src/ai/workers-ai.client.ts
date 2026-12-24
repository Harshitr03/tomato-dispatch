import { z } from 'zod';
import type { ChatMessage, ChatModel, ChatReply, Tool } from './chat-model.js';

const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';
// Workers AI stops at 256 tokens by default, which a reasoning model can spend before it answers.
const MAX_TOKENS = 1024;

const replySchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullish(),
          tool_calls: z.array(z.object({ id: z.string(), function: z.object({ name: z.string() }) })).nullish(),
        }),
      }),
    )
    .min(1),
});

export interface WorkersAiOptions {
  accountId: string;
  apiToken: string;
  model: string;
  baseUrl?: string;
}

export class WorkersAiClient implements ChatModel {
  private readonly options: WorkersAiOptions;

  constructor(options: WorkersAiOptions) {
    this.options = options;
  }

  async chat(messages: ChatMessage[], tools: Tool[], signal: AbortSignal): Promise<ChatReply> {
    const { accountId, apiToken, model, baseUrl = CLOUDFLARE_API } = this.options;
    const response = await fetch(`${baseUrl}/accounts/${accountId}/ai/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: messages.map(toApiMessage),
        tools: tools.map(({ name, description }) => ({
          type: 'function',
          function: { name, description, parameters: { type: 'object', properties: {} } },
        })),
        max_tokens: MAX_TOKENS,
        temperature: 0,
      }),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Workers AI returned ${response.status}`);
    }

    const { message } = replySchema.parse(await response.json()).choices[0]!;
    return {
      content: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name })),
    };
  }
}

function toApiMessage(message: ChatMessage) {
  switch (message.role) {
    case 'assistant':
      return {
        role: message.role,
        content: message.content,
        tool_calls: message.toolCalls.map(({ id, name }) => ({
          id,
          type: 'function',
          function: { name, arguments: '{}' },
        })),
      };
    case 'tool':
      return { role: message.role, tool_call_id: message.toolCallId, content: message.content };
    default:
      return message;
  }
}
