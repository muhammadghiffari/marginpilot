import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';

import {
  LiveLlmClient,
  LlmTransportError,
  OpenAICompatLlm,
  createLlmClientFromEnv,
  readOpenAiCompatOptions,
} from '../src/llm/provider.js';

interface MockReply { status: number; body?: unknown; raw?: string }
interface MockServer {
  baseUrl: string;
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}

const servers: MockServer[] = [];

// Ports from 1024 up that fetch refuses ("bad port"). Windows can give one of them to listen(0).
const FETCH_BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function mockServer(reply: (body: Record<string, unknown>) => MockReply): Promise<MockServer> {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let data = '';
    request.on('data', (chunk) => { data += chunk; });
    request.on('end', () => {
      const body = data === '' ? {} : (JSON.parse(data) as Record<string, unknown>);
      requests.push(body);
      const result = reply(body);
      response.writeHead(result.status, { 'content-type': 'application/json' });
      response.end(result.raw ?? JSON.stringify(result.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  while (FETCH_BLOCKED_PORTS.has((server.address() as AddressInfo).port)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  const address = server.address() as AddressInfo;
  const mock: MockServer = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  servers.push(mock);
  return mock;
}

const request = {
  system: 'You are the agent.',
  messages: [{ role: 'user' as const, content: 'rescue the vault' }],
  tools: [{ name: 'get_state', description: 'read state', parameters: { type: 'object', properties: {} } }],
};

const okBody = (message: Record<string, unknown>, model = 'glm-test') => ({
  model,
  choices: [{ message }],
  usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
});

describe('OpenAICompatLlm (local mock HTTP server only)', () => {
  test('maps tool calls, forces temperature 0 and records model/usage', async () => {
    const server = await mockServer(() => ({
      status: 200,
      body: okBody({
        content: '',
        tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'get_state', arguments: '{}' } }],
      }),
    }));
    const llm = new OpenAICompatLlm({
      primary: { provider: 'zai', model: 'glm-5.2', baseUrl: server.baseUrl, apiKey: 'sk-local-test' },
    });
    const response = await llm.complete(request);
    expect(response.toolCalls).toEqual([{ id: 'call_9', name: 'get_state', arguments: {} }]);
    expect(response.model).toBe('glm-test');
    expect(response.temperature).toBe(0);
    expect(response.usage).toEqual({ inputTokens: 11, outputTokens: 5, totalTokens: 16 });
    expect(server.requests[0]?.temperature).toBe(0);
    expect(server.requests[0]?.tools).toHaveLength(1);
  });

  test('falls back to the configured second endpoint on a server error', async () => {
    const primary = await mockServer(() => ({ status: 500, body: { error: 'boom' } }));
    const fallback = await mockServer(() => ({ status: 200, body: okBody({ content: 'fallback answer' }, 'qwen-local') }));
    const llm = new OpenAICompatLlm({
      primary: { provider: 'zai', model: 'glm-5.2', baseUrl: primary.baseUrl, apiKey: 'a' },
      fallback: { provider: 'local', model: 'qwen', baseUrl: fallback.baseUrl, apiKey: '' },
    });
    const response = await llm.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }] });
    expect(response.text).toBe('fallback answer');
    expect(response.model).toBe('qwen-local');
    expect(primary.requests).toHaveLength(1);
    expect(fallback.requests).toHaveLength(1);
  });

  test('retries without tools in JSON-schema mode when the endpoint rejects tool calls', async () => {
    const server = await mockServer((body) => {
      if (body.tools !== undefined) return { status: 400, body: { error: 'tools unsupported' } };
      return {
        status: 200,
        body: okBody({
          content: '{"toolCalls":[{"name":"get_state","arguments":{}}],"text":""}',
        }),
      };
    });
    const llm = new OpenAICompatLlm({
      primary: { provider: 'local', model: 'qwen', baseUrl: server.baseUrl, apiKey: '' },
    });
    const response = await llm.complete(request);
    expect(response.toolCalls).toEqual([{ id: 'json-call-1', name: 'get_state', arguments: {} }]);
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.tools).toBeUndefined();
  });

  test('validates structured output with the caller schema', async () => {
    const server = await mockServer(() => ({
      status: 200,
      body: okBody({ content: '{"summary":"ok"}' }),
    }));
    const llm = new OpenAICompatLlm({
      primary: { provider: 'local', model: 'qwen', baseUrl: server.baseUrl, apiKey: '' },
    });
    const response = await llm.complete({
      system: 's',
      messages: [{ role: 'user', content: 'compile' }],
      schema: z.object({ summary: z.string() }),
    });
    expect(response.structured).toEqual({ summary: 'ok' });
  });

  test('never puts the API key in an error message', async () => {
    const server = await mockServer(() => ({ status: 401, body: { error: 'unauthorized' } }));
    const secret = 'sk-test-secret-value';
    const llm = new OpenAICompatLlm({
      primary: { provider: 'zai', model: 'glm-5.2', baseUrl: server.baseUrl, apiKey: secret },
    });
    const error = await llm.complete(request).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('401');
    expect((error as Error).message).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain(secret);
  });

  test('factory uses the live client only when provider/model/base URL are configured', () => {
    const options = readOpenAiCompatOptions({
      LLM_PROVIDER: 'zai', LLM_MODEL: 'glm-5.2', LLM_BASE_URL: 'https://example.test/v1/',
      LLM_API_KEY: 'secret', LLM_FALLBACK_MODEL: 'glm-flash', LLM_FALLBACK_BASE_URL: 'http://127.0.0.1:9000/v1',
    });
    expect(options?.primary.baseUrl).toBe('https://example.test/v1');
    expect(options?.fallback?.model).toBe('glm-flash');
    expect(createLlmClientFromEnv({
      LLM_PROVIDER: 'zai', LLM_MODEL: 'glm-5.2', LLM_BASE_URL: 'https://example.test/v1',
    })).toBeInstanceOf(OpenAICompatLlm);
    expect(createLlmClientFromEnv({})).toBeInstanceOf(LiveLlmClient);
  });

  const turnTwo = {
    ...request,
    maxOutputTokens: 500,
    messages: [
      ...request.messages,
      { role: 'assistant' as const, content: '', toolCalls: [{ id: 'call_9', name: 'get_state', arguments: { a: 1 } }] },
      { role: 'tool' as const, name: 'get_state', toolCallId: 'call_9', content: '{"ok":true}' },
    ],
  };

  test('sends the tool call before its result, with the same id, and caps the answer length', async () => {
    const server = await mockServer(() => ({ status: 200, body: okBody({ content: 'done' }) }));
    const llm = new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl: server.baseUrl, apiKey: '' } });
    await llm.complete(turnTwo);
    expect(server.requests[0]?.max_tokens).toBe(500);
    expect((server.requests[0]?.messages as unknown[]).slice(2)).toEqual([
      { role: 'assistant', content: '', tool_calls: [
        { id: 'call_9', type: 'function', function: { name: 'get_state', arguments: '{"a":1}' } }] },
      { role: 'tool', content: '{"ok":true}', tool_call_id: 'call_9' },
    ]);
  });

  test('an endpoint without tool support never sees tool messages', async () => {
    const server = await mockServer((body) => body.tools === undefined
      ? { status: 200, body: okBody({ content: 'done' }) }
      : { status: 400, body: { error: 'tools unsupported' } });
    const llm = new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl: server.baseUrl, apiKey: '' } });
    await llm.complete(turnTwo);
    const messages = server.requests[1]?.messages as { role: string; content: string }[];
    expect(messages.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user', 'user']);
    expect(messages[3]?.content).toContain('{"ok":true}');
  });

  test('broken JSON arguments stay broken instead of becoming an empty, valid call', async () => {
    const server = await mockServer(() => ({ status: 200, body: okBody({
      tool_calls: [{ id: 'c', function: { name: 'finish_run', arguments: '{"index": 0' } }],
    }) }));
    const llm = new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl: server.baseUrl, apiKey: '' } });
    expect((await llm.complete(request)).toolCalls[0]?.arguments).toBe('{"index": 0');
  });

  test('a refused request says why, without the key', async () => {
    const server = await mockServer(() => ({ status: 401, body: { error: 'bad key local-key-1234' } }));
    const llm = new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl: server.baseUrl, apiKey: 'local-key-1234' } });
    const error = await llm.complete(request).catch((reason: unknown) => reason) as Error;
    expect(error.message).toContain('bad key');
    expect(error.message).not.toContain('local-key-1234');
  });

  const clientFor = (server: MockServer) =>
    new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl: server.baseUrl, apiKey: '' } });

  test.each([
    ['null', 'null'], ['a list', '[]'], ['a number', '5'], ['a text', '"text"'], ['HTML', '<html>busy</html>'],
    ['an object without choices', '{"model":"m"}'], ['an empty list of choices', '{"choices":[]}'],
  ])('a 200 answer that is %s is refused with a clear message', async (_name, raw) => {
    const server = await mockServer(() => ({ status: 200, raw }));
    const error = await clientFor(server).complete(request).catch((reason: unknown) => reason) as Error;
    expect(error).toBeInstanceOf(LlmTransportError);
    expect(error.message).toContain('the answer is not a chat completion');
  });

  test.each([
    ['broken JSON text', '"{\\"planId\\": \\"x\\", "', '{"planId": "x", '],
    ['valid JSON text', '"{\\"index\\": 0}"', { index: 0 }],
    ['nothing', undefined, {}],
    ['a number', '5', 5],
    ['a list', '[1]', [1]],
  ])('without tool support, arguments given as %s are not turned into an empty call', async (_name, json, expected) => {
    const content = `{"toolCalls":[{"name":"get_state"${json === undefined ? '' : `,"arguments":${json}`}}]}`;
    const server = await mockServer((body) => body.tools === undefined
      ? { status: 200, body: okBody({ content }) }
      : { status: 400, body: { error: 'tools unsupported' } });
    expect((await clientFor(server).complete(request)).toolCalls[0]?.arguments).toEqual(expected);
  });

  const refuses = (body: Record<string, unknown>): MockReply | null => {
    if (body.max_tokens !== undefined) {
      return { status: 400, body: { error: "'max_tokens' is not supported. Use 'max_completion_tokens' instead." } };
    }
    if (body.temperature !== undefined) return { status: 400, body: { error: "'temperature' is not supported" } };
    return null;
  };

  test('corrects max_tokens and temperature, keeps the tools, and remembers both', async () => {
    const server = await mockServer((body) => refuses(body) ?? { status: 200, body: okBody({ content: 'done' }) });
    const llm = clientFor(server);
    const first = await llm.complete({ ...request, maxOutputTokens: 500 });
    expect(first.temperature).toBeNull();
    expect(server.requests).toHaveLength(3);
    expect(server.requests[2]).toMatchObject({ max_completion_tokens: 500, tools: [{ type: 'function' }] });
    expect(server.requests[2]).not.toHaveProperty('max_tokens');
    expect(server.requests[2]).not.toHaveProperty('temperature');

    expect((await llm.complete({ ...request, maxOutputTokens: 500 })).temperature).toBeNull();
    expect(server.requests).toHaveLength(4);
  });

  test('corrects each setting once, then fails as before', async () => {
    const server = await mockServer(() => ({ status: 400, body: { error: 'max_completion_tokens, temperature' } }));
    await expect(clientFor(server).complete({ system: 's', messages: [], maxOutputTokens: 500 }))
      .rejects.toThrow('LLM HTTP 400');
    expect(server.requests).toHaveLength(3);
  });

  test('a timeout while the answer is read says that the time ran out', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.flushHeaders(); // headers arrive, the body never does
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const llm = new OpenAICompatLlm({ primary: { provider: 'p', model: 'm', baseUrl, apiKey: '', timeoutMs: 300 } });
    try {
      await expect(llm.complete(request)).rejects.toThrow('TimeoutError');
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('an endpoint that refuses max_tokens and tools gets a last request with neither', async () => {
    const server = await mockServer((body) => {
      if (body.max_tokens !== undefined) return { status: 400, body: { error: "use 'max_completion_tokens'" } };
      if (body.tools !== undefined) return { status: 400, body: { error: 'tools unsupported' } };
      return { status: 200, body: okBody({ content: 'done' }) };
    });
    await clientFor(server).complete({ ...request, maxOutputTokens: 500 });
    expect(server.requests).toHaveLength(3);
    expect(server.requests[2]).toMatchObject({ max_completion_tokens: 500 });
    expect(server.requests[2]).not.toHaveProperty('max_tokens');
    expect(server.requests[2]).not.toHaveProperty('tools');
  });
});
