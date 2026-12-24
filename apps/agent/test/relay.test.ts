import { describe, expect, test, vi } from 'vitest';

import { PauseUnknownError, ViemChainPort } from '../src/chain/viem-port.js';

const address = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
/** Anvil's public test key 1. */
const EXECUTOR_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const EXECUTOR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const HASH = `0x${'33'.repeat(32)}`;

test('without an owner key the executor sends the mandate that the owner signed', async () => {
  const port = new ViemChainPort({
    chainId: 31337, rpcUrl: 'http://127.0.0.1:9', vault: address(1), oracle: address(2), lending: address(3), swap: address(4),
    owner: address(5), executor: EXECUTOR, tokens: [], tokenDecimals: {}, reserveToken: address(6),
    executorSigner: { kind: 'privateKey', value: EXECUTOR_KEY },
  });
  const send = vi.spyOn(port.executorWallet, 'writeContract').mockResolvedValue(HASH);
  vi.spyOn(port.publicClient, 'waitForTransactionReceipt').mockResolvedValue({ status: 'success', blockNumber: 1n, gasUsed: 1n });
  const result = await port.setMandateWithSig({ id: 1n }, 99n, '0x12');
  expect(result).toMatchObject({ status: 'mined', txHash: HASH });
  expect(send.mock.calls[0][0]).toMatchObject({ functionName: 'setMandateWithSig', args: [{ id: 1n }, 99n, '0x12'], account: { address: EXECUTOR } });
  await expect(port.demoSetPrice(address(6), 1n)).rejects.toThrow(/owner/i); // everything else still needs the owner
});

test('a market reset opens a paused vault last, so nothing can be spent while the market is half repaired', async () => {
  const port = new ViemChainPort({
    chainId: 31337, rpcUrl: 'http://127.0.0.1:9', vault: address(1), oracle: address(2), lending: address(3), swap: address(4),
    owner: EXECUTOR, executor: EXECUTOR, tokens: [], tokenDecimals: {}, reserveToken: address(6),
    executorSigner: { kind: 'privateKey', value: EXECUTOR_KEY }, ownerSigner: { kind: 'privateKey', value: EXECUTOR_KEY },
  });
  const send = vi.spyOn(port.ownerWallet, 'writeContract').mockResolvedValue(HASH);
  vi.spyOn(port.publicClient, 'waitForTransactionReceipt').mockResolvedValue({ status: 'success', blockNumber: 1n, gasUsed: 1n });
  vi.spyOn(port, 'getVault').mockResolvedValue({ paused: true });
  vi.spyOn(port.publicClient, 'getTransactionCount').mockResolvedValue(0);
  vi.spyOn(port.publicClient, 'readContract').mockImplementation(async ({ functionName }) => (
    functionName === 'pools' ? [0, 0, 0, 0, 0, true] : functionName === 'broken' ? true : 0n));
  await port.demoResetMarket({
    positions: [{ poolId: 0, collateral: 1n, debt: 1n }], prices: [{ token: address(7), priceUsd8: 1n }], reserve: { token: address(6), amount: 5n },
  });
  expect(send.mock.calls.map(([call]) => call.functionName)).toEqual([
    'setPoolPaused', 'setPoolPaused', 'setBroken', 'seedPosition', 'setPrice', 'mint', 'unpause',
  ]);
});

describe('a pause while the unpause of a reset has no known result', () => {
  const OWNER_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
  const UNPAUSE = `0x${'44'.repeat(32)}`;

  /** The owner's unpause has nonce 7 and no receipt, or its hash never came back. */
  async function afterLostUnpause(lost: 'receipt' | 'hash') {
    const port = new ViemChainPort({
      chainId: 31337, rpcUrl: 'http://127.0.0.1:9', vault: address(1), oracle: address(2), lending: address(3), swap: address(4),
      owner: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', executor: EXECUTOR, tokens: [], tokenDecimals: {}, reserveToken: address(6),
      executorSigner: { kind: 'privateKey', value: EXECUTOR_KEY }, ownerSigner: { kind: 'privateKey', value: OWNER_KEY },
    });
    const chain = { ownerNonce: 7, paused: true };
    vi.spyOn(port.ownerWallet, 'writeContract').mockImplementation(async () => {
      if (lost === 'hash') throw new Error('connection lost');
      return UNPAUSE;
    });
    const pause = vi.spyOn(port.executorWallet, 'writeContract').mockResolvedValue(HASH);
    vi.spyOn(port.publicClient, 'waitForTransactionReceipt').mockImplementation(async ({ hash }) => {
      if (hash === UNPAUSE) throw new Error('timeout');
      return { status: 'success', blockNumber: 1n, gasUsed: 1n };
    });
    vi.spyOn(port.publicClient, 'getTransactionCount').mockImplementation(async () => chain.ownerNonce);
    vi.spyOn(port.publicClient, 'readContract').mockImplementation(async ({ functionName }) => (functionName === 'pools' ? [] : 0n));
    const getVault = vi.spyOn(port, 'getVault').mockImplementation(async () => ({ paused: chain.paused }));
    await expect(port.demoResetMarket({ positions: [], prices: [], reserve: { token: address(6), amount: 0n } })).rejects.toThrow();
    return { port, chain, pause, getVault };
  }

  test.each(['receipt', 'hash'] as const)('without the %s: the pause is sent, but never reported as success', async (lost) => {
    const { port, pause } = await afterLostUnpause(lost);
    await expect(port.pause()).rejects.toBeInstanceOf(PauseUnknownError);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(await port.unpausePending()).toBe(true); // so nobody hears "already paused"
  });

  test('the unpause arrives while the first pause is on its way: pause again, and only then success', async () => {
    const { port, chain, pause } = await afterLostUnpause('receipt');
    pause.mockImplementationOnce(async () => { chain.ownerNonce = 8; return HASH; });
    expect(await port.pause()).toBe(HASH);
    expect(pause).toHaveBeenCalledTimes(2);
    expect(await port.unpausePending()).toBe(false);
  });

  test('the vault is open after the last pause, or cannot be read: not a success', async () => {
    for (const broken of [async () => ({ paused: false }), async () => { throw new Error('down'); }]) {
      const { port, chain, getVault } = await afterLostUnpause('receipt');
      chain.ownerNonce = 8;
      getVault.mockImplementation(broken);
      await expect(port.pause()).rejects.toBeInstanceOf(PauseUnknownError);
    }
  });

  test('the nonce cannot be read: not a success', async () => {
    const { port } = await afterLostUnpause('receipt');
    vi.spyOn(port.publicClient, 'getTransactionCount').mockRejectedValue(new Error('down'));
    await expect(port.pause()).rejects.toBeInstanceOf(PauseUnknownError);
  });
});
