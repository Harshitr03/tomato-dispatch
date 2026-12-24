export interface ToolCall {
  id: string;
  name: string;
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string };

/** Tools take no arguments, so the model can never choose which order to read. */
export interface Tool {
  name: string;
  description: string;
}

export interface ChatReply {
  content: string;
  toolCalls: ToolCall[];
}

export interface ChatModel {
  chat(messages: ChatMessage[], tools: Tool[], signal: AbortSignal): Promise<ChatReply>;
}
