/**
 * Alerts (opt-in): after a scheduled sync, tells the owner about problems worth acting on by
 * posting a small JSON message to the webhook in ALERT_WEBHOOK_URL. Off unless that secret is set;
 * the webhook is the only place alerts go.
 *
 * What is sent stays minimal: names of the owner's sites and apps, weekly click totals, and the
 * title of a low-star review (public in the store). Never queries, pages, credentials or raw errors.
 */
import { SearchkeepError, type SearchkeepConfig } from './config.js';
import { addDays, daysBetween, previousPeriod, toIsoDate } from './dates.js';
import { isTimeout } from './http.js';
import type { Store } from './store.js';
import { parseJson, SOURCE_NAMES, syncKeys, type BackoffMap } from './sync/state.js';
import type { AppConfig, IsoDate, SiteConfig, SourceId } from './types.js';

export type AlertType = 'test' | 'locked' | 'sync_failing' | 'clicks_drop' | 'low_reviews';

/** The JSON body of an alert. `title` and `body` are what notification services such as Echobell show. */
export interface AlertMessage {
  title: string;
  body: string;
  type: AlertType;
}

/** What the last delivery came to, for the dashboard. */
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
  last?: AlertDelivery;
}

export const ALERT_STATE_KEY = 'alerts:state';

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

/**
 * Posts one alert. Errors never name the URL: it usually contains the token that lets anyone post
 * to it. Redirects are refused, so the message goes only to the configured host. `notified` is
 * false when the service took the message but notified nobody (Echobell says so), else null or true.
 */
export async function sendAlert(url: string, message: AlertMessage, f: typeof fetch = fetch): Promise<{ notified: boolean | null }> {
  let res: Response;
  let text: string;
  try {
    res = await f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      redirect: 'manual',
      signal: AbortSignal.timeout(ALERT_TIMEOUT_MS),
    });
    text = await res.text();
  } catch (err) {
    throw new SearchkeepError('upstream', isTimeout(err) ? 'The alert webhook timed out.' : 'The alert webhook could not be reached.');
  }
  if (!res.ok) throw new SearchkeepError('upstream', `The alert webhook answered HTTP ${res.status}.`);
  const triggered = parseJson<{ notificationTriggered?: unknown } | null>(text)?.notificationTriggered;
  return { notified: typeof triggered === 'boolean' ? triggered : null };
}

interface AlertContext {
  store: Store;
  config: SearchkeepConfig;
  now?: Date;
  fetch?: typeof fetch;
}

const loadState = async (store: Store): Promise<AlertState> => parseJson<AlertState>(await store.getMeta(ALERT_STATE_KEY)) ?? {};

/** Whether alerts are on and how the last delivery went. Names the webhook's host, never its URL. */
export async function alertStatus({ store, config }: Pick<AlertContext, 'store' | 'config'>) {
  const url = config.alerts.webhookUrl;
  return { enabled: url !== null, host: url ? new URL(url).hostname : null, last: (await loadState(store)).last ?? null };
}

/** Sends a test alert on the owner's request and reports the outcome. */
export async function sendTestAlert({ store, config, now = new Date(), fetch: f }: AlertContext) {
  const url = config.alerts.webhookUrl;
  if (!url) throw new SearchkeepError('not_configured', 'Alerts are off: set the ALERT_WEBHOOK_URL secret first.');
  const record = async (last: AlertDelivery) => store.setMeta(ALERT_STATE_KEY, JSON.stringify({ ...(await loadState(store)), last }));
  const at = now.toISOString();
  try {
    const { notified } = await sendAlert(
      url,
      { title: 'Searchkeep alerts work', body: 'This is a test. Real alerts arrive the same way.', type: 'test' },
      f,
    );
    await record({ at, ok: true, type: 'test' });
    return { sent: true, notified };
  } catch (err) {
    await record({ at, ok: false, type: 'test', error: (err as Error).message });
    throw err;
  }
}

/**
 * The deployment locked itself, so nothing syncs. Sent once per lock: only when an earlier pass was
 * ready. Does nothing without a webhook.
 */
export async function alertLocked(ctx: AlertContext): Promise<void> {
  if (!ctx.config.alerts.webhookUrl) return;
  const state = await loadState(ctx.store);
  if (!state.ready) return;
  await deliver(ctx, state, [
    {
      message: {
        title: 'Searchkeep is locked',
        body: 'Its Cloudflare Access setup no longer passes the checks, so syncing has stopped. Open your dashboard to see what to fix.',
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

/** Checks for problems after a scheduled sync and sends what is new. Does nothing without a webhook. */
export async function runAlerts(ctx: AlertContext): Promise<number> {
  const { store, config, now = new Date() } = ctx;
  if (!config.alerts.webhookUrl) return 0;
  const state = await loadState(store);
  const before = JSON.stringify(state);
  state.ready = true;

  const pending = failingSources(parseJson<BackoffMap>(await store.getMeta(syncKeys.backoff)) ?? {}, state, config, now);
  if (!state.checkedAt || now.getTime() - Date.parse(state.checkedAt) >= DATA_CHECK_MS) {
    state.checkedAt = now.toISOString();
    for (const site of config.sites) pending.push(...(await clicksDrop(store, site, state, now)));
    for (const app of config.apps) pending.push(...(await lowReviews(store, app, state, now)));
  }
  return deliver(ctx, state, pending, before);
}

/** Sends in order and stops at the first failure; what was not delivered is found again later. */
async function deliver(ctx: AlertContext, state: AlertState, pending: Pending[], before?: string): Promise<number> {
  const at = (ctx.now ?? new Date()).toISOString();
  let sent = 0;
  for (const p of pending) {
    try {
      await sendAlert(ctx.config.alerts.webhookUrl!, p.message, ctx.fetch);
    } catch (err) {
      state.last = { at, ok: false, type: p.message.type, error: (err as Error).message };
      // Look at the data again on the next pass instead of in an hour.
      delete state.checkedAt;
      break;
    }
    p.sent();
    state.last = { at, ok: true, type: p.message.type };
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
        title: `${SOURCE_NAMES[source]} sync keeps failing`,
        body: `Affected: ${listNames([...affected])}. Open Settings → Setup checks in your dashboard for the cause.`,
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
        title: `${site.domain}: Google clicks down ${drop}%`,
        body: `${clicks} clicks from ${week.start} to ${week.end}, against ${earlier} the week before.`,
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
        title: `${app.name}: ${fresh.length === 1 ? 'new low-star review' : `${fresh.length} new low-star reviews`}`,
        body: `${fresh.length === 1 ? '' : 'Newest: '}${first.rating}★ on ${first.store === 'apple' ? 'the App Store' : 'Google Play'}${title ? `, “${title}”` : ''}.`,
        type: 'low_reviews',
      },
      sent: () => (known[app.id] = ids),
    },
  ];
}

const listNames = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
