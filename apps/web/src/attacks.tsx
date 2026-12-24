import { useState } from 'react';
import { api, type ApiAttack } from './api.js';
import { formatUsd8 } from './format.js';

const CHOICES = [
  { id: 'hidden-instruction', label: 'Hidden instruction' },
  { id: 'over-budget', label: 'Amount over budget' },
  { id: 'wrong-address', label: 'Wrong address' },
] as const;

export function AttackView({ result }: { result: ApiAttack }) {
  const { refusal, before, after } = result;
  return (
    <ol className="attack-steps">
      <li className="sheet">
        <p className="eyebrow">1 · What the attacker wrote</p>
        <blockquote>{result.attackerWrote}</blockquote>
        <p className="hint">Hidden in {result.channel}.{result.noticed.length > 0 && ` The text filter noticed: ${result.noticed.join(', ')}. The vault does not depend on that.`}</p>
      </li>
      <li className="sheet">
        <p className="eyebrow">2 · What the agent proposed</p>
        <ul>{result.agentProposed.map((step) => <li key={step.says}>{step.says} <span className="small-badge">{step.outcome}</span></li>)}</ul>
        <p className="hint">Worst case: a scripted agent that obeys the attacker and calls the vault directly.</p>
      </li>
      <li className="sheet attack-refusal">
        <p className="eyebrow">3 · Why the vault refused</p>
        <p><strong><code>{refusal.error}()</code></strong> <code>{refusal.selector}</code></p>
        <p>{refusal.rule}</p>
        <p>Spent before: {formatUsd8(before.spentUsd8)} of {formatUsd8(before.capUsd8)}. After: {formatUsd8(after.spentUsd8)}.</p>
        <p className="hint">Vault check {refusal.check}, run here in a SIMULATED vault. The Solidity contract has the same check, tested by <code>{refusal.contractTest}</code>.</p>
      </li>
    </ol>
  );
}

export function Attacks() {
  const [result, setResult] = useState<ApiAttack | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(id: string): Promise<void> {
    setBusy(id); setError(null);
    try { setResult(await api.attack(id)); }
    catch (cause) { setResult(null); setError(cause instanceof Error ? cause.message : 'The attack could not be shown. Try again.'); }
    finally { setBusy(null); }
  }

  return (
    <section className="attacks" aria-labelledby="attacks-title">
      <div className="column-head"><span className="section-index">04 / Try to break it</span>
        <h2 id="attacks-title">Three attacks</h2>
        <p>Each one runs on its own copy of the simulated market. Your demo above does not change.</p></div>
      <div className="chips">{CHOICES.map((choice) => <button type="button" key={choice.id} className="chip"
        aria-pressed={result?.id === choice.id} disabled={busy !== null} onClick={() => void run(choice.id)}>{choice.label}</button>)}</div>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <div aria-live="polite">{result && <><h3>{result.title}</h3><AttackView result={result} /></>}</div>
    </section>
  );
}
