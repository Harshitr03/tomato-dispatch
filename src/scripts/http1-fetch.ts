import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

interface Options {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

// Node 26's fetch uses HTTP/2, where it holds back every POST while a stream to the same host is open.
export function http1Fetch(url: string, { body, ...options }: Options = {}): Promise<Response> {
  const { request, globalAgent } = url.startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    request(url, { ...options, agent: globalAgent }, (response) => {
      const stream = Readable.toWeb(response) as ReadableStream<Uint8Array>;
      resolve(new Response(stream, { status: response.statusCode }));
    })
      .on('error', reject)
      .end(body);
  });
}
