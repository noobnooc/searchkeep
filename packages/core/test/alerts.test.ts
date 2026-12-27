import { describe, expect, it } from 'vitest';
import {
  addDays,
  ALERT_STATE_KEY,
  alertLocked,
  alertStatus,
  loadConfig,
  runAlerts,
  sendTestAlert,
  syncKeys,
  type AlertMessage,
  type AppReviewQuery,
  type Store,
} from '../src/index.js';

const URL_WITH_TOKEN = 'https://hook.example.com/t/secret-token';
const T0 = new Date('2026-12-10T08:00:00Z');
const later = (hours: number) => new Date(T0.getTime() + hours * 3_600_000);

function setup(env: Record<string, string> = {}) {
  const config = loadConfig({
    ALERT_WEBHOOK_URL: URL_WITH_TOKEN,
    SITES: JSON.stringify([{ id: 'acme', domain: 'acme.com', gscProperty: 'sc-domain:acme.com' }]),
    APPS: JSON.stringify([{ id: 'acme-ios', name: 'Acme', appleId: '1234567890' }]),
    ...env,
  });
  const meta = new Map<string, string>();
  const data = {
    /** Clicks per day, oldest first, ending on `latest`. */
    clicks: [] as number[],
    latest: '2026-12-08',
    reviews: [] as Array<{ id: string; rating: number; title: string | null }>,
  };
  const store = {
    getMeta: async (k: string) => meta.get(k) ?? null,
    setMeta: async (k: string, v: string) => void meta.set(k, v),
    latestDate: async () => (data.clicks.length ? data.latest : null),
    queryPerformance: async () =>
      data.clicks.map((clicks, i) => ({
        date: addDays(data.latest, i - data.clicks.length + 1),
        clicks,
        impressions: 1000,
        ctr: 0,
        position: 1,
      })),
    listAppReviews: async (q: AppReviewQuery) =>
      data.reviews.filter((r) => q.ratings!.includes(r.rating)).map((r) => ({ ...r, store: 'apple' })),
  } as unknown as Store;
  const sent: AlertMessage[] = [];
  let answer = () => Response.json({ notificationTriggered: true });
  const f = (async (url: string, init: RequestInit) => {
    expect(url).toBe(URL_WITH_TOKEN);
    expect(init.redirect).toBe('manual');
    const res = answer();
    if (res.ok) sent.push(JSON.parse(String(init.body)) as AlertMessage);
    return res;
  }) as unknown as typeof fetch;
  return {
    config,
    store,
    meta,
    data,
    sent,
    fail: (status: number | null) => {
      answer = () => (status ? new Response('no', { status }) : Response.json({ notificationTriggered: true }));
    },
    respond: (fn: () => Response) => (answer = fn),
    run: (now = T0) => runAlerts({ store, config, now, fetch: f }),
    lock: (now = T0) => alertLocked({ store, config, now, fetch: f }),
    test: () => sendTestAlert({ store, config, now: T0, fetch: f }),
    backoff: (failures: number, until = later(1), reason = 'HTTP 403 for robot@acme.example') =>
      meta.set(syncKeys.backoff, JSON.stringify({ 'task:gsc.search_analytics|acme': { until: until.toISOString(), failures, reason } })),
  };
}

const week = (n: number) => Array.from({ length: 7 }, () => n);

describe('ALERT_WEBHOOK_URL', () => {
  it('is off by default, and a bad value is reported without repeating it', () => {
    expect(loadConfig({}).alerts.webhookUrl).toBeNull();
    for (const bad of ['http://hook.example.com/t/secret-token', 'secret-token', 'https://user:secret-token@hook.example.com/']) {
      const config = loadConfig({ ALERT_WEBHOOK_URL: bad });
      expect(config.alerts.webhookUrl).toBeNull();
      expect(config.errors.join()).toContain('ALERT_WEBHOOK_URL');
      expect(config.errors.join()).not.toContain('secret-token');
    }
  });

  it('without it nothing is read, stored or sent', async () => {
    const t = setup({ ALERT_WEBHOOK_URL: '' });
    t.backoff(9);
    expect(await t.run()).toBe(0);
    await t.lock();
    expect(t.sent).toEqual([]);
    expect(t.meta.has(ALERT_STATE_KEY)).toBe(false);
  });
});

describe('failing sync', () => {
  it('is reported once, after several failures, without the raw error', async () => {
    const t = setup();
    t.backoff(4);
    await t.run();
    expect(t.sent).toEqual([]);
    t.backoff(5);
    await t.run(later(1));
    t.backoff(6, later(4));
    await t.run(later(2));
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ type: 'sync_failing', title: 'Search Console sync keeps failing' });
    expect(t.sent[0]!.body).toContain('acme.com');
    expect(JSON.stringify(t.sent)).not.toContain('robot@');
  });

  it('is reported again when it comes back after a recovery, at most once a day', async () => {
    const t = setup();
    t.backoff(5);
    await t.run();
    t.meta.delete(syncKeys.backoff);
    await t.run(later(1));
    t.backoff(5, later(3));
    await t.run(later(2));
    expect(t.sent).toHaveLength(1);
    t.meta.delete(syncKeys.backoff);
    await t.run(later(25));
    t.backoff(5, later(31));
    await t.run(later(30));
    expect(t.sent).toHaveLength(2);
  });

  it('is reported once the day is over when it came back within it', async () => {
    const t = setup();
    t.backoff(5);
    await t.run();
    t.meta.delete(syncKeys.backoff);
    await t.run(later(1));
    for (let hour = 12; hour <= 48; hour++) {
      t.backoff(5, later(hour + 1));
      await t.run(later(hour));
      expect(t.sent).toHaveLength(hour < 24 ? 1 : 2);
    }
  });

  it('ignores entries of tasks that no longer run', async () => {
    const t = setup();
    t.backoff(8, later(-48));
    await t.run();
    expect(t.sent).toEqual([]);
  });
});

describe('clicks drop', () => {
  it('compares the last 7 days with the 7 before, once a week', async () => {
    const t = setup();
    t.data.clicks = [...week(20), ...week(10)];
    await t.run();
    await t.run(later(2));
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toEqual({
      type: 'clicks_drop',
      title: 'acme.com: Google clicks down 50%',
      body: '70 clicks from 2026-12-02 to 2026-12-08, against 140 the week before.',
    });
  });

  it('stays quiet for small sites, small drops, missing days and old data', async () => {
    for (const [clicks, latest] of [
      [[...week(5), ...week(0)], '2026-12-08'],
      [[...week(20), ...week(15)], '2026-12-08'],
      [[...week(20), ...week(1)].slice(1), '2026-12-08'],
      [[...week(20), ...week(1)], '2026-11-20'],
    ] as const) {
      const t = setup();
      t.data.clicks = [...clicks];
      t.data.latest = latest;
      await t.run();
      expect(t.sent).toEqual([]);
    }
  });
});

describe('low-star reviews', () => {
  it('reports reviews that arrive after alerts were turned on', async () => {
    const t = setup();
    t.data.reviews = [{ id: 'old', rating: 1, title: 'Old' }];
    await t.run();
    expect(t.sent).toEqual([]);
    t.data.reviews = [{ id: 'new', rating: 2, title: 'Crashes' }, { id: 'nice', rating: 5, title: 'Nice' }, ...t.data.reviews];
    await t.run(later(1));
    await t.run(later(2));
    expect(t.sent).toEqual([{ type: 'low_reviews', title: 'Acme: new low-star review', body: '2★ on the App Store, “Crashes”.' }]);
  });
});

describe('locked', () => {
  it('is reported once per lock, and only after the deployment was ready', async () => {
    const t = setup();
    await t.lock();
    expect(t.sent).toEqual([]);
    await t.run();
    await t.lock();
    await t.lock();
    expect(t.sent.map((m) => m.type)).toEqual(['locked']);
  });
});

describe('delivery', () => {
  it('tries again on the next pass when the webhook fails, and never names the URL', async () => {
    const t = setup();
    t.data.clicks = [...week(20), ...week(10)];
    t.fail(500);
    expect(await t.run()).toBe(0);
    const status = await alertStatus(t);
    expect(status).toMatchObject({ enabled: true, host: 'hook.example.com', last: { ok: false, type: 'clicks_drop' } });
    expect(JSON.stringify(status)).not.toContain('secret-token');
    t.fail(null);
    expect(await t.run(later(0.25))).toBe(1);
    expect((await alertStatus(t)).last).toMatchObject({ ok: true });
  });

  it('refuses redirects', async () => {
    const t = setup();
    t.respond(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }));
    await expect(t.test()).rejects.toMatchObject({ code: 'upstream', message: 'The alert webhook answered HTTP 302.' });
  });

  it('a test says whether the service notified anyone, when it tells', async () => {
    const t = setup();
    expect(await t.test()).toEqual({ sent: true, notified: true });
    t.respond(() => Response.json({ notificationTriggered: false }));
    expect(await t.test()).toEqual({ sent: true, notified: false });
    t.respond(() => new Response('ok'));
    expect(await t.test()).toEqual({ sent: true, notified: null });
    await expect(setup({ ALERT_WEBHOOK_URL: '' }).test()).rejects.toMatchObject({ code: 'not_configured' });
  });
});
