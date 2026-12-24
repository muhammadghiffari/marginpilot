import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AddressSchema,
  MandateDraftSchema,
  MandateSchema,
  encodeJson,
  verifyAuditChain,
} from '@marginpilot/core';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';

import { ATTACK_IDS, runAttack } from '../demo/attacks.js';
import { DemoRuntime, DemoSignerNotConfiguredError } from '../demo/runtime.js';
import { ChainTransactionError, PauseUnknownError, OwnerSignerNotConfiguredError } from '../chain/viem-port.js';
import { DraftHasClarificationsError, MandateCompileError, MAX_COMPILE_TEXT, MAX_INSTRUCTION_TEXT } from '../mandate/compile.js';
import {
  AgentRuntime,
  InvalidOwnerSignatureError,
  MandateDraftMismatchError,
  MandateIdChangedError,
  MandateNotInstalledError,
  OwnerSignerMismatchError,
  DemoEnvelopeViolationError,
  MandateTxUnknownError,
  ResetNotSupportedError,
} from '../runtime.js';
import { addressKey, Cooldown, SECURITY_HEADERS, originAllowed } from './guards.js';
import { RunStore, formatSse } from './events.js';
import { TooManyVisitorsError, VisitorStore, type Visitor, type VisitorOptions } from './visitors.js';

const CompileBody = z
  .object({
    text: z.string().min(1).max(MAX_INSTRUCTION_TEXT),
    answers: z
      .array(z.object({ question: z.string().min(1).max(8_000), answer: z.string().max(500) }).strict())
      .max(200)
      .default([]),
  })
  .strict()
  .refine(
    ({ text, answers }) => answers.reduce((sum, entry) => sum + entry.question.length + entry.answer.length, text.length) <= MAX_COMPILE_TEXT,
    { message: 'text and answers are too long together', path: ['answers'] },
  );
const Uint256String = z
  .union([z.string().regex(/^(0|[1-9]\d*)$/), z.number().int().nonnegative()])
  .transform(String)
  .transform(BigInt)
  .refine((value) => value <= (1n << 256n) - 1n, 'must fit uint256');
const ConfirmBody = z
  .object({
    draft: MandateDraftSchema,
    ownerMode: z.enum(['demo', 'wallet']),
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/).optional(),
    /** Wallet mode: the exact mandate returned by /api/mandate/prepare. */
    mandate: MandateSchema.optional(),
    deadline: Uint256String.optional(),
  })
  .strict();
const PrepareBody = z.object({ draft: MandateDraftSchema }).strict();
const RunBody = z.object({ autoExecute: z.boolean() }).strict();
const RunParams = z.object({ id: z.string().min(1).max(120) }).strict();
const AuditQuery = z.object({ run: z.string().min(1).max(120).optional() }).strict();
/** A price of 0 or a huge number breaks the arithmetic of the test contracts, and then no state can be read. */
const MIN_PRICE_USD8 = 1_000_000n; // 1 cent
const MAX_PRICE_USD8 = 1_000_000n * 100_000_000n;
const MAX_UPDATED_AT = 100_000_000_000n; // the year 5138
const ShockBody = z
  .object({
    token: AddressSchema,
    priceUsd8: Uint256String.refine((value) => value >= MIN_PRICE_USD8 && value <= MAX_PRICE_USD8, 'must be $0.01 to $1,000,000'),
    updatedAt: Uint256String.refine((value) => value <= MAX_UPDATED_AT, 'must be a time in seconds').optional(),
  })
  .strict();
const AttackBody = z.object({ id: z.enum(ATTACK_IDS) }).strict();
const InjectBody = z
  .object({
    kind: z.enum(['poolPause', 'swapBroken', 'stalePrice', 'poisonNote']),
    value: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
  })
  .strict();

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export class TokenBucket {
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly buckets = new Map<string, { tokens: number; updated: number }>();
  private sweepAt = 10_000;

  constructor(capacity: number, refillPerSecond: number) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
  }

  get size(): number {
    return this.buckets.size;
  }

  /** A full bucket says the same as no bucket. */
  private sweep(now: number): void {
    for (const [key, { tokens, updated }] of this.buckets) {
      if (tokens + ((now - updated) / 1_000) * this.refillPerSecond >= this.capacity) this.buckets.delete(key);
    }
    this.sweepAt = Math.max(10_000, this.buckets.size * 2);
  }

  take(key: string): boolean {
    const now = Date.now();
    if (this.buckets.size >= this.sweepAt) this.sweep(now);
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, updated: now };
    const elapsed = (now - bucket.updated) / 1_000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
    bucket.updated = now;
    if (bucket.tokens < 1) {
      this.buckets.set(key, bucket);
      return false;
    }
    bucket.tokens -= 1;
    this.buckets.set(key, bucket);
    return true;
  }
}

export interface BuildServerOptions {
  demoMode: boolean;
  /** One runtime for everybody. */
  runtime?: AgentRuntime;
  /** Public simulation: every browser gets its own market. Wins over `runtime`. */
  visitors?: VisitorOptions;
  staticDir?: string;
  demoOwnerPrivateKey?: string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSecond?: number;
  runLimitCapacity?: number;
  /** Default: a full capacity comes back in one hour. */
  runLimitRefillPerSecond?: number;
  /** Extra Origin values allowed to POST (same-host is always allowed). */
  allowedOrigins?: string[];
  /** Trust the proxy's headers: X-Forwarded-Proto, and Fly-Client-IP for limits. Only behind Fly.io. */
  trustProxy?: boolean;
  /** Shared (not per-IP) minimum spacing between runs / kill-switch uses / market resets. */
  runCooldownMs?: number;
  pauseCooldownMs?: number;
  resetCooldownMs?: number;
  /** Refuse runs when the executor holds less native balance than this (real chains only). */
  minExecutorBalanceWei?: bigint;
  /** Concurrent SSE connections: total and per IP. */
  sseMaxConnections?: number;
  sseMaxPerIp?: number;
  /**
   * With visitors, run and stream limits count per visitor. One address (an office, a jury on
   * one Wi-Fi) may use this many times as much.
   */
  addressFactor?: number;
  /** With visitors: new ones from one address at once. After that, one more every 10 seconds. */
  newVisitorCapacity?: number;
  /** How long a run may wait for approval. */
  approvalTimeoutMs?: number;
}

function sendJson(reply: FastifyReply, status: number, value: unknown): FastifyReply {
  return reply.code(status).type('application/json; charset=utf-8').send(JSON.stringify(encodeJson(value)));
}

/** One owner job at a time: they share a wallet, and a reset writes over what a run or a price change did. */
async function exclusive(
  visitor: Visitor, reply: FastifyReply, pause: (visitor: Visitor) => Promise<string>, work: () => Promise<() => FastifyReply>,
): Promise<FastifyReply> {
  if (visitor.job) return sendJson(reply, 409, { error: 'Busy' });
  visitor.pauseAfterJob = visitor.pausing !== undefined;
  const working = work();
  visitor.job = (async () => {
    try {
      await working.catch(() => undefined);
      if (!visitor.pauseAfterJob) return null;
      await visitor.pausing?.catch(() => undefined);
      return await pause(visitor);
    } finally {
      visitor.job = undefined;
    }
  })();
  await visitor.job;
  const answer = await working;
  // Outside the lock: awaiting a reply waits for the client, and a client can leave.
  return answer();
}

/** The owner wants the vault closed, but it may still open. */
async function mayOpen(visitor: Visitor): Promise<boolean> {
  return visitor.pauseUnknown === true || visitor.runtime.unpausePending();
}

function runActive(reply: FastifyReply, runs: RunStore): FastifyReply {
  const latest = runs.latest();
  return sendJson(reply, 409, { error: 'RunAlreadyActive', ...(latest ? { runId: latest.runId } : {}) });
}

function tooMany(reply: FastifyReply, error: string, retryAfterSeconds: number): FastifyReply {
  if (Number.isFinite(retryAfterSeconds)) reply.header('Retry-After', String(retryAfterSeconds));
  return sendJson(reply, 429, { error });
}

function zodMessage(error: z.ZodError): { error: string; fields: string[] } {
  return {
    error: 'InvalidRequest',
    fields: error.issues.map((issue) => issue.path.join('.') || 'body'),
  };
}

function isApi(url: string): boolean {
  return url.startsWith('/api/');
}

async function serveStatic(reply: FastifyReply, root: string, url: string): Promise<FastifyReply> {
  const raw = url.split('?')[0] ?? '/';
  let relative: string;
  try {
    relative = decodeURIComponent(raw);
  } catch {
    return sendJson(reply, 400, { error: 'BadPath' });
  }
  const normalized = relative === '/' ? '/index.html' : relative;
  const candidate = resolve(root, `.${normalized}`);
  const rootResolved = resolve(root);
  if (candidate !== rootResolved && !candidate.startsWith(`${rootResolved}${sep}`)) {
    return sendJson(reply, 403, { error: 'Forbidden' });
  }
  let path = candidate;
  try {
    const info = await stat(path);
    if (!info.isFile()) path = resolve(root, 'index.html');
  } catch {
    path = resolve(root, 'index.html');
  }
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error('not a file');
  } catch {
    return reply
      .code(404)
      .type('text/plain; charset=utf-8')
      .send('MarginPilot UI is not built yet. Run the web build (B-11).');
  }
  reply.type(CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
  return reply.send(createReadStream(path));
}

export async function buildServer(options: BuildServerOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: 65_536,
    requestTimeout: 30_000, // a body in tiny pieces that never ends must not stay in memory
    trustProxy: options.trustProxy ?? false,
    forceCloseConnections: true, // open event streams must not block a restart
  });
  const store = options.visitors ? new VisitorStore(options.visitors) : undefined;
  /** Facts about the deployment (mode, chain). With visitors, nobody uses this market. */
  const deployment =
    options.visitors?.create() ??
    options.runtime ??
    new DemoRuntime({
      demoOwnerPrivateKey: options.demoOwnerPrivateKey ?? process.env.DEMO_OWNER_PRIVATE_KEY,
    });
  const shared: Visitor = { runtime: deployment, runs: new RunStore() };
  const visitorOf = (request: FastifyRequest, reply: FastifyReply): Visitor => {
    if (!store) return shared;
    const { visitor, setCookie } = store.resolve(
      request.headers.cookie, request.protocol === 'https', () => newVisitors.take(ipOf(request)),
    );
    if (setCookie) reply.header('Set-Cookie', setCookie);
    return visitor;
  };
  // A visitor can write X-Forwarded-For; Fly's proxy alone sets Fly-Client-IP.
  const ipOf = (request: FastifyRequest): string => {
    const seenByProxy = request.headers['fly-client-ip'];
    return addressKey(options.trustProxy && typeof seenByProxy === 'string' ? seenByProxy : request.ip);
  };
  // Rate limits are always on: compile can cost an LLM call and run spends
  // executor gas. Demo mode uses the same buckets with the configured caps.
  const factor = store ? options.addressFactor ?? 10 : 1;
  const limiter = new TokenBucket((options.rateLimitCapacity ?? 120) * factor, (options.rateLimitRefillPerSecond ?? 2) * factor);
  const runCapacity = options.runLimitCapacity ?? 20;
  const runRefill = options.runLimitRefillPerSecond ?? (store ? 1 / 60 : runCapacity / 3_600); // a simulated run spends nothing
  const runLimiter = new TokenBucket(runCapacity * factor, runRefill * factor);
  const newVisitors = new TokenBucket(options.newVisitorCapacity ?? 100, 1 / 10);
  const ownLimits = new WeakMap<Visitor, { runs: TokenBucket; streams: number }>();
  const ownLimitsOf = (visitor: Visitor) => {
    let own = ownLimits.get(visitor);
    if (!own) ownLimits.set(visitor, own = { runs: new TokenBucket(runCapacity, runRefill), streams: 0 });
    return own;
  };
  const staticDir =
    options.staticDir ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../web/dist');

  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  const runCooldown = new Cooldown(options.runCooldownMs ?? 0);
  const pauseCooldown = new Cooldown(options.pauseCooldownMs ?? 0);
  const resetCooldown = new Cooldown(options.resetCooldownMs ?? 0);
  // Pausing a paused vault does no harm, so this never asks first.
  const pauseVault = async (visitor: Visitor): Promise<string> => {
    const txHash = await visitor.runtime.pause().catch((error: unknown) => { // resolves only after the transaction worked
      if (error instanceof PauseUnknownError) visitor.pauseUnknown = true;
      throw error;
    });
    visitor.pauseUnknown = false;
    pauseCooldown.mark();
    return txHash;
  };
  const sseTotalMax = options.sseMaxConnections ?? (store ? 500 : 100);
  const sseOwnMax = options.sseMaxPerIp ?? 5;
  const ssePerIpMax = sseOwnMax * factor;
  const sseByIp = new Map<string, number>();
  let sseTotal = 0;

  app.addHook('onSend', async (_request, reply, payload) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) reply.header(name, value);
    return payload;
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS') {
      const origin = request.headers.origin;
      if (!originAllowed(typeof origin === 'string' ? origin : undefined, request.headers.host, allowedOrigins)) {
        return sendJson(reply, 403, { error: 'OriginNotAllowed' });
      }
    }
    return undefined;
  });

  app.addHook('onRequest', async (request, reply) => {
    if (!limiter || !isApi(request.url)) return;
    if (!limiter.take(ipOf(request))) {
      reply.header('Retry-After', '1');
      return sendJson(reply, 429, { error: 'RateLimitExceeded' });
    }
    return undefined;
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) return sendJson(reply, 400, zodMessage(error));
    if (error instanceof TooManyVisitorsError) return tooMany(reply, 'TooManyVisitors', 10);
    if (error instanceof DraftHasClarificationsError) {
      return sendJson(reply, 409, { error: 'ClarificationsRequired', fields: error.fields });
    }
    if (error instanceof MandateCompileError) return sendJson(reply, 400, { error: 'MandateCompileError' });
    if (typeof (error as { statusCode?: unknown }).statusCode === 'number' && (error as { statusCode: number }).statusCode === 413) {
      return sendJson(reply, 413, { error: 'PayloadTooLarge' });
    }
    if (error instanceof ResetNotSupportedError) return sendJson(reply, 501, { error: 'ResetNotSupported' });
    if (error instanceof DemoEnvelopeViolationError) {
      return sendJson(reply, 400, { error: 'OutsideDemoEnvelope', violations: error.violations });
    }
    if (error instanceof DemoSignerNotConfiguredError) {
      return sendJson(reply, 503, { error: 'DemoSignerNotConfigured' });
    }
    if (error instanceof OwnerSignerMismatchError) {
      return sendJson(reply, 503, { error: 'OwnerSignerMismatch' });
    }
    if (error instanceof InvalidOwnerSignatureError) {
      const signatureError: InvalidOwnerSignatureError = error;
      return sendJson(reply, 400, {
        error: 'InvalidOwnerSignature',
        ...(signatureError.recovered ? { recovered: signatureError.recovered } : {}),
        ...(signatureError.expected ? { expected: signatureError.expected } : {}),
      });
    }
    if (error instanceof MandateDraftMismatchError) {
      return sendJson(reply, 400, { error: 'MandateDraftMismatch' });
    }
    if (error instanceof MandateIdChangedError) {
      return sendJson(reply, 409, { error: 'MandateIdChanged' });
    }
    if (error instanceof OwnerSignerNotConfiguredError) {
      return sendJson(reply, 503, { error: 'OwnerSignerNotConfigured' });
    }
    if (error instanceof PauseUnknownError) return sendJson(reply, 502, { error: 'PauseUnknown', txHash: error.txHash });
    if (error instanceof ChainTransactionError || error instanceof MandateTxUnknownError) {
      return sendJson(reply, 502, { error: 'ChainTransactionFailed', txHash: error.txHash });
    }
    if (error instanceof MandateNotInstalledError) {
      return sendJson(reply, 502, { error: 'MandateNotInstalled', status: error.status });
    }
    return sendJson(reply, 500, { error: 'InternalError' });
  });

  app.get('/api/health', async (_request, reply) =>
    sendJson(reply, 200, {
      ok: true,
      mode: deployment.chainLabel,
      simulated: deployment.simulated,
      chainId: deployment.registry.chainId,
      demoMode: options.demoMode,
    }),
  );

  app.post('/api/mandate/compile', async (request, reply) => {
    const { runtime } = visitorOf(request, reply);
    const body = CompileBody.parse(request.body);
    const draft = await runtime.compile(body.text, body.answers);
    return sendJson(reply, 200, draft);
  });

  app.post('/api/mandate/prepare', async (request, reply) => {
    const { runtime } = visitorOf(request, reply);
    const body = PrepareBody.parse(request.body);
    const prepared = await runtime.prepareWallet(body.draft);
    return sendJson(reply, 200, prepared);
  });

  app.post('/api/mandate/confirm', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime, runs } = visitor;
    const body = ConfirmBody.parse(request.body);
    if (body.ownerMode === 'wallet') {
      const { draft, signature, mandate, deadline } = body;
      if (!signature || !mandate || deadline === undefined) {
        return sendJson(reply, 400, { error: 'WalletPreparationRequired' });
      }
      if (runs.all().some((run) => run.active)) return runActive(reply, runs);
      return exclusive(visitor, reply, pauseVault, async () => {
        const confirmed = await runtime.confirmWithSignature(draft, signature as `0x${string}`, mandate, deadline);
        return () => sendJson(reply, 200, confirmed);
      });
    }
    if (!options.demoMode) return sendJson(reply, 404, { error: 'DemoModeDisabled' });
    if (runs.all().some((run) => run.active)) return runActive(reply, runs);
    return exclusive(visitor, reply, pauseVault, async () => {
      const confirmed = await runtime.confirm(body.draft);
      return () => sendJson(reply, 200, confirmed);
    });
  });

  app.post('/api/run', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime, runs } = visitor;
    const body = RunBody.parse(request.body);
    if (runs.all().some((run) => run.active)) return runActive(reply, runs);
    return exclusive(visitor, reply, pauseVault, async () => {
      if (await mayOpen(visitor)) return () => sendJson(reply, 409, { error: 'UnpausePending' });
      const waitMs = runCooldown.remainingMs();
      if (waitMs > 0) return () => tooMany(reply, 'RunCooldown', Math.ceil(waitMs / 1_000));
      if (!ownLimitsOf(visitor).runs.take('') || !runLimiter.take(ipOf(request))) {
        return () => tooMany(reply, 'RunRateLimitExceeded', Math.ceil(1 / runRefill));
      }
      if (options.minExecutorBalanceWei !== undefined) {
        const balance = await runtime.executorBalance();
        if (balance !== null && balance < options.minExecutorBalanceWei) {
          return () => sendJson(reply, 503, { error: 'ExecutorLowBalance' });
        }
      }
      runCooldown.mark();
      const runId = `run-${Date.now().toString(36)}-${runs.all().length + 1}`;
      const session = runs.create({
        runId,
        chain: runtime.chain,
        registry: runtime.registry,
        autoExecute: body.autoExecute,
        marketNotes: () => runtime.notes.map((note) => note.text),
        ...(options.approvalTimeoutMs === undefined ? {} : { approvalTimeoutMs: options.approvalTimeoutMs }),
      });
      if (body.autoExecute) void session.start();
      return () => sendJson(reply, 202, { runId, state: session.state });
    });
  });

  app.get('/api/run/:id/events', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const params = RunParams.parse(request.params);
    const session = visitor.runs.get(params.id);
    if (!session) return sendJson(reply, 404, { error: 'RunNotFound' });

    const own = ownLimitsOf(visitor);
    const perIp = sseByIp.get(ipOf(request)) ?? 0;
    if (sseTotal >= sseTotalMax || own.streams >= sseOwnMax || perIp >= ssePerIpMax) {
      return tooMany(reply, 'TooManyStreams', 5);
    }
    sseTotal += 1;
    own.streams += 1;
    sseByIp.set(ipOf(request), perIp + 1);
    reply.hijack();
    reply.raw.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    for (const event of session.events) reply.raw.write(formatSse(event));
    const unsubscribe = session.subscribe((event) => reply.raw.write(formatSse(event)));
    const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15_000);
    let released = false;
    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
      if (!released) {
        released = true;
        sseTotal -= 1;
        own.streams -= 1;
        const left = (sseByIp.get(ipOf(request)) ?? 1) - 1;
        if (left <= 0) sseByIp.delete(ipOf(request)); else sseByIp.set(ipOf(request), left);
      }
    };
    request.raw.on('close', cleanup);
    return reply;
  });

  app.post('/api/run/:id/approve', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const params = RunParams.parse(request.params);
    const session = visitor.runs.get(params.id);
    if (!session) return sendJson(reply, 404, { error: 'RunNotFound' });
    const refused = await mayOpen(visitor); // first: the state can change while this waits
    if (session.state !== 'AWAITING_APPROVAL') {
      return sendJson(reply, 409, { error: session.expired ? 'RunApprovalExpired' : 'RunNotAwaitingApproval', state: session.state });
    }
    if (refused) return sendJson(reply, 409, { error: 'UnpausePending' });
    void session.start();
    return sendJson(reply, 202, { runId: session.runId, state: session.state });
  });

  app.post('/api/vault/pause', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime } = visitor;
    const waitMs = pauseCooldown.remainingMs();
    if (visitor.job) visitor.pauseAfterJob = true;
    else if (waitMs > 0) {
      reply.header('Retry-After', String(Math.ceil(waitMs / 1_000)));
      return sendJson(reply, 429, { error: 'PauseCooldown' });
    }
    visitor.pausing ??= (async () => {
      // A chain that does not answer must not hold up the kill switch: then just send the pause.
      const paused = await Promise.race([
        runtime.isPaused().catch(() => false),
        new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 3_000).unref(); }),
      ]);
      return paused ? null : pauseVault(visitor);
    })().finally(() => { visitor.pausing = undefined; });
    // "Already paused" is only true when no job can open the vault again.
    const sent = await visitor.pausing.catch((error: unknown) => {
      if (visitor.job && error instanceof PauseUnknownError) return null; // the pause after the job decides
      throw error;
    });
    const txHash = sent ?? (await visitor.job) ?? null;
    if (txHash === null) {
      visitor.pauseUnknown = false;
      return sendJson(reply, 409, { error: 'AlreadyPaused' });
    }
    return sendJson(reply, 200, { txHash, paused: true });
  });

  app.get('/api/state', async (request, reply) => {
    const { runtime, runs } = visitorOf(request, reply);
    const state = await runtime.state();
    const latest = runs.latest();
    const chainId = runtime.registry.chainId;
    return sendJson(reply, 200, {
      ...state,
      ledger: latest?.result?.ledger ?? [],
      runId: latest?.runId ?? null,
      runState: latest?.state ?? 'IDLE',
      simulated: runtime.simulated,
      demoMode: options.demoMode,
      demoControls: runtime.allowDemoControls,
      canReset: store !== undefined || runtime.canReset,
      mode: runtime.chainLabel,
      chainId,
      vaultAddress: runtime.vaultAddress,
      nextMandateId: (runtime.chain.getNextMandateId
        ? await runtime.chain.getNextMandateId()
        : state.vault.activeMandateId + 1n
      ).toString(),
      owner: runtime.registry.owner ?? null,
      executor: runtime.registry.executor ?? null,
      explorerBase: runtime.explorerBase,
      contracts: {
        vault: runtime.vaultAddress,
        oracle: runtime.registry.targets.oracle,
        lending: runtime.registry.targets.lending,
        swap: runtime.registry.targets.swap,
      },
      tokens: [
        { symbol: 'mUSDC', address: runtime.registry.tokens.mUSDC, decimals: 6 },
        { symbol: 'mWETH', address: runtime.registry.tokens.mWETH, decimals: 18 },
        { symbol: 'mWSTETH', address: runtime.registry.tokens.mWSTETH, decimals: 18 },
      ],
    });
  });

  app.get('/api/audit', async (request, reply) => {
    const { runs } = visitorOf(request, reply);
    const query = AuditQuery.parse(request.query);
    const session = query.run ? runs.get(query.run) : runs.latest();
    if (!session) return sendJson(reply, 404, { error: 'RunNotFound' });
    const entries = session.audit;
    return sendJson(reply, 200, {
      runId: session.runId,
      entries,
      verified: verifyAuditChain(entries),
    });
  });

  app.post('/api/demo/shock', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime } = visitor;
    if (!options.demoMode) return sendJson(reply, 404, { error: 'DemoModeDisabled' });
    const body = ShockBody.parse(request.body);
    return exclusive(visitor, reply, pauseVault, async () => {
      const txHash = await runtime.shock(body.token, body.priceUsd8, body.updatedAt);
      return () => sendJson(reply, 200, { txHash, simulated: runtime.simulated });
    });
  });

  app.post('/api/demo/inject', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime } = visitor;
    if (!options.demoMode) return sendJson(reply, 404, { error: 'DemoModeDisabled' });
    const body = InjectBody.parse(request.body);
    return exclusive(visitor, reply, pauseVault, async () => {
      const result = await runtime.inject(body.kind, body.value);
      return () => sendJson(reply, 200, { ...(result as Record<string, unknown>), simulated: runtime.simulated });
    });
  });

  app.post('/api/demo/attack', async (request, reply) => {
    if (!options.demoMode || !deployment.simulated) return sendJson(reply, 404, { error: 'DemoModeDisabled' });
    const body = AttackBody.parse(request.body);
    return sendJson(reply, 200, { ...(await runAttack(body.id)), simulated: true });
  });

  app.post('/api/demo/reset', async (request, reply) => {
    const visitor = visitorOf(request, reply);
    const { runtime, runs } = visitor;
    if (!options.demoMode || !runtime.allowDemoControls) return sendJson(reply, 404, { error: 'DemoModeDisabled' });
    if (!store && !runtime.canReset) return sendJson(reply, 501, { error: 'ResetNotSupported' });
    if (runs.all().some((run) => run.active)) return runActive(reply, runs);
    const waitMs = resetCooldown.remainingMs();
    if (waitMs > 0) {
      reply.header('Retry-After', String(Math.ceil(waitMs / 1_000)));
      return sendJson(reply, 429, { error: 'ResetCooldown' });
    }
    return exclusive(visitor, reply, pauseVault, async () => {
      // The vault may run again, also after a failure, so the kill switch must work at once.
      const txHashes = store ? [] : await runtime.reset().finally(() => pauseCooldown.clear());
      if (store) {
        store.reset(visitor);
        pauseCooldown.clear();
      }
      visitor.pauseUnknown = false;
      resetCooldown.mark();
      return () => sendJson(reply, 200, { txHashes, simulated: runtime.simulated });
    });
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (request.method === 'GET' && !isApi(request.url)) {
      return serveStatic(reply, staticDir, request.url);
    }
    return sendJson(reply, 404, { error: 'NotFound' });
  });

  return app;
}
