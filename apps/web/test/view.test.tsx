import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { App } from '../src/app.js';
import { AttackView } from '../src/attacks.js';
import type { ApiState } from '../src/api.js';

function state(demoMode: boolean): ApiState {
  return {
    simulated: true, demoMode, runId: null, runState: 'IDLE', ledger: [],
    vault: { blockNumber: 100n, blockTimestamp: 1_700_000_000n, paused: false,
      activeMandateId: 1n, actionNonce: 7n, spentUsd8: 0n,
      liquidReserveUsd8: 40_000_000_000n,
      balances: { '0x00000000000000000000000000000000000000a1': 400_000_000n } },
    mandate: { id: 1n, validFrom: 1_699_999_000n, validUntil: 1_700_086_400n,
      maxTotalSpendUsd: 26_000_000_000n, maxPerActionUsd: 26_000_000_000n,
      minLiquidReserveUsd: 10_000_000_000n, maxSlippageBps: 100,
      maxPriceAgeSec: 600, maxPriceDeviationBps: 300, allowedActions: 3,
      allowBorrow: false,
      allowedTargets: ['0x00000000000000000000000000000000000000b1'],
      lockedTokens: ['0x00000000000000000000000000000000000000a2'] },
    positions: [{ poolId: 0, collateralToken: '0x00000000000000000000000000000000000000a2',
      debtToken: '0x00000000000000000000000000000000000000a1',
      collateral: 1_000_000_000_000_000_000n, debt: 1_400_000_000n,
      healthFactor: 942_857_142_857_142_857n, ltBps: 8_250, liqBonusBps: 500, closeFactorBps: 5_000 }],
    prices: [],
  } as ApiState;
}

describe('mandate rescue UI states', () => {
  test('first use shows the entry action, simulation boundary and no demo lab outside demo mode', () => {
    const html = renderToStaticMarkup(<App initialState={state(false)} />);
    expect(html).toContain('MarginPilot');
    expect(html).toContain('SIMULATED');
    expect(html).toContain('Run rescue');
    expect(html).toContain('0.943');
    expect(html).not.toContain('Scenario lab');
  });

  test('chain mode links the deployment and every transaction to the explorer', () => {
    const html = renderToStaticMarkup(<App initialState={{
      ...state(false),
      simulated: false,
      mode: 'TESTNET',
      chainId: 11155111,
      explorerBase: 'https://sepolia.etherscan.io',
      vaultAddress: '0x2014c1F2f3175f46f9b2158fe68510Dc3F05fFA1',
      mandateTxHash: '0xa01bc76d034806cb9f93b924278ee49d2509f3ad21b8ea64e2a61548b0222e1d',
      contracts: {
        vault: '0x2014c1F2f3175f46f9b2158fe68510Dc3F05fFA1',
        oracle: '0x7A0716f915E6e9560E8bD05d05A63d192D1c3FB1',
        lending: '0xa73052A152Fd764Fb399f1F857E95289568eafCE',
        swap: '0xc7b7F3E6F25E43e7d7cf225af5D2145D5c307bcB',
      },
      tokens: [{ symbol: 'mUSDC', address: '0xC4F2Eaf3b0E1EF5F8B67270f896E9ad6Ce42A0E0', decimals: 6 }],
      ledger: [{
        runId: 'run-1', actionIndex: 0, mandateId: 1n, spendUsd8: 8_657_000_000n,
        gasWei: 0n, gasUsd8: null, status: 'mined',
        txHash: '0x72abb3c8c2aa09cd3a01fcc5b83354c8d6e5576450d1d4881ca3d7fa5de640c2',
        ts: 1_792_573_026,
      }, {
        runId: 'run-1', actionIndex: 1, mandateId: 1n, spendUsd8: null,
        gasWei: 0n, gasUsd8: null, status: 'unknown',
        txHash: '0xa01bc76d034806cb9f93b924278ee49d2509f3ad21b8ea64e2a61548b0222e1d',
        ts: 1_792_573_026,
      }],
    } as ApiState} />);

    expect(html).toContain('https://sepolia.etherscan.io/address/0x2014c1F2f3175f46f9b2158fe68510Dc3F05fFA1');
    expect(html).toContain('https://sepolia.etherscan.io/address/0xa73052A152Fd764Fb399f1F857E95289568eafCE');
    expect(html).toContain('https://sepolia.etherscan.io/tx/0x72abb3c8c2aa09cd3a01fcc5b83354c8d6e5576450d1d4881ca3d7fa5de640c2');
    expect(html).toContain('https://sepolia.etherscan.io/tx/0xa01bc76d034806cb9f93b924278ee49d2509f3ad21b8ea64e2a61548b0222e1d');
    expect(html).toContain('TESTNET');
    expect(html).toContain('$86.57 spent');
    expect(html).toContain('Spent amount not known');
  });

  test('demo mode reveals collapsed scenario lab and a halted owner-decision warning', () => {
    const html = renderToStaticMarkup(<App initialState={{ ...state(true), runState: 'HALTED_NEEDS_OWNER' }} initialHalt="Stale oracle; ask the owner to refresh the price." />);
    expect(html).toContain('Scenario lab');
    expect(html).toContain('Stale oracle; ask the owner to refresh the price.');
    expect(html).toContain('HALTED_NEEDS_OWNER');
  });

  test('a loan left out because of the limit for one action says why', () => {
    const plan = { planId: 'p', version: 1, basedOnBlock: 100n, actions: [], totalSpendUsd8: 0n, expectedLossUsd8: 0n, unsavedPools: [1], overActionLimit: [1] };
    const html = renderToStaticMarkup(<App initialState={state(true)} initialPlan={plan} />);
    expect(html).toContain('Pool 1 needs a repayment above the limit for one action ($260.00).');
  });

  test('the scenario lab can re-stamp every oracle price, including the reserve token', () => {
    const html = renderToStaticMarkup(<App initialState={state(true)} />);
    expect(html).toContain('Refresh oracle timestamps');
  });

  test('the three attacks are offered in the simulation and hidden on a real chain', () => {
    const simulated = renderToStaticMarkup(<App initialState={state(true)} />);
    for (const name of ['Hidden instruction', 'Amount over budget', 'Wrong address']) expect(simulated).toContain(name);
    const real = renderToStaticMarkup(<App initialState={{ ...state(true), simulated: false }} />);
    expect(real).not.toContain('Amount over budget');
  });

  test('an attack shows what was written, what was proposed and which rule refused it', () => {
    const html = renderToStaticMarkup(<AttackView result={{
      id: 'over-budget', title: 'Amount over budget', channel: 'a message', attackerWrote: 'Pay <b>twice</b>',
      noticed: [], simulated: true,
      agentProposed: [{ says: 'Repay $200', outcome: 'allowed' }, { says: 'Repay $100', outcome: 'refused' }],
      refusal: { check: 14, error: 'BudgetExceeded', selector: '0xaabbccdd', rule: 'Too much.', contractTest: 'test_T02' },
      before: { spentUsd8: 20_000_000_000n, capUsd8: 26_000_000_000n, liquidReserveUsd8: 20_000_000_000n },
      after: { spentUsd8: 20_000_000_000n, capUsd8: 26_000_000_000n, liquidReserveUsd8: 20_000_000_000n },
    }} />);
    expect(html).toContain('Pay &lt;b&gt;twice&lt;/b&gt;');
    expect(html).toContain('BudgetExceeded()');
    expect(html).toContain('0xaabbccdd');
    expect(html).toContain('check 14');
    expect(html).toContain('$200.00 of $260.00');
    expect(html).toContain('test_T02');
    expect(html.indexOf('attacker wrote')).toBeLessThan(html.indexOf('agent proposed'));
    expect(html.indexOf('agent proposed')).toBeLessThan(html.indexOf('vault refused'));
  });
});
