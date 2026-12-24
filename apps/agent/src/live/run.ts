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
/** A provider that obeys a 16 token limit stops long before 200. */
const CHECK_QUESTION = 'Count from 1 to 200, separated by commas.';
const CHECK_OUTPUT_TOKENS = 16;
const CHECK_TEXT_LENGTH = 160;
/** A token is about 4 characters of English, so 8 stops only an answer that is clearly too long. */
const MAX_CHARS_PER_TOKEN = 8;
const LIMIT_IGNORED = `the provider ignores the output limit, so the cost limit of $${COST_CAP_USD} cannot be kept`;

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
  temperature?: number | null;
  usage?: LlmUsage;
  purpose?: 'output-limit-check';
  /** Only on the test question, which has neither the rescue prompt nor the tools. */
  system?: string;
  maxOutputTokens?: number;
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

/**
 * Records every call, refuses a call whose worst case could cross the cost cap, and stops at the first
 * answer longer than allowed. A test question goes first, because a provider may ignore the limit.
 */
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
    if (this.calls.length === 0) {
      const messages = [{ role: 'user' as const, content: CHECK_QUESTION }];
      await this.send({ system: 'Answer the question.', messages }, CHECK_OUTPUT_TOKENS, messages, 'output-limit-check');
    }
    this.systemPrompt = request.system;
    const newMessages = request.messages.slice(this.seen).map(readable);
    this.seen = request.messages.length;
    return this.send(request, MAX_OUTPUT_TOKENS, newMessages);
  }

  private async send<T>(
    request: LlmRequest<T>,
    maxOutputTokens: number,
    newMessages: unknown[],
    purpose?: RecordedCall['purpose'],
  ): Promise<LlmResponse<T>> {
    // A token is never shorter than one byte, so the byte count is a safe upper limit.
    const bytes = Buffer.byteLength(JSON.stringify([request.system, request.messages, request.tools]));
    const worstCase = this.price(bytes + OVERHEAD_TOKENS, maxOutputTokens);
    if (this.costUsd + worstCase > COST_CAP_USD) {
      throw new Error(`cost cap: $${this.costUsd.toFixed(4)} spent, and the next call could cross $${COST_CAP_USD}`);
    }
    const call: RecordedCall = {
      newMessages, costUsd: worstCase, ...(purpose ? { purpose, system: request.system, maxOutputTokens } : {}),
    };
    this.calls.push(call);
    try {
      const response = await this.options.llm.complete({ ...request, maxOutputTokens });
      const { inputTokens, outputTokens, totalTokens } = response.usage;
      // A missing count means that part of the cost is unknown: charge it at its worst case.
      const input = inputTokens > 0 ? inputTokens : bytes + OVERHEAD_TOKENS;
      // Some endpoints count hidden reasoning tokens only in the total.
      const output = Math.max(outputTokens > 0 ? outputTokens : maxOutputTokens, totalTokens - input);
      call.costUsd = this.price(input, output);
      Object.assign(call, {
        text: response.text, toolCalls: response.toolCalls, modelReported: response.model,
        temperature: response.temperature, usage: response.usage,
      });
      const tooLong = purpose
        ? response.text.length > CHECK_TEXT_LENGTH
        : !(outputTokens > 0) && response.text.length + JSON.stringify(response.toolCalls.map((c) => c.arguments)).length
          > maxOutputTokens * MAX_CHARS_PER_TOKEN;
      if (output > maxOutputTokens || tooLong) {
        throw new Error(LIMIT_IGNORED);
      }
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
      spentUsd8: run.report.spentUsd8?.toString() ?? null,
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
