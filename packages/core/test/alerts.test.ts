import { describe, expect, it } from 'vitest';
import {
  addAlertChannel,
  addDays,
  ALERT_CHANNELS_KEY,
  ALERT_STATE_KEY,
  alertLocked,
  listAlertChannels,
  loadConfig,
  MAX_ALERT_CHANNELS,
  removeAlertChannel,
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
    deleteMeta: async (k: string) => void meta.delete(k),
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
  const urls: string[] = [];
  let answer = (_url: string) => Response.json({ notificationTriggered: true });
  const f = (async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('manual');
    const res = answer(url);
    urls.push(url);
    if (res.ok) sent.push(JSON.parse(String(init.body)) as AlertMessage);
    return res;
  }) as unknown as typeof fetch;
  return {
    config,
    store,
    meta,
    data,
    sent,
    urls,
    fail: (status: number | null) => {
      answer = () => (status ? new Response('no', { status }) : Response.json({ notificationTriggered: true }));
    },
    respond: (fn: (url: string) => Response) => (answer = fn),
    run: (now = T0) => runAlerts({ store, config, now, fetch: f }),
    lock: (now = T0) => alertLocked({ store, config, now, fetch: f }),
    test: (id = 'secret') => sendTestAlert({ store, config, now: T0, fetch: f }, id),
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
    expect(t.sent[0]).toMatchObject({ type: 'sync_failing', title: 'Search Console sync is failing' });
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
      title: 'acme.com: clicks down 50%',
      body: '140 → 70 Google clicks, week over week.',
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
    expect(t.sent).toEqual([{ type: 'low_reviews', title: 'Acme: new 2★ review', body: '“Crashes”' }]);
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
    const list = await listAlertChannels(t);
    expect(list.channels).toMatchObject([{ id: 'secret', host: 'hook.example.com', last: { ok: false, type: 'clicks_drop' } }]);
    expect(JSON.stringify(list)).not.toContain('secret-token');
    t.fail(null);
    expect(await t.run(later(0.25))).toBe(1);
    expect((await listAlertChannels(t)).channels[0]!.last).toMatchObject({ ok: true });
  });

  it('refuses redirects', async () => {
    const t = setup();
    t.respond(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }));
    await expect(t.test()).rejects.toMatchObject({ code: 'upstream', message: 'The webhook answered HTTP 302.' });
  });
});

describe('channels added in the dashboard', () => {
  const NO_SECRET = { ALERT_WEBHOOK_URL: '' };
  const ECHOBELL = 'https://hook.echobell.one/t/bell-token';

  it('are validated, listed without their URL and removed', async () => {
    const t = setup(NO_SECRET);
    for (const url of ['', 'http://a.example/x', 'nope', undefined])
      await expect(addAlertChannel(t, { url })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(addAlertChannel(t, { type: 'echobell', url: URL_WITH_TOKEN })).rejects.toThrow(/hook\.echobell\.one/);
    const { channel } = await addAlertChannel(t, { type: 'webhook', url: ` ${URL_WITH_TOKEN} ` });
    expect(channel).toMatchObject({ type: 'webhook', host: 'hook.example.com', origin: 'dashboard' });
    await expect(addAlertChannel(t, { url: URL_WITH_TOKEN })).rejects.toThrow(/already/);
    expect(JSON.stringify(await listAlertChannels(t))).not.toContain('secret-token');
    await t.test(channel.id);
    await removeAlertChannel(t, channel.id);
    expect((await listAlertChannels(t)).channels).toEqual([]);
    expect(t.meta.has(ALERT_CHANNELS_KEY) || t.meta.has(ALERT_STATE_KEY)).toBe(false);
    await expect(t.test(channel.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('are limited in number, and the one from the secret stays there', async () => {
    const t = setup();
    for (let i = 0; i < MAX_ALERT_CHANNELS; i++) await addAlertChannel(t, { url: `https://a.example/${i}` });
    await expect(addAlertChannel(t, { url: 'https://a.example/more' })).rejects.toThrow(/up to/);
    await expect(removeAlertChannel(t, 'secret')).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('all get an alert, and a broken one does not repeat it on the others', async () => {
    const t = setup(NO_SECRET);
    await addAlertChannel(t, { url: 'https://good.example/x' });
    await addAlertChannel(t, { url: 'https://bad.example/x' });
    t.respond((url) => (url.includes('bad') ? new Response('no', { status: 500 }) : new Response('ok')));
    t.backoff(5);
    expect(await t.run()).toBe(1);
    await t.run(later(0.25));
    expect(t.urls).toEqual(['https://good.example/x', 'https://bad.example/x']);
    expect((await listAlertChannels(t)).channels.map((c) => c.last?.ok)).toEqual([true, false]);
  });

  it('Echobell: says when nobody was notified, and keeps what can wait from ringing', async () => {
    const t = setup(NO_SECRET);
    const { channel } = await addAlertChannel(t, { type: 'echobell', url: ECHOBELL });
    expect(channel.type).toBe('echobell');
    expect(await t.test(channel.id)).toEqual({ notified: true });
    t.respond(() => Response.json({ notificationTriggered: false }));
    expect(await t.test(channel.id)).toEqual({ notified: false });
    t.data.clicks = [...week(20), ...week(10)];
    t.backoff(5);
    await t.run();
    const byType = Object.fromEntries(t.sent.map((m) => [m.type, m]));
    expect(byType.clicks_drop).toMatchObject({ notificationType: 'active' });
    expect(byType.sync_failing).not.toHaveProperty('notificationType');
  });
});
