import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';

import { marketOf } from '../src/api/events.js';
import { ViemChainPort } from '../src/chain/viem-port.js';
import { ScriptedLlm } from '../src/llm/scripted.js';
import { loadTokenRegistry } from '../src/mandate/registry.js';
import { RescueOrchestrator } from '../src/orchestrator.js';

// A paid RPC address carries its key. This node knows its chain id and then fails, like one over its quota.
const KEY = 'MADE-UP-KEY';
let node: Server;
let rpcUrl: string;

beforeAll(async () => {
  node = createServer((request, response) => {
    let body = '';
    request.on('data', (part: Buffer) => { body += part.toString(); });
    request.on('end', () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      const known: Record<string, string> = { eth_chainId: '0x7a69', eth_blockNumber: '0x1' };
      response.statusCode = known[method] ? 200 : 403;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id, result: known[method] }));
    });
  });
  await new Promise<void>((done) => node.listen(0, '127.0.0.1', done));
  rpcUrl = `http://127.0.0.1:${(node.address() as AddressInfo).port}/v3/${KEY}?token=${KEY}`;
});
afterAll(() => { node.close(); });

test('a failing RPC never puts its URL in the run result or the audit log', async () => {
  const registry = await loadTokenRegistry(31337);
  const run = await new RescueOrchestrator({
    chain: new ViemChainPort({
      chainId: 31337, rpcUrl, vault: registry.targets.vault, lending: registry.targets.lending,
      oracle: registry.targets.oracle, swap: registry.targets.swap,
      executor: registry.executor!, reserveToken: registry.tokens.mUSDC,
      executorSigner: { kind: 'address', value: registry.executor! },
    }),
    llm: new ScriptedLlm([]), market: marketOf(registry), registry,
  }).run();
  expect(run.state).toBe('ABORTED');
  expect(run.error).toContain('initial observation failed');
  const everything = JSON.stringify(run, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
  expect(everything).not.toContain(KEY);
});

test('the start error never shows the RPC URL', async () => {
  const agent = resolve(import.meta.dirname, '..');
  // Anvil's public test keys.
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: agent,
    env: {
      ...process.env, CHAIN_MODE: 'anvil', CHAIN_ID: '31337', RPC_URL: rpcUrl, PORT: '1',
      EXECUTOR_PRIVATE_KEY: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
    },
  });
  let output = '';
  child.stdout.on('data', (part: Buffer) => { output += part.toString(); });
  child.stderr.on('data', (part: Buffer) => { output += part.toString(); });
  const code = await new Promise((done) => child.on('close', done));
  expect(code).toBe(1);
  expect(output).toContain('MarginPilot failed to start');
  expect(output).not.toContain(KEY);
});
