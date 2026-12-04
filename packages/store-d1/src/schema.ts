/**
 * D1 schema. Generate a migration after changing it:
 *   pnpm --filter @searchkeep/store-d1 run db:generate
 * Migrations are forward-only and must apply cleanly on the previous release's
 * database (CI checks this).
 */
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const meta = sqliteTable('meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull().default(now),
});

export const sites = sqliteTable('sites', {
  id: text('id').primaryKey(),
  domain: text('domain').notNull(),
  createdAt: text('created_at').notNull().default(now),
});

/** Normalized page keys (see core `normalizePage`). */
export const pages = sqliteTable(
  'pages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    siteId: text('site_id').notNull(),
    path: text('path').notNull(),
  },
  (t) => [uniqueIndex('pages_site_path').on(t.siteId, t.path)],
);

export const queries = sqliteTable(
  'queries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    siteId: text('site_id').notNull(),
    text: text('text').notNull(),
    isBrand: integer('is_brand').notNull().default(0),
    /** Brand regex the flag was computed with; null = never classified. */
    brandVersion: text('brand_version'),
  },
  (t) => [uniqueIndex('queries_site_text').on(t.siteId, t.text), index('queries_site_version').on(t.siteId, t.brandVersion)],
);

/**
 * Unified search fact table (GSC daily, Bing weekly). `page_id` / `query_id`
 * are 0 when the row has no such dimension. Positions are impression-weighted
 * sums: avg = position_sum / impressions. `source` is `gsc` (web search),
 * `bing`, or `gsc:<type>` for the other Search Console search types
 * (`gsc:image`, `gsc:video`, `gsc:news`, `gsc:discover`, `gsc:googleNews`, `gsc:webMultimodal`).
 */
export const searchFacts = sqliteTable(
  'search_facts',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    date: text('date').notNull(),
    pageId: integer('page_id').notNull().default(0),
    queryId: integer('query_id').notNull().default(0),
    clicks: integer('clicks').notNull(),
    impressions: integer('impressions').notNull(),
    positionSum: real('position_sum'),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.source, t.kind, t.date, t.pageId, t.queryId] }),
    index('search_facts_page').on(t.siteId, t.source, t.pageId),
    index('search_facts_query').on(t.siteId, t.source, t.queryId),
  ],
);

/** Raw GSC country × device rows. */
export const searchBreakdowns = sqliteTable(
  'search_breakdowns',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    date: text('date').notNull(),
    country: text('country').notNull(),
    device: text('device').notNull(),
    clicks: integer('clicks').notNull(),
    impressions: integer('impressions').notNull(),
    positionSum: real('position_sum'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.source, t.date, t.country, t.device] })],
);

/** Raw Cloudflare AI crawler requests per day, crawler, page and status. */
export const aiCrawlerRequests = sqliteTable(
  'ai_crawler_requests',
  {
    siteId: text('site_id').notNull(),
    date: text('date').notNull(),
    crawler: text('crawler').notNull(),
    operator: text('operator').notNull(),
    purpose: text('purpose').notNull(),
    pageId: integer('page_id').notNull(),
    status: integer('status').notNull(),
    requests: integer('requests').notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.date, t.crawler, t.pageId, t.status] }), index('ai_crawler_page').on(t.siteId, t.pageId)],
);

/** Raw Cloudflare search engine crawler requests (Googlebot, Bingbot, ...), shaped like `ai_crawler_requests`. */
export const searchCrawlerRequests = sqliteTable(
  'search_crawler_requests',
  {
    siteId: text('site_id').notNull(),
    date: text('date').notNull(),
    crawler: text('crawler').notNull(),
    operator: text('operator').notNull(),
    purpose: text('purpose').notNull(),
    pageId: integer('page_id').notNull(),
    status: integer('status').notNull(),
    requests: integer('requests').notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.date, t.crawler, t.pageId, t.status] }), index('search_crawler_page').on(t.siteId, t.pageId)],
);

/**
 * GSC search appearance per day (rich results, videos, AMP, ...). Search Console
 * reports it on its own, never together with query, page, country or device.
 * `source` follows `search_facts` (`gsc` = web search).
 */
export const searchAppearances = sqliteTable(
  'search_appearances',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    date: text('date').notNull(),
    appearance: text('appearance').notNull(),
    clicks: integer('clicks').notNull(),
    impressions: integer('impressions').notNull(),
    positionSum: real('position_sum'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.source, t.date, t.appearance] })],
);

/**
 * Google's branded / non-branded split of GSC web search per day (the Search Analytics
 * API's `brandedClassification`, `BRANDED` or `NON_BRANDED`). Like search appearance it is
 * reported on its own. `source` follows `search_facts` (`gsc` = web search).
 */
export const searchBranded = sqliteTable(
  'search_branded',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    date: text('date').notNull(),
    branded: text('branded').notNull(),
    clicks: integer('clicks').notNull(),
    impressions: integer('impressions').notNull(),
    positionSum: real('position_sum'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.source, t.date, t.branded] })],
);

/**
 * Opt-in (GSC_SEGMENT_SITES) GSC rows of one query or one page split by country
 * and device. `kind` is `query` (item_id = queries.id) or `page` (item_id = pages.id).
 */
export const searchSegments = sqliteTable(
  'search_segments',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    date: text('date').notNull(),
    itemId: integer('item_id').notNull(),
    country: text('country').notNull(),
    device: text('device').notNull(),
    clicks: integer('clicks').notNull(),
    impressions: integer('impressions').notNull(),
    positionSum: real('position_sum'),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.source, t.kind, t.date, t.itemId, t.country, t.device] }),
    index('search_segments_item').on(t.siteId, t.source, t.kind, t.itemId),
  ],
);

/**
 * Index coverage snapshot: the latest URL Inspection result per URL listed in the
 * site's sitemaps. URLs are inspected in batches over days; `previous_coverage_state`
 * and `changed_at` keep the last change. URLs no sitemap listed for over a week are dropped. `rich_results` is JSON:
 * `[{"t": type, "i": [{"s": severity, "m": message}]}]`.
 */
export const indexStatus = sqliteTable(
  'index_status',
  {
    siteId: text('site_id').notNull(),
    url: text('url').notNull(),
    firstSeen: text('first_seen').notNull(),
    /** Last day a sitemap listed the URL; refreshed at most weekly, so a present URL is never more than 7 days old. */
    lastSeen: text('last_seen').notNull(),
    inspectedAt: text('inspected_at'),
    verdict: text('verdict'),
    coverageState: text('coverage_state'),
    indexingState: text('indexing_state'),
    pageFetchState: text('page_fetch_state'),
    robotsTxtState: text('robots_txt_state'),
    lastCrawlTime: text('last_crawl_time'),
    googleCanonical: text('google_canonical'),
    userCanonical: text('user_canonical'),
    crawledAs: text('crawled_as'),
    richResultsVerdict: text('rich_results_verdict'),
    richResults: text('rich_results'),
    error: text('error'),
    previousCoverageState: text('previous_coverage_state'),
    changedAt: text('changed_at'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.url] }), index('index_status_inspected').on(t.siteId, t.inspectedAt)],
);

/** Raw Cloudflare Web Analytics page loads per day, page and referrer host. */
export const webAnalytics = sqliteTable(
  'web_analytics',
  {
    siteId: text('site_id').notNull(),
    date: text('date').notNull(),
    pageId: integer('page_id').notNull(),
    refererHost: text('referer_host').notNull(),
    visits: integer('visits').notNull(),
    pageViews: integer('page_views').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.siteId, t.date, t.pageId, t.refererHost] }),
    index('web_analytics_referer').on(t.siteId, t.refererHost, t.date),
  ],
);

export const webVitals = sqliteTable(
  'web_vitals',
  {
    siteId: text('site_id').notNull(),
    date: text('date').notNull(),
    pageId: integer('page_id').notNull(),
    lcpP75: real('lcp_p75'),
    inpP75: real('inp_p75'),
    clsP75: real('cls_p75'),
    samples: integer('samples').notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.date, t.pageId] })],
);

/** AI answer citations (e.g. Bing AI Performance CSV imports). */
export const aiCitations = sqliteTable(
  'ai_citations',
  {
    siteId: text('site_id').notNull(),
    date: text('date').notNull(),
    pageId: integer('page_id').notNull(),
    surface: text('surface').notNull(),
    citations: integer('citations').notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.date, t.pageId, t.surface] })],
);

export const crawlIssues = sqliteTable(
  'crawl_issues',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    url: text('url').notNull(),
    issue: text('issue').notNull(),
    httpCode: integer('http_code'),
    detectedAt: text('detected_at'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.source, t.url, t.issue] })],
);

export const sitemaps = sqliteTable(
  'sitemaps',
  {
    siteId: text('site_id').notNull(),
    source: text('source').notNull(),
    path: text('path').notNull(),
    lastSubmitted: text('last_submitted'),
    lastDownloaded: text('last_downloaded'),
    isPending: integer('is_pending').notNull().default(0),
    errors: integer('errors').notNull().default(0),
    warnings: integer('warnings').notNull().default(0),
    submitted: integer('submitted'),
    indexed: integer('indexed'),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.source, t.path] })],
);

export const syncRuns = sqliteTable(
  'sync_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    trigger: text('trigger').notNull(),
    status: text('status').notNull(),
    rowsWritten: integer('rows_written').notNull().default(0),
    message: text('message'),
    details: text('details'),
  },
  (t) => [index('sync_runs_started').on(t.startedAt)],
);

/** Sites managed in the dashboard. Sites from the SITES secret are not stored here. */
export const siteConfigs = sqliteTable('site_configs', {
  id: text('id').primaryKey(),
  domain: text('domain').notNull(),
  gscProperty: text('gsc_property'),
  bingSiteUrl: text('bing_site_url'),
  cloudflareZoneId: text('cloudflare_zone_id'),
  webAnalyticsSiteTag: text('web_analytics_site_tag'),
  brandRegex: text('brand_regex'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
});

// ------------------------------------------------------------------ apps (ADR 0009)

/** Apps managed in the dashboard. Apps from the APPS secret are not stored here. */
export const appConfigs = sqliteTable('app_configs', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  appleId: text('apple_id'),
  playPackage: text('play_package'),
  siteId: text('site_id'),
  /** Storefronts for the opt-in public feeds, comma-separated. */
  territories: text('territories'),
  /** Framework Usage report names, JSON array. */
  frameworkReports: text('framework_reports'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
});

/**
 * Store funnel per app, store (`apple`, `play`), day, territory and source. Google Play reports
 * territories and sources separately: its rows have source `*` (per territory) or territory `*`
 * (per source); App Store rows have both. `active_devices` is a level, not a daily count.
 */
export const appStoreDaily = sqliteTable(
  'app_store_daily',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    source: text('source').notNull(),
    impressions: integer('impressions').notNull().default(0),
    impressionsUnique: integer('impressions_unique').notNull().default(0),
    pageViews: integer('page_views').notNull().default(0),
    pageViewsUnique: integer('page_views_unique').notNull().default(0),
    downloads: integer('downloads').notNull().default(0),
    redownloads: integer('redownloads').notNull().default(0),
    installs: integer('installs').notNull().default(0),
    deletions: integer('deletions').notNull().default(0),
    activeDevices: integer('active_devices').notNull().default(0),
    // ADR 0010: revenue (cents of the store's currency) and sessions, attributed like the funnel.
    purchases: integer('purchases').notNull().default(0),
    proceedsCents: integer('proceeds_cents').notNull().default(0),
    salesCents: integer('sales_cents').notNull().default(0),
    payingUsers: integer('paying_users').notNull().default(0),
    sessions: integer('sessions').notNull().default(0),
    sessionSeconds: integer('session_seconds').notNull().default(0),
    sessionDevices: integer('session_devices').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.date, t.territory, t.source] }), index('app_store_daily_date').on(t.appId, t.date)],
);

/** Google Play search terms that brought store listing visitors. */
export const appSearchTerms = sqliteTable(
  'app_search_terms',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    term: text('term').notNull(),
    visitors: integer('visitors').notNull().default(0),
    acquisitions: integer('acquisitions').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date, t.term] })],
);

/** Websites and apps (App Store Detailed reports) and UTM sources (Google Play) that sent people to the store page. */
export const appReferrers = sqliteTable(
  'app_referrers',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    kind: text('kind').notNull(),
    referrer: text('referrer').notNull(),
    pageViews: integer('page_views').notNull().default(0),
    downloads: integer('downloads').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.date, t.kind, t.referrer] })],
);

/** Average ratings per day and territory (`*` = all territories). */
export const appRatings = sqliteTable(
  'app_ratings',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    average: real('average'),
    count: integer('count'),
    dailyAverage: real('daily_average'),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.date, t.territory] })],
);

/** Store reviews, without reviewer names. `date` is the day of `created_at`. */
export const appReviews = sqliteTable(
  'app_reviews',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    id: text('id').notNull(),
    createdAt: text('created_at').notNull(),
    date: text('date').notNull(),
    rating: integer('rating').notNull(),
    title: text('title'),
    body: text('body'),
    territory: text('territory'),
    language: text('language'),
    version: text('version'),
    replied: integer('replied').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.id] }), index('app_reviews_date').on(t.appId, t.date)],
);

/** Stability per day and app version (empty version = all versions). */
export const appVitals = sqliteTable(
  'app_vitals',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    version: text('version').notNull(),
    crashRate: real('crash_rate'),
    userPerceivedCrashRate: real('user_perceived_crash_rate'),
    anrRate: real('anr_rate'),
    userPerceivedAnrRate: real('user_perceived_anr_rate'),
    distinctUsers: integer('distinct_users'),
    crashes: integer('crashes'),
    crashDevices: integer('crash_devices'),
    crashesExpanded: integer('crashes_expanded'),
    crashDevicesExpanded: integer('crash_devices_expanded'),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.date, t.version] })],
);

/** The user's own app's App Store chart position (opt-in public feeds); null = not in the chart. */
export const appChartRanks = sqliteTable(
  'app_chart_ranks',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    chart: text('chart').notNull(),
    genre: text('genre').notNull(),
    rank: integer('rank'),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date, t.territory, t.chart, t.genre] })],
);

/** Google Play subscription statistics (ADR 0010): per day, country, product and base plan. */
export const appSubscriptionsDaily = sqliteTable(
  'app_subscriptions_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    product: text('product').notNull(),
    basePlan: text('base_plan').notNull().default(''),
    newSubscriptions: integer('new_subscriptions').notNull().default(0),
    canceledSubscriptions: integer('canceled_subscriptions').notNull().default(0),
    activeSubscriptions: integer('active_subscriptions').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date, t.territory, t.product, t.basePlan] })],
);

/**
 * App Store subscription states and events per day (Analytics Reports, Standard): one row per kind,
 * metric, subscription, offer type, territory and download source (`*` for states).
 */
export const appSubscriptionMetricsDaily = sqliteTable(
  'app_subscription_metrics_daily',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    kind: text('kind').notNull(),
    date: text('date').notNull(),
    metric: text('metric').notNull(),
    metricGroup: text('metric_group').notNull().default(''),
    product: text('product').notNull(),
    offerType: text('offer_type').notNull().default(''),
    territory: text('territory').notNull(),
    source: text('source').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store, t.kind, t.date, t.metric, t.metricGroup, t.product, t.offerType, t.territory, t.source] }),
    index('app_subscription_metrics_daily_date').on(t.appId, t.kind, t.date),
  ],
);

/** App Store purchases per day, product (Content Name), purchase type and territory; USD cents (Apple's estimate). */
export const appProductsDaily = sqliteTable(
  'app_products_daily',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    product: text('product').notNull(),
    purchaseType: text('purchase_type').notNull().default(''),
    territory: text('territory').notNull(),
    purchases: integer('purchases').notNull().default(0),
    refunds: integer('refunds').notNull().default(0),
    proceedsCents: integer('proceeds_cents').notNull().default(0),
    refundProceedsCents: integer('refund_proceeds_cents').notNull().default(0),
    salesCents: integer('sales_cents').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store, t.date, t.product, t.purchaseType, t.territory] }),
    index('app_products_daily_date').on(t.appId, t.date),
  ],
);

/** App Store Sales and Trends (Summary Sales, daily) per product and price point, in the report's currencies. */
export const appSalesDaily = sqliteTable(
  'app_sales_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    sku: text('sku').notNull(),
    title: text('title').notNull().default(''),
    productType: text('product_type').notNull(),
    subscription: text('subscription').notNull().default(''),
    period: text('period').notNull().default(''),
    territory: text('territory').notNull(),
    proceedsCurrency: text('proceeds_currency').notNull(),
    customerCurrency: text('customer_currency').notNull(),
    customerPriceCents: integer('customer_price_cents').notNull().default(0),
    units: integer('units').notNull().default(0),
    refundUnits: integer('refund_units').notNull().default(0),
    proceedsCents: integer('proceeds_cents').notNull().default(0),
    refundProceedsCents: integer('refund_proceeds_cents').notNull().default(0),
    salesCents: integer('sales_cents').notNull().default(0),
  },
  (t) => [
    primaryKey({
      columns: [
        t.appId,
        t.date,
        t.sku,
        t.productType,
        t.subscription,
        t.period,
        t.territory,
        t.proceedsCurrency,
        t.customerCurrency,
        t.customerPriceCents,
      ],
    }),
    index('app_sales_daily_date').on(t.appId, t.date),
  ],
);

/** App Store funnel per page type (level `type`, Standard reports) or page type and title (level `title`, Detailed reports). */
export const appStorePagesDaily = sqliteTable(
  'app_store_pages_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    level: text('level').notNull(),
    pageType: text('page_type').notNull(),
    pageTitle: text('page_title').notNull().default(''),
    impressions: integer('impressions').notNull().default(0),
    impressionsUnique: integer('impressions_unique').notNull().default(0),
    pageViews: integer('page_views').notNull().default(0),
    pageViewsUnique: integer('page_views_unique').notNull().default(0),
    downloads: integer('downloads').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.date, t.level, t.pageType, t.pageTitle] }),
    index('app_store_pages_daily_date').on(t.appId, t.level, t.date),
  ],
);

/** App Store Opt-in: first-time downloaders per day and how many share analytics with developers. */
export const appOptInDaily = sqliteTable(
  'app_optin_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    downloadingUsers: integer('downloading_users').notNull().default(0),
    optingInUsers: integer('opting_in_users').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date] })],
);

/**
 * Framework Usage reports chosen per app: per report, day and combination of dimension values (a
 * canonical JSON object), the summed metrics (JSON object). At most 200 combinations a day.
 */
export const appFrameworkDaily = sqliteTable(
  'app_framework_daily',
  {
    appId: text('app_id').notNull(),
    report: text('report').notNull(),
    date: text('date').notNull(),
    dims: text('dims').notNull(),
    metrics: text('metrics').notNull(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.report, t.date, t.dims] }), index('app_framework_daily_date').on(t.appId, t.report, t.date)],
);

/** Apple Ads search terms of the user's own campaigns, per day, campaign, term and matching keyword. */
export const appAdsTermsDaily = sqliteTable(
  'app_ads_terms_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    campaignId: text('campaign_id').notNull(),
    term: text('term').notNull(),
    keyword: text('keyword').notNull().default(''),
    impressions: integer('impressions').notNull().default(0),
    taps: integer('taps').notNull().default(0),
    installs: integer('installs').notNull().default(0),
    newDownloads: integer('new_downloads').notNull().default(0),
    spendCents: integer('spend_cents').notNull().default(0),
    currency: text('currency').notNull().default(''),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.date, t.campaignId, t.term, t.keyword] }),
    index('app_ads_terms_daily_date').on(t.appId, t.date),
  ],
);

/** The app's Apple Ads impression share per day, storefront and search term, with Apple's search popularity (1-5). */
export const appAdsShareDaily = sqliteTable(
  'app_ads_share_daily',
  {
    appId: text('app_id').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    term: text('term').notNull(),
    lowShare: real('low_share'),
    highShare: real('high_share'),
    rank: integer('rank'),
    popularity: integer('popularity'),
  },
  (t) => [primaryKey({ columns: [t.appId, t.date, t.territory, t.term] }), index('app_ads_share_daily_date').on(t.appId, t.date)],
);

/** The latest snapshot of an app's store fields (versions, listings, app info, tracks), one row per field. */
export const appListingValues = sqliteTable(
  'app_listing_values',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    entity: text('entity').notNull(),
    locale: text('locale').notNull().default(''),
    field: text('field').notNull(),
    value: text('value').notNull(),
    seenOn: text('seen_on').notNull(),
  },
  (t) => [primaryKey({ columns: [t.appId, t.store, t.entity, t.locale, t.field] })],
);

/** Changes of an app's store fields between daily snapshots: the value before and after. */
export const appListingChanges = sqliteTable(
  'app_listing_changes',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    entity: text('entity').notNull(),
    locale: text('locale').notNull().default(''),
    field: text('field').notNull(),
    before: text('before'),
    after: text('after'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store, t.date, t.entity, t.locale, t.field] }),
    index('app_listing_changes_date').on(t.appId, t.date),
  ],
);

/**
 * Google Play earnings per file (ADR 0010): each earnings file's sums per day and buyer country, so a
 * file read again (or an adjustment file) changes only its own part of a day's revenue.
 */
export const appEarnings = sqliteTable(
  'app_earnings',
  {
    appId: text('app_id').notNull(),
    file: text('file').notNull(),
    date: text('date').notNull(),
    territory: text('territory').notNull(),
    purchases: integer('purchases').notNull().default(0),
    proceedsCents: integer('proceeds_cents').notNull().default(0),
    salesCents: integer('sales_cents').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.appId, t.file, t.date, t.territory] }), index('app_earnings_date').on(t.appId, t.date)],
);

/**
 * An app's numbers per day and value of a dimension (app version, device, OS version; ADR 0010).
 * At most 50 values per day and dimension are kept; the rest are summed into `Other`.
 */
export const appBreakdownsDaily = sqliteTable(
  'app_breakdowns_daily',
  {
    appId: text('app_id').notNull(),
    store: text('store').notNull(),
    date: text('date').notNull(),
    dimension: text('dimension').notNull(),
    value: text('value').notNull(),
    installs: integer('installs'),
    deletions: integer('deletions'),
    activeDevices: integer('active_devices'),
    crashes: integer('crashes'),
    anrs: integer('anrs'),
    dailyRating: real('daily_rating'),
    totalRating: real('total_rating'),
    sessions: integer('sessions'),
    sessionSeconds: integer('session_seconds'),
    sessionDevices: integer('session_devices'),
  },
  (t) => [
    primaryKey({ columns: [t.appId, t.store, t.date, t.dimension, t.value] }),
    index('app_breakdowns_daily_date').on(t.appId, t.dimension, t.date),
  ],
);
