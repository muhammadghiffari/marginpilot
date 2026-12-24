import type { FastifyInstance } from 'fastify';
import { MockChainPort, type SubmitResult, type TxStatus } from '@marginpilot/core';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildServer, type BuildServerOptions } from '../src/api/server.js';
import { DemoRuntime } from '../src/demo/runtime.js';

/** Anvil's public test key. */
const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const HASH = `0x${'22'.repeat(32)}` as const;
const TEXT = "Protect my loans. Max $260. Don't touch my ETH. Keep $100 in reserve.";

let app: FastifyInstance;
let runtime: DemoRuntime;

async function make(options: Partial<BuildServerOptions> = {}): Promise<void> {
  runtime = new DemoRuntime({ demoOwnerPrivateKey: KEY });
  app = await buildServer({ demoMode: true, runtime, runLimitCapacity: 100, ...options });
}
afterEach(() => app.close());

const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
const draft = async () => (await post('/api/mandate/compile', { text: TEXT })).json<object>();
const confirm = async (value: object) => post('/api/mandate/confirm', { draft: value, ownerMode: 'demo' });
/** A promise that the test finishes itself. */
function gate<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { open = resolve; });
  return { promise, open };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('a mandate transaction with unknown status', () => {
  function unknownChain(status: TxStatus) {
    const send = vi.fn(async (): Promise<SubmitResult> => ({ status: 'unknown', txHash: HASH }));
    const getTx = vi.fn(async () => status);
    Object.assign(runtime.chain, { setMandateWithSig: send, getTx });
    return { send, getTx };
  }

  test('gives the hash, and a retry never sends a second mandate', async () => {
    await make();
    const { send, getTx } = unknownChain({ status: 'pending' });
    const same = await draft();
    for (let press = 0; press < 2; press += 1) {
      const answer = await confirm(same);
      expect(answer.statusCode).toBe(502);
      expect(answer.json()).toEqual({ error: 'ChainTransactionFailed', txHash: HASH });
    }
    expect(send).toHaveBeenCalledTimes(1);

    getTx.mockResolvedValue({ status: 'mined', success: true, blockNumber: 1n, gasUsed: 1n, effectiveGasPrice: 1n });
    const settled = await confirm(same);
    expect(settled.statusCode).toBe(200);
    expect(settled.json()).toMatchObject({ txHash: HASH });
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('a first transaction that failed on chain, or whose signature ran out, frees the way', async () => {
    await make();
    const { send, getTx } = unknownChain({ status: 'pending' });
    await confirm(await draft());
    getTx.mockResolvedValue({ status: 'mined', success: false, blockNumber: 1n, gasUsed: 1n, effectiveGasPrice: 1n });
    await confirm(await draft());
    expect(send).toHaveBeenCalledTimes(2);

    getTx.mockResolvedValue({ status: 'not_found' });
    expect((await confirm(await draft())).statusCode).toBe(502);
    const sent = send.mock.calls.length;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 3_600_000);
    try {
      await confirm(await draft());
    } finally {
      clock.mockRestore();
    }
    expect(send).toHaveBeenCalledTimes(sent + 1);
  });
});

describe('the kill switch', () => {
  test('can be pressed again at once after a failure', async () => {
    await make({ pauseCooldownMs: 60_000 });
    const pause = vi.spyOn(runtime.chain, 'pause').mockRejectedValueOnce(new Error('down'));
    expect((await post('/api/vault/pause')).statusCode).toBe(500);
    expect((await post('/api/vault/pause')).statusCode).toBe(200);
    expect(pause).toHaveBeenCalledTimes(2);
  });

  test('works although the state cannot be read', async () => {
    await make();
    vi.spyOn(runtime.chain, 'getVault').mockRejectedValue(new Error('down'));
    const answer = await post('/api/vault/pause');
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ paused: true });
  });

  test('does not wait for a state read that hangs', async () => {
    await make();
    vi.spyOn(runtime.chain, 'getVault').mockReturnValue(new Promise(() => undefined));
    expect((await post('/api/vault/pause')).statusCode).toBe(200);
  }, 8_000);

  test('two presses at once send one transaction, and both hear that it worked', async () => {
    await make({ pauseCooldownMs: 60_000 });
    const slow = gate<typeof HASH>();
    const pause = vi.spyOn(runtime.chain, 'pause').mockReturnValue(slow.promise);
    const presses = [post('/api/vault/pause'), post('/api/vault/pause')].map(async (answer) => (await answer).statusCode);
    await tick();
    slow.open(HASH);
    expect(await Promise.all(presses)).toEqual([200, 200]);
    expect(pause).toHaveBeenCalledTimes(1);
  });
});

describe('one owner job at a time on the shared chain', () => {
  test('a slow reset refuses run, price change and mandate, but not the kill switch', async () => {
    await make();
    const slow = gate<string[]>();
    Object.assign(runtime.chain, { demoResetMarket: () => slow.promise });
    const ready = await draft();
    const token = runtime.registry.tokens.mWETH;
    const reset = post('/api/demo/reset').then((answer) => answer.statusCode);
    await tick();
    const refused = [
      await post('/api/run', { autoExecute: true }), await post('/api/demo/reset'), await confirm(ready),
      await post('/api/demo/shock', { token, priceUsd8: '152000000000' }), await post('/api/demo/inject', { kind: 'poolPause', value: 1 }),
    ];
    expect(refused.map((answer) => [answer.statusCode, answer.json<{ error: string }>().error])).toEqual(Array(5).fill([409, 'Busy']));
    expect((await post('/api/vault/pause')).statusCode).toBe(200);
    slow.open([HASH]);
    expect(await reset).toBe(200);
    expect((await post('/api/demo/shock', { token, priceUsd8: '152000000000' })).statusCode).toBe(200);
  });

  test('a failed reset can be tried again at once', async () => {
    await make({ resetCooldownMs: 60_000 });
    const reset = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([HASH]);
    Object.assign(runtime.chain, { demoResetMarket: reset });
    expect((await post('/api/demo/reset')).statusCode).toBe(500);
    expect((await post('/api/demo/reset')).statusCode).toBe(200);
  });
});

describe('a run that nobody approves', () => {
  test('ends by itself, frees the demo and answers a late approval clearly', async () => {
    await make({ approvalTimeoutMs: 100 });
    const { runId } = (await post('/api/run', { autoExecute: false })).json<{ runId: string }>();
    expect((await post('/api/run', { autoExecute: true })).statusCode).toBe(409);
    expect((await post('/api/vault/pause')).statusCode).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const late = await post(`/api/run/${runId}/approve`);
    expect([late.statusCode, late.json()]).toEqual([409, { error: 'RunApprovalExpired', state: 'ABORTED' }]);
    expect((await app.inject({ url: '/api/state' })).json()).toMatchObject({ runState: 'ABORTED' });
    expect((await post('/api/run', { autoExecute: true })).statusCode).toBe(202);
  });

  test('an approval in time still runs', async () => {
    await make({ approvalTimeoutMs: 100 });
    const { runId } = (await post('/api/run', { autoExecute: false })).json<{ runId: string }>();
    expect((await post(`/api/run/${runId}/approve`)).statusCode).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await app.inject({ url: '/api/state' })).json<{ runState: string }>().runState).not.toBe('ABORTED');
  });
});

describe('the price test', () => {
  test.each([
    ['0', 400], ['999999', 400], ['1000000', 200], ['100000000000000', 200], ['100000000000001', 400], [`1${'0'.repeat(70)}`, 400],
  ])('price %s gives %i', async (priceUsd8, status) => {
    await make();
    const setPrice = vi.spyOn(runtime.chain as MockChainPort, 'demoSetPrice');
    expect((await post('/api/demo/shock', { token: runtime.registry.tokens.mWETH, priceUsd8 })).statusCode).toBe(status);
    expect(setPrice).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  test('a time that the contract cannot add to is refused', async () => {
    await make();
    const body = { token: runtime.registry.tokens.mWETH, priceUsd8: '152000000000', updatedAt: ((1n << 64n) - 1n).toString() };
    expect((await post('/api/demo/shock', body)).statusCode).toBe(400);
  });
});
