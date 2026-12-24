import { randomUUID } from 'node:crypto';

import type { AgentRuntime } from '../runtime.js';
import { RunStore } from './events.js';

export interface VisitorOptions {
  /** Makes a clean SIMULATED market for a new visitor. */
  create: () => AgentRuntime;
  /** Visitors kept in memory. The one who was away longest goes first. */
  max?: number;
  idleMs?: number;
  now?: () => number;
}

export interface Visitor {
  runtime: AgentRuntime;
  runs: RunStore;
  /**
   * Run start, reset, price change or mandate in progress. It never holds back the kill switch.
   * Ends with the pause sent after the job, or null when nobody pressed.
   */
  job?: Promise<string | null>;
  /** A press ended without a known result: no run until a pause is confirmed or a reset works. */
  pauseUnknown?: boolean;
  /** The kill switch was pressed during the job: a reset opens the vault, so pause again after it. */
  pauseAfterJob?: boolean;
  /** A pause in progress; a second press waits for the same transaction. */
  pausing?: Promise<string | null>;
}

export class TooManyVisitorsError extends Error {}

const COOKIE = 'mp_visitor';

/** One private demo per browser, in memory only. After a restart everybody starts clean. */
export class VisitorStore {
  /** Ordered by last visit: the first entry was away longest. */
  private readonly visitors = new Map<string, Visitor & { seen: number }>();
  private readonly now: () => number;

  constructor(private readonly options: VisitorOptions) {
    this.now = options.now ?? Date.now;
  }

  /** The visitor of this cookie header, or a new one plus the cookie to set. */
  resolve(cookieHeader: string | undefined, secure: boolean, mayCreate: () => boolean): { visitor: Visitor; setCookie?: string } {
    const now = this.now();
    for (const [id, visitor] of this.visitors) {
      if (now - visitor.seen <= (this.options.idleMs ?? 30 * 60_000)) break;
      this.visitors.delete(id);
    }
    const id = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f-]{36})(?:;|$)`).exec(cookieHeader ?? '')?.[1];
    const known = id === undefined ? undefined : this.visitors.get(id);
    if (id !== undefined && known) {
      known.seen = now;
      this.visitors.delete(id);
      this.visitors.set(id, known);
      return { visitor: known };
    }
    if (!mayCreate()) throw new TooManyVisitorsError();
    while (this.visitors.size >= (this.options.max ?? 500)) {
      this.visitors.delete(this.visitors.keys().next().value as string);
    }
    // Never reuse an id the browser sent: the server alone chooses them.
    const newId = randomUUID();
    const visitor = { runtime: this.options.create(), runs: new RunStore(), seen: now };
    this.visitors.set(newId, visitor);
    return { visitor, setCookie: `${COOKIE}=${newId}; Path=/api; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}` };
  }

  reset(visitor: Visitor): void {
    visitor.runtime = this.options.create();
    visitor.runs = new RunStore();
  }
}
