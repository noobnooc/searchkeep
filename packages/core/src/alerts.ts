/**
 * Alerts (opt-in): after a scheduled sync, tells the owner about problems worth acting on. They go
 * to the channels the owner added in the dashboard (stored in the owner's database) or set as
 * ALERT_WEBHOOK_URL. A channel is any https webhook; Echobell's are recognized and get a few extras.
 *
 * What is sent stays minimal: names of the owner's sites and apps, weekly click totals, and the
 * title of a low-star review (public in the store). Never queries, pages, credentials or raw errors.
 */
import { alertWebhookUrl, SearchkeepError, type SearchkeepConfig } from './config.js';
import { addDays, daysBetween, previousPeriod, toIsoDate } from './dates.js';
import { isTimeout } from './http.js';
import type { Store } from './store.js';
import { parseJson, SOURCE_NAMES, syncKeys, type BackoffMap } from './sync/state.js';
import type { AppConfig, IsoDate, SiteConfig, SourceId } from './types.js';

export type AlertType = 'test' | 'locked' | 'sync_failing' | 'clicks_drop' | 'low_reviews';

/** The JSON body of an alert. */
export interface AlertMessage {
  title: string;
  body: string;
  type: AlertType;
}

export type AlertChannelType = 'webhook' | 'echobell';

/** Where alerts go. `url` is a secret (it usually contains a token) and never leaves the server. */
interface AlertChannel {
  id: string;
  url: string;
  origin: 'dashboard' | 'secret';
}

/** A channel as the dashboard sees it. */
export interface AlertChannelInfo {
  id: string;
  type: AlertChannelType;
  host: string;
  origin: AlertChannel['origin'];
  last: AlertDelivery | null;
}

/** What the last delivery to a channel came to. */
export interface AlertDelivery {
  at: string;
  ok: boolean;
  type: AlertType;
  error?: string;
}

interface AlertState {
  /** The last pass found the deployment ready, so a lock after it is news. */
  ready?: boolean;
  /** When the data checks (clicks, reviews) last ran. */
  checkedAt?: string;
  /** Sources with a failing-sync alert: when it was sent, and whether they worked again since. */
  failing?: Record<string, { at: string; recovered?: boolean }>;
  /** Day of the last clicks alert per site. */
  clicks?: Record<string, IsoDate>;
  /** Low-star reviews already known per app and store (ids within the window). */
  reviews?: Record<string, string[]>;
  /** Last delivery per channel id. */
  last?: Record<string, AlertDelivery>;
}

export const ALERT_STATE_KEY = 'alerts:state';
export const ALERT_CHANNELS_KEY = 'alerts:channels';
/** Every channel costs a request per alert, out of the few a Worker run has. */
export const MAX_ALERT_CHANNELS = 5;
const ECHOBELL_HOST = 'hook.echobell.one';

/** A task that failed this many times in a row has been failing for about two and a half hours. */
export const ALERT_AFTER_FAILURES = 5;
/** Clicks of the last 7 days against the 7 before: alert from this drop on... */
export const CLICKS_DROP = 0.3;
/** ...when the earlier week had at least this many clicks (small sites swing by themselves). */
export const CLICKS_DROP_MIN = 50;
/** Search Console runs a few days late; older data says nothing about now. */
const CLICKS_MAX_AGE_DAYS = 7;
/** Reviews reach Searchkeep up to a week late, so look back further than that. */
const REVIEW_WINDOW_DAYS = 14;
const DATA_CHECK_MS = 3_600_000;
/** A source that recovers and fails again is reported at most once a day. */
const FAILING_REPEAT_MS = 24 * 3_600_000;
const ALERT_TIMEOUT_MS = 10_000;

/** The first part of a sync task's name (`gsc.search_analytics`) and the source it reads. */
const TASK_SOURCES: Record<string, SourceId> = {
  gsc: 'gsc',
  bing: 'bing',
  cloudflare: 'cloudflare',
  asc: 'asc',
  play: 'play',
  appstore: 'appstore',
  ads: 'appleads',
};

const hostOf = (url: string) => new URL(url).hostname;
const typeOf = (url: string): AlertChannelType => (hostOf(url) === ECHOBELL_HOST ? 'echobell' : 'webhook');

/**
 * What a channel receives. Echobell subscribers may choose to be called; `active` keeps alerts that
 * can wait (clicks, reviews) at a normal notification.
 */
function payload(url: string, message: AlertMessage): Record<string, string> {
  const canWait = message.type === 'clicks_drop' || message.type === 'low_reviews';
  return { ...message, ...(typeOf(url) === 'echobell' && canWait ? { notificationType: 'active' } : {}) };
}

/**
 * Posts one alert. Errors never contain the URL, and redirects are refused, so the message goes only
 * to the configured host. `notified` is false when Echobell took the message but notified nobody.
 */
async function sendAlert(url: string, message: AlertMessage, f: typeof fetch = fetch): Promise<{ notified: boolean }> {
  let res: Response;
  let text: string;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload(url, message)),
      redirect: 'manual',
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    throw new SearchkeepError('upstream', isTimeout(err) ? 'The webhook timed out.' : 'The webhook could not be reached.');
  }
  if (!res.ok) throw new SearchkeepError('upstream', `The webhook answered HTTP ${res.status}.`);
  const triggered = typeOf(url) === 'echobell' ? parseJson<{ notificationTriggered?: unknown }>(text)?.notificationTriggered : true;
  return { notified: triggered !== false };
}

interface AlertContext {
  store: Store;
  config: SearchkeepConfig;
  now?: Date;
  fetch?: typeof fetch;
}

const loadState = async (store: Store): Promise<AlertState> => parseJson<AlertState>(await store.getMeta(ALERT_STATE_KEY)) ?? {};

const storedChannels = async (store: Store): Promise<Array<{ id: string; url: string }>> => {
  const list = parseJson<Array<{ id: string; url: string }>>(await store.getMeta(ALERT_CHANNELS_KEY));
  return Array.isArray(list) ? list : [];
};

async function loadChannels({ store, config }: Pick<AlertContext, 'store' | 'config'>): Promise<AlertChannel[]> {
  const secret = config.alerts.webhookUrl;
  return [
    ...(secret ? [{ id: 'secret', url: secret, origin: 'secret' as const }] : []),
    ...(await storedChannels(store)).map((c) => ({ id: c.id, url: c.url, origin: 'dashboard' as const })),
  ];
}

/** The channels and how their last delivery went, without their URLs. */
export async function listAlertChannels(ctx: Pick<AlertContext, 'store' | 'config'>): Promise<{ channels: AlertChannelInfo[] }> {
  const channels = await loadChannels(ctx);
  const last = channels.length ? ((await loadState(ctx.store)).last ?? {}) : {};
  return {
    channels: channels.map((c) => ({ id: c.id, type: typeOf(c.url), host: hostOf(c.url), origin: c.origin, last: last[c.id] ?? null })),
  };
}

/** Adds a channel. `type` is what the owner picked; an Echobell channel must have an Echobell URL. */
export async function addAlertChannel(
  ctx: Pick<AlertContext, 'store' | 'config'>,
  input: { type?: unknown; url?: unknown },
): Promise<{ channel: AlertChannelInfo }> {
  const url = typeof input.url === 'string' ? alertWebhookUrl(input.url) : null;
  if (!url) throw new SearchkeepError('bad_request', 'Enter an https:// URL.');
  if (input.type === 'echobell' && typeOf(url) !== 'echobell')
    throw new SearchkeepError('bad_request', `An Echobell webhook URL starts with https://${ECHOBELL_HOST}/.`);
  const channels = await loadChannels(ctx);
  if (channels.some((c) => c.url === url)) throw new SearchkeepError('bad_request', 'This webhook is already added.');
  const stored = await storedChannels(ctx.store);
  if (stored.length >= MAX_ALERT_CHANNELS) throw new SearchkeepError('bad_request', `You can add up to ${MAX_ALERT_CHANNELS} channels.`);
  const id = crypto.randomUUID();
  await ctx.store.setMeta(ALERT_CHANNELS_KEY, JSON.stringify([...stored, { id, url }]));
  return { channel: { id, type: typeOf(url), host: hostOf(url), origin: 'dashboard', last: null } };
}

export async function removeAlertChannel(ctx: Pick<AlertContext, 'store' | 'config'>, id: string): Promise<{ deleted: string }> {
  const channel = await findChannel(ctx, id);
  if (channel.origin === 'secret') throw new SearchkeepError('forbidden', 'This channel is set in ALERT_WEBHOOK_URL; remove it there.');
  const rest = (await storedChannels(ctx.store)).filter((c) => c.id !== id);
  if (rest.length) await ctx.store.setMeta(ALERT_CHANNELS_KEY, JSON.stringify(rest));
  else await ctx.store.deleteMeta(ALERT_CHANNELS_KEY);
  if ((await loadChannels(ctx)).length === 0) {
    // Alerts are off now: turning them on again later starts afresh.
    await ctx.store.deleteMeta(ALERT_STATE_KEY);
    return { deleted: id };
  }
  const state = await loadState(ctx.store);
  if (state.last?.[id]) {
    delete state.last[id];
    await ctx.store.setMeta(ALERT_STATE_KEY, JSON.stringify(state));
  }
  return { deleted: id };
}

async function findChannel(ctx: Pick<AlertContext, 'store' | 'config'>, id: string): Promise<AlertChannel> {
  const channel = (await loadChannels(ctx)).find((c) => c.id === id);
  if (!channel) throw new SearchkeepError('not_found', 'This channel no longer exists.');
  return channel;
}

/** Sends a test to one channel on the owner's request and reports the outcome. */
export async function sendTestAlert(ctx: AlertContext, id: string): Promise<{ notified: boolean }> {
  const channel = await findChannel(ctx, id);
  const record = async (outcome: Pick<AlertDelivery, 'ok' | 'error'>) => {
    const state = await loadState(ctx.store);
    const delivery: AlertDelivery = { at: (ctx.now ?? new Date()).toISOString(), type: 'test', ...outcome };
    await ctx.store.setMeta(ALERT_STATE_KEY, JSON.stringify({ ...state, last: { ...state.last, [id]: delivery } }));
  };
  try {
    const res = await sendAlert(channel.url, { title: 'Test alert', body: 'Searchkeep alerts are working.', type: 'test' }, ctx.fetch);
    await record({ ok: true });
    return res;
  } catch (err) {
    await record({ ok: false, error: (err as Error).message });
    throw err;
  }
}

/**
 * The deployment locked itself, so nothing syncs. Sent once per lock: only when an earlier pass was
 * ready. Does nothing without a channel.
 */
export async function alertLocked(ctx: AlertContext): Promise<void> {
  const channels = await loadChannels(ctx);
  if (channels.length === 0) return;
  const state = await loadState(ctx.store);
  if (!state.ready) return;
  await deliver(ctx, channels, state, [
    {
      message: {
        title: 'Searchkeep is locked',
        body: 'Syncing has stopped. Check your Cloudflare Access setup.',
        type: 'locked',
      },
      sent: () => (state.ready = false),
    },
  ]);
}

interface Pending {
  message: AlertMessage;
  /** Remembers the alert, once it was delivered. */
  sent: () => void;
}

/** Checks for problems after a scheduled sync and sends what is new. Does nothing without a channel. */
export async function runAlerts(ctx: AlertContext): Promise<number> {
  const { store, config, now = new Date() } = ctx;
  const channels = await loadChannels(ctx);
  if (channels.length === 0) return 0;
  const state = await loadState(store);
  const before = JSON.stringify(state);
  state.ready = true;

  const pending = failingSources(parseJson<BackoffMap>(await store.getMeta(syncKeys.backoff)) ?? {}, state, config, now);
  if (!state.checkedAt || now.getTime() - Date.parse(state.checkedAt) >= DATA_CHECK_MS) {
    state.checkedAt = now.toISOString();
    for (const site of config.sites) pending.push(...(await clicksDrop(store, site, state, now)));
    for (const app of config.apps) pending.push(...(await lowReviews(store, app, state, now)));
  }
  return deliver(ctx, channels, state, pending, before);
}

/**
 * Sends each alert to every channel. One that reached any channel counts as sent, so a broken
 * channel does not repeat alerts on the others; when none took it, it is found again later.
 */
async function deliver(
  ctx: AlertContext,
  channels: AlertChannel[],
  state: AlertState,
  pending: Pending[],
  before?: string,
): Promise<number> {
  const at = (ctx.now ?? new Date()).toISOString();
  let sent = 0;
  for (const p of pending) {
    const { type } = p.message;
    const outcomes = await Promise.all(
      channels.map((c) =>
        sendAlert(c.url, p.message, ctx.fetch).then(
          (): AlertDelivery => ({ at, ok: true, type }),
          (err: Error): AlertDelivery => ({ at, ok: false, type, error: err.message }),
        ),
      ),
    );
    state.last = Object.fromEntries(channels.map((c, i) => [c.id, outcomes[i]!]));
    if (!outcomes.some((o) => o.ok)) {
      // Look at the data again on the next pass instead of in an hour.
      delete state.checkedAt;
      break;
    }
    p.sent();
    sent += 1;
  }
  const after = JSON.stringify(state);
  if (after !== before) await ctx.store.setMeta(ALERT_STATE_KEY, after);
  return sent;
}

/** One alert per source, with the sites and apps it fails for. Rate limits are left out: they pass. */
function failingSources(backoff: BackoffMap, state: AlertState, config: SearchkeepConfig, now: Date): Pending[] {
  const names = new Map<string, string>([
    ...config.sites.map((s): [string, string] => [s.id, s.domain]),
    ...config.apps.map((a): [string, string] => [`app:${a.id}`, a.name]),
  ]);
  const failing = new Map<SourceId, Set<string>>();
  for (const [key, entry] of Object.entries(backoff)) {
    const m = /^task:([a-z]+)[^|]*\|(.+)$/.exec(key);
    const source = m && TASK_SOURCES[m[1]!];
    const name = m && names.get(m[2]!);
    if (!source || !name || entry.failures < ALERT_AFTER_FAILURES) continue;
    // A task that is no longer planned (its credentials were removed) leaves its last entry behind.
    if (now.getTime() - Date.parse(entry.until) > FAILING_REPEAT_MS) continue;
    failing.set(source, (failing.get(source) ?? new Set()).add(name));
  }
  const known = (state.failing ??= {});
  for (const [source, alert] of Object.entries(known)) {
    if (!failing.has(source as SourceId)) alert.recovered = true;
    // Forgotten only after the cooldown, so a source that flaps is not reported every time.
    if (alert.recovered && now.getTime() - Date.parse(alert.at) >= FAILING_REPEAT_MS) delete known[source];
  }
  return [...failing]
    .filter(([source]) => !known[source])
    .map(([source, affected]) => ({
      message: {
        title: `${SOURCE_NAMES[source]} sync is failing`,
        body: `For ${listNames([...affected])}.`,
        type: 'sync_failing',
      },
      sent: () => (known[source] = { at: now.toISOString() }),
    }));
}

async function clicksDrop(store: Store, site: SiteConfig, state: AlertState, now: Date): Promise<Pending[]> {
  if (!site.gscProperty) return [];
  const today = toIsoDate(now);
  const known = (state.clicks ??= {});
  if (known[site.id] && daysBetween(known[site.id]!, today) < 7) return [];
  const end = await store.latestDate(site.id, 'gsc');
  if (!end || daysBetween(end, today) > CLICKS_MAX_AGE_DAYS) return [];
  const week = { start: addDays(end, -6), end };
  const prev = previousPeriod(week);
  const days = await store.queryPerformance({
    siteId: site.id,
    source: 'gsc',
    range: { start: prev.start, end },
    dimensions: ['date'],
    orderBy: 'date',
    order: 'asc',
    limit: 14,
  });
  // A day still missing (history being filled in, or an interrupted sync) would look like a drop.
  if (days.length < 14) return [];
  const sum = (from: IsoDate, to: IsoDate) => days.filter((d) => d.date! >= from && d.date! <= to).reduce((n, d) => n + d.clicks, 0);
  const clicks = sum(week.start, week.end);
  const earlier = sum(prev.start, prev.end);
  if (earlier < CLICKS_DROP_MIN || clicks > earlier * (1 - CLICKS_DROP)) return [];
  const drop = Math.round((1 - clicks / earlier) * 100);
  return [
    {
      message: {
        title: `${site.domain}: clicks down ${drop}%`,
        body: `${earlier} → ${clicks} Google clicks, week over week.`,
        type: 'clicks_drop',
      },
      sent: () => (known[site.id] = today),
    },
  ];
}

async function lowReviews(store: Store, app: AppConfig, state: AlertState, now: Date): Promise<Pending[]> {
  const today = toIsoDate(now);
  const known = (state.reviews ??= {});
  const rows = await store.listAppReviews({
    appId: app.id,
    range: { start: addDays(today, -REVIEW_WINDOW_DAYS), end: today },
    ratings: [1, 2],
    limit: 100,
  });
  const ids = rows.map((r) => `${r.store}:${r.id}`);
  const seen = known[app.id];
  const fresh = rows.filter((_, i) => !seen?.includes(ids[i]!));
  // The first look only learns which reviews exist: turning alerts on does not report old ones.
  if (!seen || fresh.length === 0) {
    known[app.id] = ids;
    return [];
  }
  const first = fresh[0]!;
  const title = first.title?.trim().slice(0, 120);
  return [
    {
      message: {
        title: `${app.name}: ${fresh.length === 1 ? `new ${first.rating}★ review` : `${fresh.length} new low-star reviews`}`,
        body: title ? `“${title}”` : `On ${first.store === 'apple' ? 'the App Store' : 'Google Play'}.`,
        type: 'low_reviews',
      },
      sent: () => (known[app.id] = ids),
    },
  ];
}

const listNames = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
