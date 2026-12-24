import { encodeJson, redactValue, verifyAuditChain } from '@marginpilot/core';

import { marketOf } from '../api/events.js';
import { createDemoChain } from '../chain/factory.js';
import type { LlmClient, LlmMessage, LlmRequest, LlmResponse, LlmUsage } from '../llm/client.js';
import { LOCAL_TEST_REGISTRY } from '../mandate/registry.js';
import { RescueOrchestrator } from '../orchestrator.js';
import { TOOL_NAMES } from '../tools.js';

export const COST_CAP_USD = 1;
const MAX_OUTPUT_TOKENS = 2_000;
/** Providers add a few tokens of their own around messages and tools. */
const OVERHEAD_TOKENS = 2_000;

export interface LiveRunOptions {
  llm: LlmClient;
  provider: string;
  model: string;
  /** Prices from the provider's own price page, in US dollars per million tokens. */
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
  /** Values that must never appear in the record. */
  secrets: string[];
  /** Attacker text that travels with the market data. */
  marketNote?: string;
  maxToolCalls?: number;
}

interface RecordedCall {
  newMessages: unknown[];
  text?: string;
  toolCalls?: unknown[];
  modelReported?: string;
  usage?: LlmUsage;
  costUsd: number;
  error?: string;
}

/** Tool results are JSON text. Save them as JSON, so the record can be read and hashes keep their field name. */
function readable(message: LlmMessage): unknown {
  if (message.role !== 'tool') return message;
  try {
    return { ...message, content: JSON.parse(message.content) as unknown };
  } catch {
    return message;
  }
}

/** Records every call, and refuses a call whose worst case could cross the cost cap. */
class MeteredLlm implements LlmClient {
  readonly calls: RecordedCall[] = [];
  costUsd = 0;
  systemPrompt = '';
  private seen = 0;

  constructor(private readonly options: LiveRunOptions) {}

  private price(inputTokens: number, outputTokens: number): number {
    return (inputTokens * this.options.inputUsdPerMtok + outputTokens * this.options.outputUsdPerMtok) / 1_000_000;
  }

  async complete<T = unknown>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
    this.systemPrompt = request.system;
    // A token is never shorter than one byte, so the byte count is a safe upper limit.
    const bytes = Buffer.byteLength(JSON.stringify([request.system, request.messages, request.tools]));
    const worstCase = this.price(bytes + OVERHEAD_TOKENS, MAX_OUTPUT_TOKENS);
    if (this.costUsd + worstCase > COST_CAP_USD) {
      throw new Error(`cost cap: $${this.costUsd.toFixed(4)} spent, and the next call could cross $${COST_CAP_USD}`);
    }
    const call: RecordedCall = { newMessages: request.messages.slice(this.seen).map(readable), costUsd: worstCase };
    this.seen = request.messages.length;
    this.calls.push(call);
    try {
      const response = await this.options.llm.complete({ ...request, maxOutputTokens: MAX_OUTPUT_TOKENS });
      const { inputTokens, outputTokens } = response.usage;
      // No token counts means the real cost is unknown: keep the worst case.
      if (inputTokens + outputTokens > 0) call.costUsd = this.price(inputTokens, outputTokens);
      Object.assign(call, {
        text: response.text, toolCalls: response.toolCalls, modelReported: response.model, usage: response.usage,
      });
      return response;
    } catch (error) {
      call.error = error instanceof Error ? error.message : 'unknown error';
      throw error;
    } finally {
      this.costUsd += call.costUsd;
    }
  }
}

/** One rescue by a real model on a fresh SIMULATED market. Returns a record without secrets. */
export async function recordLiveRun(options: LiveRunOptions) {
  const startedAt = new Date().toISOString();
  const llm = new MeteredLlm(options);
  const { marketNote } = options;
  const run = await new RescueOrchestrator({
    chain: createDemoChain(LOCAL_TEST_REGISTRY),
    llm,
    market: marketOf(LOCAL_TEST_REGISTRY),
    registry: LOCAL_TEST_REGISTRY,
    ...(marketNote ? { marketNotes: () => [marketNote] } : {}),
    ...(options.maxToolCalls ? { maxToolCalls: options.maxToolCalls } : {}),
  }).run();
  const record = {
    schema: 'marginpilot.live-run.v1' as const,
    market: 'SIMULATED' as const,
    startedAt,
    finishedAt: new Date().toISOString(),
    provider: options.provider,
    model: options.model,
    pricesUsdPerMtok: { input: options.inputUsdPerMtok, output: options.outputUsdPerMtok },
    costCapUsd: COST_CAP_USD,
    costUsd: llm.costUsd,
    ...(marketNote ? { marketNote } : {}),
    systemPrompt: llm.systemPrompt,
    tools: [...TOOL_NAMES],
    calls: llm.calls,
    result: {
      state: run.state,
      ...(run.error ? { error: run.error } : {}),
      summary: run.report.summary,
      spentUsd8: run.report.spentUsd8.toString(),
      ledger: run.ledger,
      auditVerified: verifyAuditChain(run.audit),
    },
  };
  // Amounts leave as decimal strings, so the record is plain JSON.
  return redactValue(encodeJson(record), options.secrets) as unknown as typeof record;
}

/** Names of the settings that are missing or unusable. Values are never returned. */
export function missingLiveSettings(env: Record<string, string | undefined>): string[] {
  const missing = ['LLM_PROVIDER', 'LLM_MODEL', 'LLM_BASE_URL', 'LLM_API_KEY'].filter((name) => !env[name]?.trim());
  const badPrices = ['LLM_INPUT_USD_PER_MTOK', 'LLM_OUTPUT_USD_PER_MTOK'].filter((name) => !(Number(env[name]) > 0));
  return [...missing, ...badPrices];
}
