import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { buildServer, TokenBucket, type BuildServerOptions } from '../src/api/server.js';
import { DemoRuntime } from '../src/demo/runtime.js';

const WETH = '0x00000000000000000000000000000000000000a2';
const DEMO_TEXT = "Protect my loans. Max $260. Don't touch my ETH. Keep $100 in reserve.";
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((app) => app.close())); });

async function publicDemo(options: Partial<BuildServerOptions> = {}): Promise<FastifyInstance> {
  const app = await buildServer({
    demoMode: true, visitors: { create: () => new DemoRuntime() }, rateLimitCapacity: 1_000, runLimitCapacity: 100, ...options,
  });
  apps.push(app);
  return app;
}

/** A browser: keeps the cookie the server gives it. */
class Browser {
  cookie = '';
  constructor(readonly app: FastifyInstance, readonly headers: Record<string, string> = {}) {}
  async send(method: 'GET' | 'POST', url: string, payload?: object) {
    const response = await this.app.inject({
      method, url, headers: { ...this.headers, ...(this.cookie ? { cookie: this.cookie } : {}) }, ...(payload ? { payload } : {}),
    });
    const set = response.headers['set-cookie'];
    if (typeof set === 'string') this.cookie = set.split(';')[0] ?? '';
    return response;
  }
  async state() {
    return (await this.send('GET', '/api/state')).json<{
      runId: string | null; runState: string; canReset: boolean; prices: { token: string; priceUsd8: string }[];
      vault: { paused: boolean; spentUsd8: string }; mandate: { id: string };
    }>();
  }
  async wethPrice() { return (await this.state()).prices.find((price) => price.token === WETH)?.priceUsd8; }
  async runToEnd(): Promise<string> {
    const started = await this.send('POST', '/api/run', { autoExecute: true });
    expect(started.statusCode).toBe(202);
    for (let i = 0; i < 100; i += 1) {
      if (/COMPLETED|HALTED|ABORTED/.test((await this.state()).runState)) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    return started.json<{ runId: string }>().runId;
  }
}

describe('public simulation: each visitor has their own demo', () => {
  test('two visitors at once do not mix', async () => {
    const app = await publicDemo();
    const [ana, budi] = [new Browser(app), new Browser(app)];
    const start = await ana.wethPrice();
    await budi.state();
    await ana.send('POST', '/api/demo/shock', { token: WETH, priceUsd8: '100000000000' });
    expect(await ana.wethPrice()).toBe('100000000000');
    expect(await budi.wethPrice()).toBe(start);

    const runId = await budi.runToEnd();
    expect((await budi.state()).runId).toBe(runId);
    expect((await budi.state()).vault.spentUsd8).not.toBe('0');
    expect(await ana.state()).toMatchObject({ runId: null, runState: 'IDLE', vault: { spentUsd8: '0' } });
    expect((await ana.send('GET', `/api/run/${runId}/events`)).statusCode).toBe(404);
    expect((await ana.send('GET', `/api/audit?run=${runId}`)).statusCode).toBe(404);
  });

  test('a cookie from before a restart gets a clean state, not an error', async () => {
    const before = new Browser(await publicDemo());
    const runId = await before.runToEnd();
    const after = new Browser(await publicDemo());
    after.cookie = before.cookie;
    expect((await after.send('GET', `/api/run/${runId}/events`)).statusCode).toBe(404);
    expect(await after.state()).toMatchObject({ runId: null, runState: 'IDLE', vault: { spentUsd8: '0' } });
    expect(after.cookie).not.toBe(before.cookie);
    await after.runToEnd();
  });

  test('the cookie is unreadable by scripts, same-site, and Secure behind https', async () => {
    const app = await publicDemo({ trustProxy: true });
    const plain = String((await app.inject('/api/state')).headers['set-cookie']);
    expect(plain).toMatch(/^mp_visitor=[0-9a-f-]{36}; Path=\/api; HttpOnly; SameSite=Strict$/);
    const secure = await app.inject({ url: '/api/state', headers: { 'x-forwarded-proto': 'https' } });
    expect(String(secure.headers['set-cookie'])).toContain('; Secure');
    expect((await app.inject('/api/health')).headers['set-cookie']).toBeUndefined();
  });

  test('memory is bounded: the visitor who was away longest goes first, and idle ones expire', async () => {
    let now = 0;
    const app = await publicDemo({ visitors: { create: () => new DemoRuntime(), max: 2, idleMs: 1_000, now: () => now } });
    const [a, b, c] = [new Browser(app), new Browser(app), new Browser(app)];
    for (const visitor of [a, b]) await visitor.send('POST', '/api/vault/pause');
    now = 1;
    expect((await a.state()).vault.paused).toBe(true); // a was seen last
    await c.state();
    expect((await a.state()).vault.paused).toBe(true);
    expect((await b.state()).vault.paused).toBe(false);
    now = 5_000;
    const old = a.cookie;
    expect((await a.state()).vault.paused).toBe(false);
    expect(a.cookie).not.toBe(old);
  });

  test('a mandate can be signed with no key on the server', async () => {
    const visitor = new Browser(await publicDemo());
    const draft = (await visitor.send('POST', '/api/mandate/compile', { text: DEMO_TEXT })).json<object>();
    const confirmed = await visitor.send('POST', '/api/mandate/confirm', { draft, ownerMode: 'demo' });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toMatchObject({ simulated: true });
    expect((await visitor.state()).mandate.id).toBe('2');
  });

  test('reset gives this visitor a clean market, also after a pause', async () => {
    const app = await publicDemo();
    const [visitor, other] = [new Browser(app), new Browser(app)];
    await visitor.runToEnd();
    for (const one of [visitor, other]) await one.send('POST', '/api/vault/pause');
    expect((await visitor.state()).canReset).toBe(true);
    expect((await visitor.send('POST', '/api/demo/reset')).statusCode).toBe(200);
    expect(await visitor.state()).toMatchObject({ runId: null, vault: { paused: false, spentUsd8: '0' } });
    expect((await other.state()).vault.paused).toBe(true);
  });

  test('behind the proxy, limits use the address the proxy saw, not one the visitor wrote', async () => {
    const app = await publicDemo({ trustProxy: true, addressFactor: 1, rateLimitCapacity: 1, rateLimitRefillPerSecond: 0 });
    const ask = async (client: string, forged: string) => (await app.inject({
      url: '/api/state', headers: { 'fly-client-ip': client, 'x-forwarded-for': `${forged}, ${client}, 198.51.100.1` },
    })).statusCode;
    expect(await ask('203.0.113.5', '1.1.1.1')).toBe(200);
    expect(await ask('203.0.113.5', '2.2.2.2')).toBe(429);
    expect(await ask('203.0.113.6', '1.1.1.1')).toBe(200);
  });
});

describe('IPv6', () => {
  test('all addresses of one connection (the first 64 bits) share one limit', async () => {
    const app = await publicDemo({ trustProxy: true, addressFactor: 1, rateLimitCapacity: 1, rateLimitRefillPerSecond: 0 });
    const ask = async (client: string) => (await app.inject({ url: '/api/state', headers: { 'fly-client-ip': client } })).statusCode;
    expect(await ask('2001:db8:1:2::1')).toBe(200);
    expect(await ask('2001:0DB8:1:2:aaaa:bbbb:cccc:dddd')).toBe(429);
    expect(await ask('2001:db8:1:3::1')).toBe(200);
    expect(await ask('2001:db8::1')).toBe(200);
    expect(await ask('2001:db8:0:0:5::1')).toBe(429);
    expect(await ask('::ffff:203.0.113.5')).toBe(200);
    expect(await ask('203.0.113.5')).toBe(429);
    expect(await ask('::ffff:203.0.113.6')).toBe(200);
  });

  test('the list of addresses forgets those with a full limit', () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const bucket = new TokenBucket(2, 1);
      bucket.take('busy');
      bucket.take('busy');
      for (let i = 1; i < 10_000; i += 1) bucket.take(`old-${i}`);
      now = 1_100;
      bucket.take('new');
      expect(bucket.size).toBe(2);
      expect([bucket.take('busy'), bucket.take('busy')]).toEqual([true, false]); // still counted
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('many people behind one address', () => {
  test('each visitor has their own number of runs, with a higher limit for the address', async () => {
    const app = await publicDemo({ runLimitCapacity: 2, runLimitRefillPerSecond: 0, addressFactor: 2 });
    const runs = async (browser: Browser, count: number) => { for (let i = 0; i < count; i += 1) await browser.runToEnd(); };
    const refused = async (browser: Browser) => (await browser.send('POST', '/api/run', { autoExecute: true })).statusCode;
    const [a, b, c] = [new Browser(app), new Browser(app), new Browser(app)];
    await runs(a, 2);
    expect(await refused(a)).toBe(429);
    await runs(b, 2); // the same address: not stopped by the runs of a
    await c.state();
    expect(await refused(c)).toBe(429); // 2 x 2 runs for the whole address
  });

  test('each visitor has their own number of live streams, with a higher limit for the address', async () => {
    const app = await publicDemo({ sseMaxPerIp: 1, addressFactor: 2 });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const open = async (browser: Browser, runId: string) => {
      const stream = await fetch(`${base}/api/run/${runId}/events`, { headers: { cookie: browser.cookie } });
      if (stream.status !== 200) await stream.body?.cancel();
      return stream;
    };
    const [a, b, c] = [new Browser(app), new Browser(app), new Browser(app)];
    const ids = [await a.runToEnd(), await b.runToEnd(), await c.runToEnd()] as const;
    const first = await open(a, ids[0]);
    expect(first.status).toBe(200);
    expect((await open(a, ids[0])).status).toBe(429);
    const second = await open(b, ids[1]);
    expect(second.status).toBe(200);
    expect((await open(c, ids[2])).status).toBe(429);
    await first.body?.cancel();
    await new Promise((done) => setTimeout(done, 100));
    expect((await open(c, ids[2])).status).toBe(200); // a closed stream gives its place back
    await second.body?.cancel();
  });

  test('one address cannot fill the memory with new visitors', async () => {
    const app = await publicDemo({ newVisitorCapacity: 2 });
    const known = new Browser(app);
    await known.state();
    expect((await app.inject('/api/state')).statusCode).toBe(200);
    expect((await app.inject('/api/state')).json()).toMatchObject({ error: 'TooManyVisitors' });
    expect((await known.send('GET', '/api/state')).statusCode).toBe(200);
  });

  test('without the proxy setting, a visitor cannot choose their own address', async () => {
    const app = await publicDemo({ addressFactor: 1, rateLimitCapacity: 1, rateLimitRefillPerSecond: 0 });
    const ask = async (forged: string) => (await app.inject({ url: '/api/health', headers: { 'fly-client-ip': forged } })).statusCode;
    expect(await ask('203.0.113.5')).toBe(200);
    expect(await ask('203.0.113.6')).toBe(429);
  });
});

test('two starts at the same moment: only one run begins, also while the balance is read', async () => {
  const runtime = new DemoRuntime();
  runtime.executorBalance = async () => { await new Promise((done) => setTimeout(done, 50)); return 10n; };
  const app = await buildServer({ demoMode: true, runtime, runLimitCapacity: 100, runCooldownMs: 30_000, minExecutorBalanceWei: 1n });
  apps.push(app);
  const start = () => app.inject({ method: 'POST', url: '/api/run', payload: { autoExecute: true } });
  const codes = (await Promise.all([start(), start()])).map((response) => response.statusCode);
  expect(codes.sort()).toEqual([202, 409]);
});

test('a start that is refused for a low balance does not block the next one', async () => {
  const runtime = new DemoRuntime();
  let balance = 0n;
  runtime.executorBalance = async () => balance;
  const app = await buildServer({ demoMode: true, runtime, runLimitCapacity: 100, minExecutorBalanceWei: 1n });
  apps.push(app);
  const start = async () => (await app.inject({ method: 'POST', url: '/api/run', payload: { autoExecute: true } })).statusCode;
  expect(await start()).toBe(503);
  balance = 1n;
  expect(await start()).toBe(202);
});

test('one run at a time: a second run is refused while the first is still working', async () => {
  const runtime = new DemoRuntime();
  const app = await buildServer({ demoMode: true, runtime, runLimitCapacity: 100 });
  apps.push(app);
  let release = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  const read = runtime.chain.getVault.bind(runtime.chain);
  runtime.chain.getVault = async () => { await gate; return read(); };
  const start = () => app.inject({ method: 'POST', url: '/api/run', payload: { autoExecute: true } });
  expect((await start()).statusCode).toBe(202);
  expect((await start()).statusCode).toBe(409);
  release();
  for (let i = 0; i < 100; i += 1) {
    if (/COMPLETED/.test((await app.inject('/api/state')).json<{ runState: string }>().runState)) break;
    await new Promise((done) => setTimeout(done, 20));
  }
  expect((await start()).statusCode).toBe(202);
});

test('the server stops quickly even while a page is still listening', async () => {
  const app = await buildServer({ demoMode: true, visitors: { create: () => new DemoRuntime() } });
  apps.push(app);
  const base = await app.listen({ port: 0, host: '127.0.0.1' });
  const visitor = new Browser(app);
  const runId = await visitor.runToEnd();
  const stream = await fetch(`${base}/api/run/${runId}/events`, { headers: { cookie: visitor.cookie } });
  expect(stream.status).toBe(200);
  const reader = stream.body?.getReader();
  await reader?.read();
  const closed = await Promise.race([
    app.close().then(() => 'closed'),
    new Promise((done) => setTimeout(() => done('still open'), 1_500)),
  ]);
  await reader?.cancel().catch(() => undefined);
  expect(closed).toBe('closed');
});
