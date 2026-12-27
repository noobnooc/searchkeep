import { findSite, SearchkeepError, segmentsEnabled, webAnalyticsAccountId } from '../config.js';
import { safeMessage } from '../errors.js';
import { SourceError } from '../http.js';

/** Apple Ads roles that may change campaigns (the probe asks for a read-only one). */
const APPLE_ADS_WRITE_ROLES = ['Admin', 'API Account Manager', 'Limited Access: API Read & Write'];
import type { ReadinessReport } from '../auth/readiness.js';
import type { SourceClients } from '../sources.js';
import { pageToUrl } from '../url.js';
import type { AppConfig, SearchSource, SiteConfig } from '../types.js';
import { addDays, previousPeriod, rangeLength, toIsoDate } from '../dates.js';
import { clampLimit, MAX_SERIES_ROWS, metrics, resolve, type AnalysisContext, type CommonParams } from './common.js';
import { aiCrawlers } from './geo.js';
import { syncProgress, type SyncProgressReport } from '../sync/progress.js';
import { MAX_INDEX_URLS } from '../sync/run-sync.js';
import { formatUntil, REINSPECT_DAYS, SOURCE_NAMES } from '../sync/state.js';
import type { IndexStatusRow } from '../types.js';

export interface OpsContext extends AnalysisContext {
  clients: SourceClients;
}

function sourcesOf(ctx: OpsContext, site: SiteConfig) {
  return {
    gsc: Boolean(site.gscProperty && ctx.clients.gsc),
    bing: Boolean(site.bingSiteUrl && ctx.clients.bing),
    aiCrawlers: Boolean(site.cloudflareZoneId && ctx.clients.cloudflare),
    searchCrawlers: Boolean(site.cloudflareZoneId && ctx.clients.cloudflare),
    webAnalytics: Boolean(site.webAnalyticsSiteTag && ctx.clients.cloudflare && webAnalyticsAccountId(site, ctx.config)),
    indexCoverage: Boolean(site.gscProperty && ctx.clients.gsc && ctx.clients.sitemaps && ctx.config.gsc.inspectionsPerDay > 0),
    /** Query and page rows per country and device are synced (GSC_SEGMENT_SITES). */
    segments: Boolean(site.gscProperty && ctx.clients.gsc && segmentsEnabled(ctx.config, site.id)),
  };
}

/** Which app sources are connected for an app. */
export function appStoresOf(ctx: OpsContext, app: AppConfig) {
  return {
    appStore: Boolean(app.appleId && ctx.clients.asc),
    googlePlay: Boolean(app.playPackage && ctx.clients.play && ctx.config.play.bucket),
    appStorePublic: Boolean(app.appleId && ctx.clients.appStore),
  };
}

export async function listSites(ctx: OpsContext) {
  const coverage = await ctx.store.coverage();
  return {
    sites: ctx.config.sites.map((site) => ({
      id: site.id,
      domain: site.domain,
      origin: site.origin ?? 'secret',
      sources: sourcesOf(ctx, site),
      data: coverage.filter((c) => c.siteId === site.id).map(({ siteId: _s, ...rest }) => rest),
    })),
  };
}

export async function inspectUrl(ctx: OpsContext, p: { site?: string; url: string }) {
  const site = findSite(ctx.config, p.site);
  if (!ctx.clients.gsc || !site.gscProperty) throw new SearchkeepError('not_configured', 'Search Console is not configured for this site.');
  const url = /^https?:\/\//i.test(p.url) ? p.url : pageToUrl(p.url.startsWith('/') ? p.url : `/${p.url}`, site.domain);
  const result = await ctx.clients.gsc.inspectUrl(site.gscProperty, url);
  return {
    site: site.id,
    ...result,
    notes: ['Live call to the Search Console URL Inspection API (about 2,000 calls per property per day).'],
  };
}

export async function listSitemaps(ctx: OpsContext, p: { site?: string; live?: boolean }) {
  const site = findSite(ctx.config, p.site);
  if (p.live) {
    if (!ctx.clients.gsc || !site.gscProperty)
      throw new SearchkeepError('not_configured', 'Search Console is not configured for this site.');
    const maps = await ctx.clients.gsc.listSitemaps(site.gscProperty);
    await ctx.store.replaceSitemaps(site.id, 'gsc', maps);
    return { site: site.id, live: true, sitemaps: maps, notes: [SITEMAP_INDEXED_NOTE] };
  }
  return { site: site.id, live: false, sitemaps: await ctx.store.listSitemaps(site.id, 'gsc'), notes: [SITEMAP_INDEXED_NOTE] };
}

const SITEMAP_INDEXED_NOTE =
  "Google's Sitemaps API no longer reports how many URLs are indexed (indexed is null); index_coverage inspects the sitemaps' URLs and counts them.";

export interface IndexCoverageParams {
  site?: string;
  /** Only URLs whose coverage state contains this text, e.g. "Crawled - currently not indexed". */
  coverageState?: string;
  /** Only URLs with this verdict: PASS (indexed), NEUTRAL (excluded), FAIL (error), PENDING (not inspected yet), ERROR (inspection failed). */
  verdict?: string;
  /** Only URLs with rich result (structured data) issues. */
  richResultIssues?: boolean;
  /** Coverage changes of the last this many days. Default 7. */
  changedDays?: number;
  limit?: number;
}

const VERDICTS = ['PASS', 'NEUTRAL', 'FAIL', 'PENDING', 'ERROR'];

/** Drops empty fields so long URL lists stay compact. */
function compactRow(r: IndexStatusRow): Partial<IndexStatusRow> {
  return Object.fromEntries(
    Object.entries(r).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0)),
  ) as Partial<IndexStatusRow>;
}

/**
 * Index coverage from the stored URL Inspection snapshot of the sitemaps' URLs: how many are
 * indexed, why the others are not, rich result (structured data) problems, and recent changes.
 */
export async function indexCoverage(ctx: OpsContext, p: IndexCoverageParams) {
  const site = findSite(ctx.config, p.site);
  const verdict = p.verdict?.toUpperCase();
  if (verdict && !VERDICTS.includes(verdict)) throw new SearchkeepError('bad_request', `verdict must be one of ${VERDICTS.join(', ')}.`);
  const now = ctx.now ? ctx.now() : new Date();
  const changedDays = Math.max(1, Math.min(365, Math.floor(p.changedDays ?? 7)));
  const res = await ctx.store.indexCoverage({
    siteId: site.id,
    ...(p.coverageState ? { coverageState: p.coverageState } : {}),
    ...(verdict ? { verdict } : {}),
    ...(p.richResultIssues ? { richResultIssues: true } : {}),
    changedSince: new Date(now.getTime() - changedDays * 86_400_000).toISOString(),
    limit: clampLimit(p.limit, 50),
  });
  const count = (v: string) => res.states.filter((s) => s.verdict === v).reduce((t, s) => t + s.urls, 0);
  const t = res.totals;
  const perDay = ctx.config.gsc.inspectionsPerDay;
  const notes: string[] = [];
  if (!site.gscProperty || !ctx.clients.gsc) notes.push('Search Console is not configured for this site.');
  else if (perDay === 0) notes.push('Index coverage is off: GSC_INSPECTIONS_PER_DAY is 0.');
  else if (t.urls === 0)
    notes.push(
      'No URLs tracked yet. They come from the sitemaps Search Console knows (see list_sitemaps), read once a day; the sync then inspects them with the calls it has left over.',
    );
  else if (t.inspected < t.urls)
    notes.push(`${t.urls - t.inspected} of ${t.urls} URLs are not inspected yet; up to ${perDay} are inspected per day.`);
  if (t.urls >= MAX_INDEX_URLS) notes.push(`Only the first ${MAX_INDEX_URLS.toLocaleString('en-US')} sitemap URLs are tracked.`);
  notes.push(
    `A snapshot, not live: each URL is inspected again after about ${REINSPECT_DAYS} days (oldest first), up to GSC_INSPECTIONS_PER_DAY (${perDay}) per site and day. inspect_url shares the URL Inspection quota (about 2,000 per property and day).`,
  );
  return {
    site: site.id,
    totals: {
      urls: t.urls,
      inspected: t.inspected,
      indexed: count('PASS'),
      notIndexed: count('NEUTRAL') + count('FAIL'),
      pending: t.urls - t.inspected,
      errors: t.errors,
      oldestInspectedAt: t.oldestInspectedAt,
      newestInspectedAt: t.newestInspectedAt,
    },
    states: res.states,
    richResults: res.richResults,
    urls: res.urls.map(compactRow),
    changes: res.changes,
    notes,
  };
}

export async function submitSitemap(ctx: OpsContext, p: { site?: string; sitemapUrl: string }) {
  if (!ctx.config.enableWrites) {
    throw new SearchkeepError(
      'writes_disabled',
      'Writes are disabled. Set the ENABLE_WRITES secret to "true" and give the service account Full permission in Search Console.',
    );
  }
  const site = findSite(ctx.config, p.site);
  if (!ctx.clients.gsc || !site.gscProperty) throw new SearchkeepError('not_configured', 'Search Console is not configured for this site.');
  if (!/^https:\/\//i.test(p.sitemapUrl)) throw new SearchkeepError('bad_request', 'sitemapUrl must be an absolute https URL.');
  await ctx.clients.gsc.submitSitemap(site.gscProperty, p.sitemapUrl);
  return { site: site.id, submitted: p.sitemapUrl };
}

export interface SetupCheck {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error' | 'skipped';
  detail?: string;
}

/**
 * Everything an agent (or a human) needs to verify a deployment. Never returns
 * secret values — only whether they are present and whether probes succeed.
 */
export async function setupStatus(ctx: OpsContext, p: { readiness: ReadinessReport; probe?: boolean }) {
  const { config } = ctx;
  const checks: SetupCheck[] = [];
  const add = (c: SetupCheck) => checks.push(c);
  for (const c of p.readiness.checks)
    add({ id: `readiness.${c.id}`, label: c.label, status: c.ok ? 'ok' : 'error', ...(c.detail ? { detail: c.detail } : {}) });
  for (const e of config.errors) add({ id: 'config', label: 'Configuration', status: 'error', detail: e });
  add({
    id: 'config.sites',
    label: 'At least one site or app is configured',
    status: config.sites.length > 0 || config.apps.length > 0 ? 'ok' : 'error',
    ...(config.sites.length || config.apps.length
      ? {}
      : { detail: 'Add a site or an app in the dashboard (Settings), or set the SITES or APPS secret.' }),
  });
  add({ id: 'config.cloudflare_account', label: 'CLOUDFLARE_ACCOUNT_ID is set', status: config.cloudflare.accountId ? 'ok' : 'error' });
  add({ id: 'config.cloudflare_token', label: 'CLOUDFLARE_API_TOKEN is set', status: config.cloudflare.apiToken ? 'ok' : 'error' });
  const anyGsc = config.sites.some((s) => s.gscProperty);
  const anyBing = config.sites.some((s) => s.bingSiteUrl);
  add({
    id: 'config.gsc',
    label: 'Search Console credentials (GSC_CLIENT_EMAIL, GSC_PRIVATE_KEY)',
    status: !anyGsc ? 'skipped' : config.gsc.clientEmail && config.gsc.privateKey ? 'ok' : 'error',
    ...(!anyGsc ? { detail: 'No site has gscProperty.' } : {}),
  });
  add({
    id: 'config.bing',
    label: 'Bing Webmaster Tools API key (BING_API_KEY)',
    status: !anyBing ? 'skipped' : config.bing.apiKey ? 'ok' : 'error',
    ...(!anyBing ? { detail: 'No site has bingSiteUrl.' } : {}),
  });
  const anyApple = config.apps.some((a) => a.appleId);
  const anyPlay = config.apps.some((a) => a.playPackage);
  const ascSet = [config.asc.keyId, config.asc.issuerId, config.asc.privateKey].filter(Boolean).length;
  add({
    id: 'config.asc',
    label: 'App Store Connect key (ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY; Sales and Reports role)',
    status: !anyApple ? 'skipped' : ascSet === 3 ? 'ok' : 'error',
    ...(!anyApple ? { detail: 'No app has an App Store Apple ID.' } : ascSet === 3 ? {} : { detail: 'Set all three secrets.' }),
  });
  if (anyApple)
    add({
      id: 'config.asc_vendor',
      label: 'App Store Sales and Trends (ASC_VENDOR_NUMBER, optional)',
      status: config.asc.vendorNumber ? 'ok' : 'warn',
      ...(config.asc.vendorNumber
        ? {}
        : {
            detail:
              "Optional: without it, revenue per product is Apple's USD estimate only. For exact revenue per product in local currencies, prices, refunds and new versus renewal subscription proceeds, copy the vendor number from App Store Connect → Payments and Financial Reports (shown next to your legal entity name) and set it as the ASC_VENDOR_NUMBER secret. The existing Sales and Reports key can read Sales and Trends.",
          }),
    });
  add({
    id: 'config.play',
    label: 'Google Play reports (PLAY_REPORTS_BUCKET and a service account)',
    status: !anyPlay ? 'skipped' : config.play.bucket && config.play.clientEmail && config.play.privateKey ? 'ok' : 'error',
    ...(!anyPlay
      ? { detail: 'No app has a Google Play package name.' }
      : !config.play.bucket
        ? { detail: 'Set PLAY_REPORTS_BUCKET to the Cloud Storage bucket of your Play Console reports.' }
        : !(config.play.clientEmail && config.play.privateKey)
          ? { detail: 'Set GSC_CLIENT_EMAIL and GSC_PRIVATE_KEY (or PLAY_CLIENT_EMAIL and PLAY_PRIVATE_KEY).' }
          : {}),
  });
  if (anyPlay)
    add({
      id: 'config.play_metadata',
      label: 'Google Play store listing snapshots (PLAY_METADATA, opt-in)',
      status: config.play.metadata ? 'ok' : 'skipped',
      detail: config.play.metadata
        ? 'On: titles, descriptions, tracks and release notes are read daily through an edit that is deleted, never committed.'
        : 'Off: app_changes has no Google Play changes. Set PLAY_METADATA=true to read store listings and tracks daily (needs the Android Publisher API; see probe.play_metadata once on).',
    });
  if (anyApple) {
    const a = config.appleAds;
    const set = [a.clientId, a.teamId, a.keyId, a.privateKey].filter(Boolean).length;
    add({
      id: 'config.apple_ads',
      label: 'Apple Ads (APPLE_ADS_CLIENT_ID, APPLE_ADS_TEAM_ID, APPLE_ADS_KEY_ID, APPLE_ADS_PRIVATE_KEY; optional)',
      status: set === 4 ? 'ok' : set === 0 ? 'skipped' : 'error',
      detail:
        set === 4
          ? 'Set: search terms, impression share and search popularity of your own campaigns.'
          : set === 0
            ? 'Off: app_ads answers "not configured". Set the four secrets of an API user with the API Account Read Only role to turn it on.'
            : 'Set all four APPLE_ADS_* secrets (client id, team id, key id, private key).',
    });
  }
  if (config.appStorePublic)
    add({
      id: 'config.app_store_public',
      label: 'App Store public feeds (opt-in plugin)',
      status: 'ok',
      detail: "On: reads Apple's public charts and ratings and keeps only your own apps' position and rating.",
    });
  add({
    id: 'config.writes',
    label: 'Writes to external systems',
    status: 'ok',
    detail: config.enableWrites ? 'Enabled (submit_sitemap and reply_review allowed).' : 'Disabled (read-only, default).',
  });
  add({
    id: 'config.alerts',
    label: 'Alerts (ALERT_WEBHOOK_URL, opt-in)',
    status: config.alerts.webhookUrl ? 'ok' : 'skipped',
    detail: config.alerts.webhookUrl
      ? 'On: posted to your webhook when syncing keeps failing or locks, clicks drop sharply, or an app gets a low-star review. Send a test from Settings → Alerts.'
      : 'Off. To get problems pushed to your phone, set ALERT_WEBHOOK_URL to a webhook that takes JSON with title and body, for example an Echobell channel (see Settings → Alerts).',
  });
  if (anyPlay)
    add({
      id: 'config.play_reviews_api',
      label: 'Google Play reviews through the API (PLAY_REVIEWS_API, opt-in)',
      status: config.play.reviewsApi ? 'ok' : 'skipped',
      detail: config.play.reviewsApi
        ? 'On: the last week of reviews every 4 hours, ahead of the monthly files.'
        : 'Off: Google Play reviews come from the monthly files, 3-7 days late. Set PLAY_REVIEWS_API=true for the last week every 4 hours (the service account needs "Reply to reviews", which also allows replies).',
    });
  if (config.enableWrites && (anyApple || anyPlay)) {
    const appleReplies = Boolean(config.asc.replyKeyId && config.asc.replyPrivateKey);
    add({
      id: 'config.review_replies',
      label: 'reply_review can post',
      status: (anyApple && !appleReplies) || (anyPlay && !config.play.reviewsApi) ? 'warn' : 'ok',
      detail: [
        anyApple
          ? appleReplies
            ? 'App Store: with the ASC_REPLY_* key.'
            : 'App Store: no reply key. In App Store Connect → Users and Access → Integrations → App Store Connect API, generate a key with the Customer Support role and set ASC_REPLY_KEY_ID and ASC_REPLY_PRIVATE_KEY (ASC_ISSUER_ID is shared). It is used only by reply_review.'
          : '',
        anyPlay
          ? config.play.reviewsApi
            ? 'Google Play: through the Android Publisher API.'
            : 'Google Play: set PLAY_REVIEWS_API=true and grant the service account "Reply to reviews" in the Play Console.'
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  if (p.probe !== false) {
    // The probes call different APIs and do not depend on each other: they run at the same time,
    // so the Settings page waits for the slowest one instead of the sum (a dozen calls of up to
    // a few seconds each). Their checks keep this order.
    const probes: Array<Promise<SetupCheck>> = [];
    const probe = (id: string, label: string, fn: () => Promise<SetupCheck['status'] | [SetupCheck['status'], string]>) => {
      probes.push(
        (async (): Promise<SetupCheck> => {
          try {
            const res = await fn();
            const [status, detail] = Array.isArray(res) ? res : [res, undefined];
            return { id, label, status, ...(detail ? { detail } : {}) };
          } catch (err) {
            return { id, label, status: 'error', detail: safeMessage(err) };
          }
        })(),
      );
    };
    const { gsc, bing, cloudflare, asc, play } = ctx.clients;
    if (asc && anyApple) {
      probe('probe.asc', 'App Store Connect key can see each app', async () => {
        const apps = await asc.listApps();
        const missing = config.apps.filter((a) => a.appleId && !apps.some((x) => x.id === a.appleId));
        if (missing.length)
          return ['error', `Not visible to the App Store Connect key: ${missing.map((a) => `${a.name} (${a.appleId})`).join(', ')}.`];
        return 'ok';
      });
    }
    if (asc?.listingSnapshot && anyApple) {
      probe('probe.asc_metadata', 'App Store Connect key can read app versions and listings', async () => {
        const app = config.apps.find((a) => a.appleId)!;
        try {
          await asc.listingSnapshot!(app.appleId!);
          return 'ok';
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401))
            return [
              'warn',
              `The App Store Connect key may not read ${app.name}'s versions and listings, so app_changes has no App Store changes. Apple offers no read-only role for app metadata: in App Store Connect → Users and Access → Integrations → App Store Connect API, the key's role must give access to App Information for this app (check the key's role and app access). Everything else syncs without it.`,
            ];
          throw err;
        }
      });
    }
    if (play && anyPlay && config.play.clientEmail && config.play.privateKey) {
      probe('probe.play_vitals', 'Service account can read Google Play crash and ANR rates', async () => {
        const app = config.apps.find((a) => a.playPackage)!;
        const today = toIsoDate(ctx.now ? ctx.now() : new Date());
        try {
          const rows = await play.vitals(app.playPackage!, 'crash', { start: addDays(today, -9), end: addDays(today, -2) });
          return rows.length
            ? 'ok'
            : [
                'ok',
                `Readable, but Google has no crash rates for ${app.name} in the last week: the Reporting API computes them only above a minimum number of daily users. Crash counts still come from the monthly crash files.`,
              ];
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401))
            return [
              'warn',
              `Crash and ANR rates stay empty: in Google Cloud, enable the "Google Play Developer Reporting API" in the service account's project, and in the Play Console → Users and permissions → ${config.play.clientEmail} make sure it has "View app information (read-only)" for the app (${safeMessage(err)}).`,
            ];
          throw err;
        }
      });
    }
    if (play && anyPlay && config.play.reviewsApi) {
      probe('probe.play_reviews', 'Service account can read Google Play reviews (PLAY_REVIEWS_API)', async () => {
        const app = config.apps.find((a) => a.playPackage)!;
        if (!play.listReviews) return ['warn', 'This deployment does not read Google Play reviews through the API.'];
        try {
          await play.listReviews(app.playPackage!);
          return 'ok';
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401))
            return [
              'warn',
              `The service account may not read ${app.name}'s reviews. Enable the "Google Play Android Developer API" in its Google Cloud project, and in the Play Console → Users and permissions → ${config.play.clientEmail ?? 'the service account'} → App permissions turn on "Reply to reviews" (Google offers no read-only permission for this API). Reviews still come from the monthly files.`,
            ];
          throw err;
        }
      });
    }
    if (play && anyPlay && config.play.metadata) {
      probe('probe.play_metadata', 'Service account can read Google Play store listings (PLAY_METADATA)', async () => {
        const app = config.apps.find((a) => a.playPackage)!;
        if (!play.listingSnapshot) return ['warn', 'This deployment does not read Google Play store listings.'];
        try {
          await play.listingSnapshot(app.playPackage!);
          return 'ok';
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401))
            return [
              'warn',
              `The service account may not read ${app.name}'s store listing through the Android Publisher API. In Google Cloud, enable the "Google Play Android Developer API" for the service account's project; in the Play Console → Users and permissions → ${config.play.clientEmail ?? 'the service account'} → App permissions, grant "View app information (read-only)" for the app. Searchkeep opens an edit, reads it and deletes it, never committing it; opening an edit closes any other edit the same service account has open, so use a service account your release tooling does not use (PLAY_CLIENT_EMAIL).`,
            ];
          throw err;
        }
      });
    }
    if (ctx.clients.appleAds && anyApple) {
      const ads = ctx.clients.appleAds;
      probe('probe.apple_ads', 'Apple Ads credentials work and are read-only', async () => {
        try {
          const accounts = await ads.accounts();
          if (accounts.length === 0)
            return [
              'warn',
              'The Apple Ads credentials see no ad account: invite the API user to the account in ads.apple.com → Account Settings → User Management.',
            ];
          const writable = accounts.filter((x) => x.roles.some((role) => APPLE_ADS_WRITE_ROLES.includes(role)));
          if (writable.length)
            return [
              'warn',
              `The Apple Ads API user can change campaigns in ${writable.map((x) => x.name || x.id).join(', ')} (${[...new Set(writable.flatMap((x) => x.roles))].join(', ')}). Searchkeep only reads: in ads.apple.com → Account Settings → User Management, give it the API Account Read Only role.`,
            ];
          return 'ok';
        } catch (err) {
          if (err instanceof SourceError && (err.status === 400 || err.status === 401 || err.status === 403))
            return [
              'warn',
              `Apple Ads refused the credentials (${safeMessage(err)}). Check APPLE_ADS_CLIENT_ID, APPLE_ADS_TEAM_ID and APPLE_ADS_KEY_ID against ads.apple.com → Account Settings → API, and that APPLE_ADS_PRIVATE_KEY is the private key of the uploaded public key.`,
            ];
          throw err;
        }
      });
    }
    if (asc?.salesReport && anyApple && config.asc.vendorNumber) {
      probe('probe.asc_sales', 'App Store Connect key can read Sales and Trends', async () => {
        const day = addDays(toIsoDate(ctx.now ? ctx.now() : new Date()), -3);
        try {
          await asc.salesReport!(config.asc.vendorNumber!, day, () => undefined);
          return 'ok';
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401))
            return [
              'warn',
              'The App Store Connect key may not read Sales and Trends. In App Store Connect → Users and Access → Integrations → App Store Connect API, use a key with the Sales and Reports (or Finance) role for ASC_KEY_ID, ASC_ISSUER_ID and ASC_PRIVATE_KEY, and check ASC_VENDOR_NUMBER matches Payments and Financial Reports.',
            ];
          if (err instanceof SourceError && err.status === 400)
            return ['warn', `Apple refused the Sales and Trends request (${safeMessage(err)}). Check ASC_VENDOR_NUMBER.`];
          throw err;
        }
      });
    }
    if (play && anyPlay && config.play.bucket) {
      probe('probe.play', 'Service account can read the Play Console reports', async () => {
        const pkg = config.apps.find((a) => a.playPackage)!.playPackage!;
        const files = await play.listObjects(config.play.bucket!, `stats/installs/installs_${pkg}_`);
        if (files.length === 0)
          return [
            'warn',
            `No report files for ${pkg} yet. The Play Console writes them within a day or two; access granted to a new service account can take up to 24 hours.`,
          ];
        return 'ok';
      });
      // Revenue and subscriptions (ADR 0010) need "View financial data"; the rest works without it.
      // Any account with access to the bucket can list the financial files: only reading one tells.
      probe('probe.play_finance', 'Service account can read Google Play revenue and subscriptions', async () => {
        const denied: [SetupCheck['status'], string] = [
          'warn',
          `Google Play revenue and subscriptions stay empty: in the Play Console → Users and permissions → ${config.play.clientEmail ?? 'the service account'}, turn on "View financial data, orders and cancellation survey responses" under Account permissions. Everything else syncs without it.`,
        ];
        const bucket = config.play.bucket!;
        try {
          let files = await play.listObjects(bucket, 'earnings/earnings_');
          if (files.length === 0) files = await play.listObjects(bucket, 'financial-stats/subscriptions/');
          // No financial file yet (nothing sold so far): nothing to try.
          if (files.length === 0) return 'ok';
          return (await play.canRead(bucket, files[0]!.name)) ? 'ok' : denied;
        } catch (err) {
          if (err instanceof SourceError && (err.status === 403 || err.status === 401)) return denied;
          throw err;
        }
      });
    }
    if (cloudflare) {
      probe('probe.cloudflare_token', 'Cloudflare API token is active', async () => {
        const v = await cloudflare.verifyToken();
        return v.active ? 'ok' : ['error', v.message ?? 'Token is not active.'];
      });
    }
    if (gsc && anyGsc) {
      probe('probe.gsc', 'Service account can read each GSC property', async () => {
        const props = await gsc.listProperties();
        const missing = config.sites.filter((s) => s.gscProperty && !props.some((x) => x.siteUrl === s.gscProperty));
        if (missing.length)
          return [
            'error',
            `Not visible to the service account: ${missing.map((s) => s.gscProperty).join(', ')}. Add ${config.gsc.clientEmail} as a Restricted user in Search Console.`,
          ];
        return 'ok';
      });
    }
    if (bing && anyBing) {
      probe('probe.bing', 'Bing API key can read each site', async () => {
        const sites = await bing.getUserSites();
        const norm = (u: string) => u.toLowerCase().replace(/\/+$/, '');
        const missing = config.sites.filter((s) => s.bingSiteUrl && !sites.some((x) => norm(x.url) === norm(s.bingSiteUrl!)));
        if (missing.length) return ['error', `Not found in Bing Webmaster Tools: ${missing.map((s) => s.bingSiteUrl).join(', ')}.`];
        return 'ok';
      });
    }
    for (const check of await Promise.all(probes)) add(check);
  }

  const runs = await ctx.store.listSyncRuns(5);
  const last = runs[0];
  add({
    id: 'sync.last_run',
    label: 'Most recent sync',
    status: !last
      ? 'warn'
      : last.status === 'ok' || last.status === 'skipped'
        ? 'ok'
        : last.status === 'partial'
          ? 'warn'
          : last.status === 'running'
            ? 'warn'
            : 'error',
    detail: last
      ? `${last.status} at ${last.finishedAt ?? last.startedAt}; ${last.rowsWritten} rows written${last.message ? `; ${last.message}` : ''}`
      : 'No sync has run yet. Trigger one from the dashboard or with POST /api/sync.',
  });
  const progress = await syncProgress(ctx);
  add({
    id: 'sync.progress',
    label: 'Initial sync and history',
    status: progress.summary.issues > 0 ? 'warn' : 'ok',
    detail: describeProgress(progress),
  });
  const errors = checks.filter((c) => c.status === 'error').length;
  return {
    state: p.readiness.state,
    ok: p.readiness.state === 'ready' && errors === 0,
    summary: errors === 0 ? 'All checks passed.' : `${errors} check(s) need attention.`,
    checks,
    sites: config.sites.map((s) => ({ id: s.id, domain: s.domain, sources: sourcesOf(ctx, s) })),
    apps: config.apps.map((a) => ({ id: a.id, name: a.name, stores: appStoresOf(ctx, a) })),
    coverage: await ctx.store.coverage(),
    syncProgress: progress,
    recentSyncs: runs.map((r) => ({
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      trigger: r.trigger,
      status: r.status,
      rowsWritten: r.rowsWritten,
      message: r.message,
    })),
  };
}

/** One sentence on where the sync stands, for `setup_status`. */
export function describeProgress(p: SyncProgressReport): string {
  const today = p.checkedAt.slice(0, 10);
  const parts: string[] = [];
  const apps = p.summary.apps ?? 0;
  if (p.summary.sites === 0 && apps === 0) parts.push('No sites or apps to sync.');
  else if (p.phase === 'done') parts.push('Everything is synced; new days arrive with the daily increments.');
  else {
    const what = [
      ...(p.summary.sites ? [`${p.summary.sitesWithRecentData} of ${p.summary.sites} site${p.summary.sites === 1 ? '' : 's'}`] : []),
      ...(apps ? [`${p.summary.appsWithRecentData} of ${apps} app${apps === 1 ? '' : 's'}`] : []),
    ];
    parts.push(`Latest days are in for ${what.join(' and ')}; history is ${p.summary.historyPercent}% synced.`);
  }
  for (const x of p.paused) parts.push(`${SOURCE_NAMES[x.source]} is paused until ${formatUntil(x.until, today)} (rate limited).`);
  if (p.writeBudget.reached && p.phase !== 'done') parts.push('History continues after 00:00 UTC (daily write budget reached).');
  if (p.summary.issues > 0)
    parts.push(
      `${p.summary.issues} dataset${p.summary.issues === 1 ? '' : 's'} failed and will be retried; see syncProgress for the errors.`,
    );
  return parts.join(' ');
}

/** Dashboard home: headline numbers and trends for one site. */
export async function overview(ctx: OpsContext, p: CommonParams) {
  const r = await resolve(ctx, { ...p, searchType: 'web' }, { days: 28 });
  const prev = previousPeriod(r.range);
  const sources: SearchSource[] = ['gsc', 'bing'];
  const perSource = await Promise.all(
    sources.map(async (source) => {
      const base = { siteId: r.site.id, source, filters: { brand: r.brand } } as const;
      const [cur, before, daily] = await Promise.all([
        ctx.store.queryPerformance({ ...base, range: r.range, dimensions: [], limit: 1 }),
        ctx.store.queryPerformance({ ...base, range: prev, dimensions: [], limit: 1 }),
        ctx.store.queryPerformance({
          ...base,
          range: { start: prev.start, end: r.range.end },
          dimensions: [source === 'bing' ? 'week' : 'date'],
          orderBy: 'date',
          order: 'asc',
          // This period and the one before it, up to the longest window each.
          limit: 2 * MAX_SERIES_ROWS,
        }),
      ]);
      return { source, current: cur[0] ?? metrics(0, 0, null), previous: before[0] ?? metrics(0, 0, null), series: daily };
    }),
  );
  // Crawler data is fresher than GSC: same window length, ending at its own latest date.
  const crawlers = await aiCrawlers(ctx, {
    ...(p.site ? { site: p.site } : {}),
    days: rangeLength(r.range),
    groupBy: ['crawler'],
    limit: 10,
  });
  return {
    site: r.site.id,
    range: r.range,
    previousRange: prev,
    brand: r.brand,
    search: perSource,
    crawlers: { total: crawlers.totalRequests, top: crawlers.rows },
    notes: r.notes,
  };
}

type Discovery<T> = { ok: true; items: T[] } | { ok: false; reason: string };

async function discover<T>(enabled: boolean, reason: string, fn: () => Promise<T[]>): Promise<Discovery<T>> {
  if (!enabled) return { ok: false, reason };
  try {
    return { ok: true, items: await fn() };
  } catch (err) {
    return { ok: false, reason: safeMessage(err) };
  }
}

/**
 * Runs `fn` for every account and tags each item with its account. Succeeds when at least one
 * account answered; fails with the first error otherwise.
 */
async function perAccount<T>(
  accounts: Array<{ id: string; name: string | null }>,
  fn: (accountId: string) => Promise<T[]>,
): Promise<Array<T & { accountId: string; accountName: string | null }>> {
  const results = await Promise.allSettled(accounts.map((a) => fn(a.id)));
  const out: Array<T & { accountId: string; accountName: string | null }> = [];
  let firstError: unknown = null;
  results.forEach((r, i) => {
    const a = accounts[i]!;
    if (r.status === 'fulfilled') for (const item of r.value) out.push({ ...item, accountId: a.id, accountName: a.name });
    else firstError ??= r.reason;
  });
  if (firstError && results.every((r) => r.status === 'rejected')) throw firstError;
  return out;
}

/**
 * Lists what the configured credentials can see, so the dashboard can offer
 * choices instead of asking for identifiers. Every part degrades gracefully.
 * Cloudflare zones and Web Analytics sites come from every account the API token
 * can read (a user token can cover several), CLOUDFLARE_ACCOUNT_ID first.
 */
export async function discoverSources(ctx: OpsContext) {
  const { gsc, bing, cloudflare } = ctx.clients;
  const accountId = ctx.config.cloudflare.accountId;
  const accounts = await cloudflareAccounts(cloudflare, accountId);
  const cfReason = 'CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID is not set.';
  const [gscProperties, bingSites, zones, webAnalytics] = await Promise.all([
    discover(Boolean(gsc), 'Search Console credentials (GSC_CLIENT_EMAIL, GSC_PRIVATE_KEY) are not set.', () => gsc!.listProperties()),
    discover(Boolean(bing), 'BING_API_KEY is not set.', () => bing!.getUserSites()),
    discover(Boolean(cloudflare?.listZones && accounts.length), cfReason, () => perAccount(accounts, (id) => cloudflare!.listZones!(id))),
    discover(Boolean(cloudflare?.listWebAnalyticsSites && accounts.length), cfReason, () =>
      perAccount(accounts, (id) => cloudflare!.listWebAnalyticsSites!(id)),
    ),
  ]);
  return { gscProperties, bingSites, zones, webAnalytics, cloudflareAccountId: accountId };
}

/** CLOUDFLARE_ACCOUNT_ID first, then the other accounts the token can read (if it may list them). */
async function cloudflareAccounts(
  cloudflare: SourceClients['cloudflare'],
  accountId: string | null,
): Promise<Array<{ id: string; name: string | null }>> {
  const out: Array<{ id: string; name: string | null }> = accountId ? [{ id: accountId, name: null }] : [];
  if (!cloudflare?.listAccounts) return out;
  try {
    for (const a of await cloudflare.listAccounts()) {
      const known = out.find((o) => o.id === a.id);
      if (known) known.name = a.name;
      else out.push({ id: a.id, name: a.name });
    }
  } catch {
    // An account-owned token cannot list accounts: fall back to CLOUDFLARE_ACCOUNT_ID.
  }
  return out;
}
