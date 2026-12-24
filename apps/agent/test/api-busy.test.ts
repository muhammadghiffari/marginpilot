import type { FastifyInstance } from 'fastify';
import { MockChainPort, type SubmitResult, type TxStatus } from '@marginpilot/core';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildServer, type BuildServerOptions } from '../src/api/server.js';
import { PauseUnknownError } from '../src/chain/viem-port.js';
import { loadConfig } from '../src/config.js';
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
    const vault = await runtime.chain.getVault();
    vi.spyOn(runtime.chain, 'getVault').mockResolvedValue({ ...vault, activeMandateId: vault.activeMandateId + 1n });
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

describe('the kill switch wins against a reset', () => {
  /** A reset that takes time and really opens the vault, like the one on the chain. */
  function slowReset(end: 'works' | 'fails' = 'works') {
    const [unpause, finish] = [gate<void>(), gate<void>()];
    const vault = (runtime.chain as unknown as { vault: { paused: boolean } }).vault;
    Object.assign(runtime.chain, { demoResetMarket: async () => {
      await unpause.promise;
      vault.paused = false;
      await finish.promise;
      if (end === 'fails') throw new Error('down');
      return [HASH];
    } });
    return { vault, unpause, finish };
  }
  const status = async (answer: ReturnType<typeof post>) => (await answer).statusCode;

  test.each(['works', 'fails'] as const)('pressed while the vault is still paused, and the reset %s', async (end) => {
    await make({ pauseCooldownMs: 60_000 });
    const { vault, unpause, finish } = slowReset(end);
    vault.paused = true;
    const reset = status(post('/api/demo/reset'));
    await tick();
    const press = post('/api/vault/pause').then((answer) => answer);
    await tick();
    unpause.open();
    await tick();
    finish.open();
    const answer = await press;
    expect([answer.statusCode, answer.json()]).toEqual([200, { txHash: expect.stringMatching(/^0x/), paused: true }]);
    expect(await reset).toBe(end === 'works' ? 200 : 500);
    expect(vault.paused).toBe(true);
  });

  test('pressed before the reset opens a vault that was not paused, also inside the cooldown', async () => {
    await make({ pauseCooldownMs: 60_000 });
    expect(await status(post('/api/vault/pause'))).toBe(200); // starts the cooldown
    const { vault, unpause, finish } = slowReset();
    vault.paused = false;
    const reset = status(post('/api/demo/reset'));
    await tick();
    expect(await status(post('/api/vault/pause'))).toBe(200);
    unpause.open();
    await tick();
    expect(vault.paused).toBe(false);
    finish.open();
    expect(await reset).toBe(200);
    expect(vault.paused).toBe(true);
  });

  test('a press that is still on its way when the reset starts counts too', async () => {
    await make();
    const { vault, unpause, finish } = slowReset();
    const slow = gate<typeof HASH>();
    const pause = runtime.chain.pause.bind(runtime.chain);
    vi.spyOn(runtime.chain, 'pause').mockImplementationOnce(async () => { await pause(); return slow.promise; });
    const press = status(post('/api/vault/pause'));
    await tick();
    const reset = status(post('/api/demo/reset'));
    await tick();
    slow.open(HASH);
    expect(await press).toBe(200);
    unpause.open();
    finish.open();
    expect(await reset).toBe(200);
    expect(vault.paused).toBe(true);
  });

  test('a pause that fails after the reset is told to everybody, and can be pressed again at once', async () => {
    await make({ pauseCooldownMs: 60_000 });
    const { vault, unpause, finish } = slowReset();
    vault.paused = true;
    const reset = status(post('/api/demo/reset'));
    await tick();
    const press = status(post('/api/vault/pause'));
    await tick();
    vi.spyOn(runtime.chain, 'pause').mockRejectedValueOnce(new Error('down'));
    unpause.open();
    finish.open();
    expect(await Promise.all([press, reset])).toEqual([500, 500]);
    expect(await status(post('/api/vault/pause'))).toBe(200);
    expect(vault.paused).toBe(true);
  });

  test('an unpause without a known result gives 502 PauseUnknown, never "paused" or "already paused"', async () => {
    await make({ pauseCooldownMs: 60_000 });
    const { vault } = slowReset();
    vault.paused = true;
    const pause = vi.spyOn(runtime.chain, 'pause').mockRejectedValue(new PauseUnknownError(HASH));
    Object.assign(runtime.chain, { unpausePending: async () => true });
    for (let press = 1; press <= 2; press += 1) {
      const answer = await post('/api/vault/pause');
      expect([answer.statusCode, answer.json()]).toEqual([502, { error: 'PauseUnknown', txHash: HASH }]);
      expect(pause).toHaveBeenCalledTimes(press);
    }
  });

  test('a press while the unpause is on its way hears the result after the reset', async () => {
    await make();
    const { vault, unpause, finish } = slowReset();
    vault.paused = true;
    const reset = status(post('/api/demo/reset'));
    unpause.open();
    await tick();
    vi.spyOn(runtime.chain, 'pause').mockRejectedValueOnce(new PauseUnknownError(HASH));
    const press = status(post('/api/vault/pause'));
    await tick();
    finish.open();
    expect(await Promise.all([press, reset])).toEqual([200, 200]);
    expect(vault.paused).toBe(true);
  });

  test('a reset after a finished pause still opens the vault, and a second press then finds it paused', async () => {
    await make();
    const { vault, unpause, finish } = slowReset();
    expect(await status(post('/api/vault/pause'))).toBe(200);
    expect((await post('/api/vault/pause')).json()).toEqual({ error: 'AlreadyPaused' });
    unpause.open();
    finish.open();
    expect(await status(post('/api/demo/reset'))).toBe(200);
    expect(vault.paused).toBe(false);
  });
});

describe('no run while the vault may open against the owner', () => {
  const refusedRun = async () => {
    const answer = await post('/api/run', { autoExecute: true });
    return [answer.statusCode, answer.json<{ error?: string }>().error];
  };
  const REFUSED = [409, 'UnpausePending'];

  test('start and approve are refused while an unpause has no known result', async () => {
    await make();
    const { runId } = (await post('/api/run', { autoExecute: false })).json<{ runId: string }>();
    let pending = true;
    Object.assign(runtime.chain, { unpausePending: async () => pending });
    const approve = () => post(`/api/run/${runId}/approve`);
    const refused = await approve();
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: 'UnpausePending' }]);
    pending = false;
    expect((await approve()).statusCode).toBe(202);

    await app.close();
    await make();
    Object.assign(runtime.chain, { unpausePending: async () => true });
    expect(await refusedRun()).toEqual(REFUSED);
  });

  /** A press that ended in PauseUnknown; after it the unpause arrives and the vault is open. */
  async function afterUnknownPause() {
    await make({ pauseCooldownMs: 60_000 });
    vi.spyOn(runtime.chain, 'pause').mockRejectedValueOnce(new PauseUnknownError(HASH));
    expect((await post('/api/vault/pause')).statusCode).toBe(502);
    expect(await refusedRun()).toEqual(REFUSED);
  }

  test('a confirmed pause ends it', async () => {
    await afterUnknownPause();
    expect((await post('/api/vault/pause')).statusCode).toBe(200);
    expect((await refusedRun())[0]).toBe(202); // the paused vault itself stops this run
  });

  test('a vault that is found paused ends it too', async () => {
    await afterUnknownPause();
    (runtime.chain as unknown as { vault: { paused: boolean } }).vault.paused = true;
    expect((await post('/api/vault/pause')).json()).toEqual({ error: 'AlreadyPaused' });
    expect((await refusedRun())[0]).toBe(202);
  });

  test('a reset ends it only when it works', async () => {
    await afterUnknownPause();
    const reset = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([HASH]);
    Object.assign(runtime.chain, { demoResetMarket: reset });
    expect((await post('/api/demo/reset')).statusCode).toBe(500);
    expect(await refusedRun()).toEqual(REFUSED);
    expect((await post('/api/demo/reset')).statusCode).toBe(200);
    expect((await refusedRun())[0]).toBe(202);
  });
});

describe('a mandate during a run', () => {
  test('is refused in both modes, also while the run waits for approval', async () => {
    await make();
    const ready = await draft();
    const prepared = (await post('/api/mandate/prepare', { draft: ready })).json<Record<string, unknown>>();
    const { runId } = (await post('/api/run', { autoExecute: false })).json<{ runId: string }>();
    const wallet = { draft: ready, ownerMode: 'wallet', signature: `0x${'11'.repeat(65)}`, mandate: prepared.mandate, deadline: prepared.deadline };
    for (const answer of [await confirm(ready), await post('/api/mandate/confirm', wallet)]) {
      expect([answer.statusCode, answer.json()]).toEqual([409, { error: 'RunAlreadyActive', runId }]);
    }
  });
});

describe('answers to the questions of a draft', () => {
  const compile = (payload: object) => post('/api/mandate/compile', payload);

  test('two rounds with the same text', async () => {
    await make();
    const text = 'Protect my loans. At most $300 per action.';
    type Draft = { clarifications: { field: string; question: string }[]; mandate: { maxTotalSpendUsd: string; maxPerActionUsd: string } };
    const answers: { question: string; answer: string }[] = [];
    for (const [field, answer] of [['maxTotalSpendUsd', '$200'], ['maxPerActionUsd', '$50']] as const) {
      const { clarifications } = (await compile({ text, answers })).json<Draft>();
      expect(clarifications.map((entry) => entry.field)).toEqual([field]);
      answers.push({ question: clarifications[0]?.question ?? '', answer });
    }
    expect((await compile({ text, answers })).json<Draft>()).toMatchObject({
      clarifications: [], mandate: { maxTotalSpendUsd: '20000000000', maxPerActionUsd: '5000000000' },
    });
  });

  test('limits', async () => {
    await make();
    const one = { question: 'q', answer: 'a' };
    const status = async (payload: object) => (await compile(payload)).statusCode;
    expect(await status({ text: 'x'.repeat(4_000), answers: Array(200).fill(one) })).toBe(200);
    for (const bad of [
      { text: 'x'.repeat(4_001) }, { text: 'x', answers: Array(201).fill(one) }, { text: 'x', answers: [{ ...one, extra: 1 }] },
      { text: 'x', answers: [{ question: 'q' }] }, { text: 'x', answers: 'yes' }, { text: 'x', answers: [{ question: '', answer: 'a' }] },
      { text: 'x', answers: [{ question: 'q', answer: 'a'.repeat(501) }] }, { text: 'x', answers: Array(5).fill({ question: 'q'.repeat(4_100), answer: 'a' }) },
    ]) expect(await status(bad), JSON.stringify(bad).slice(0, 60)).toBe(400);
  });
});

describe('the run limit', () => {
  test('DEMO_MAX_RUNS_PER_HOUR gives that many runs back in one hour', async () => {
    const { runLimitCapacity } = loadConfig({ DEMO_MAX_RUNS_PER_HOUR: '12' });
    expect(runLimitCapacity).toBe(12);
    await make({ runLimitCapacity });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const run = async () => {
      for (;;) {
        const answer = await post('/api/run', { autoExecute: true });
        if (answer.statusCode !== 409) return answer;
        await tick();
      }
    };
    try {
      for (let count = 0; count < 12; count += 1) expect((await run()).statusCode).toBe(202);
      const refused = await run();
      expect([refused.statusCode, refused.headers['retry-after']]).toEqual([429, '300']);
      now += 301_000;
      expect((await run()).statusCode).toBe(202);
      expect((await run()).statusCode).toBe(429);
    } finally {
      clock.mockRestore();
    }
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
