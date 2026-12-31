/**
 * Demo data for local development (`pnpm dev`), so the dashboard has
 * something to show without real credentials. Never reachable in production.
 */
import {
  addDays,
  playCurrencyKey,
  AI_CRAWLERS,
  normalizePage,
  SEARCH_CRAWLERS,
  toIsoDate,
  type AppConfig,
  type AppearanceInput,
  type BrandedInput,
  type AppReferrerInput,
  type AppReviewInput,
  type AppSearchTermInput,
  type AppStoreDailyInput,
  type AppSubscriptionMetricInput,
  type AppVitalsInput,
  type SearchFactInput,
  type Store,
  type UrlInspectionInput,
} from '@searchkeep/core';

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const PAGES = [
  '/',
  '/pricing',
  '/blog/what-is-geo',
  '/blog/ai-crawlers-explained',
  '/blog/gsc-16-month-limit',
  '/docs/getting-started',
  '/docs/mcp',
  '/compare/searchkeep-vs-saas',
  '/blog/llms-txt',
  '/changelog',
];
const QUERIES: Array<[string, string, number, number]> = [
  ['acme analytics', '/', 2.1, 900],
  ['acme pricing', '/pricing', 1.6, 300],
  ['what is generative engine optimization', '/blog/what-is-geo', 9.4, 2600],
  ['geo vs seo', '/blog/what-is-geo', 11.2, 1800],
  ['gptbot user agent', '/blog/ai-crawlers-explained', 6.3, 1400],
  ['block ai crawlers robots.txt', '/blog/ai-crawlers-explained', 13.8, 2100],
  ['search console 16 months data', '/blog/gsc-16-month-limit', 4.2, 700],
  ['export search console data', '/blog/gsc-16-month-limit', 8.9, 1500],
  ['mcp server seo', '/docs/mcp', 7.1, 650],
  ['llms.txt example', '/blog/llms-txt', 15.5, 3200],
  ['llms.txt', '/blog/llms-txt', 18.2, 4100],
  ['self hosted seo tool', '/compare/searchkeep-vs-saas', 12.4, 1900],
  ['self hosted seo tool', '/', 16.8, 700],
];

export async function seedDemo(store: Store, siteId: string, domain: string, today = toIsoDate(new Date())): Promise<number> {
  const r = rng(42);
  let n = 0;
  const end = addDays(today, -3);
  const days = 540;
  for (let chunk = 0; chunk < days; chunk += 30) {
    const facts: SearchFactInput[] = [];
    for (let i = chunk; i < Math.min(days, chunk + 30); i++) {
      const date = addDays(end, -i);
      const growth = 1 + (days - i) / days;
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      const season = weekday === 0 || weekday === 6 ? 0.7 : 1;
      let tc = 0;
      let ti = 0;
      for (const [q, page, pos, imp] of QUERIES) {
        const decay = page === '/blog/gsc-16-month-limit' && i < 90 ? 0.35 + i / 140 : 1;
        const impressions = Math.round((imp / 30) * growth * season * (0.8 + r() * 0.4));
        const position = Math.max(1, pos + (r() - 0.5) * 2);
        const ctrBase = position < 3 ? 0.25 : position < 6 ? 0.08 : position < 10 ? 0.03 : 0.008;
        const ctr = q === 'what is generative engine optimization' ? ctrBase * 0.3 : ctrBase;
        const clicks = Math.round(impressions * ctr * decay * (0.7 + r() * 0.6));
        tc += clicks;
        ti += impressions;
        facts.push({ date, kind: 'query_page', query: q, page, clicks, impressions, position });
      }
      facts.push({ date, kind: 'total', clicks: Math.round(tc * 1.25), impressions: Math.round(ti * 1.3), position: 9.1 });
    }
    n += await store.writeSearchFacts(siteId, 'gsc', facts);
  }
  // Bing: weekly buckets.
  const bing: SearchFactInput[] = [];
  for (let w = 0; w < 26; w++) {
    const date = addDays(end, -w * 7);
    bing.push({ date, kind: 'total', clicks: Math.round(140 + r() * 60), impressions: Math.round(3800 + r() * 900) });
    for (const [q, page, pos, imp] of QUERIES.slice(0, 8)) {
      bing.push({
        date,
        kind: 'query',
        query: q,
        clicks: Math.round(imp / 40 + r() * 5),
        impressions: Math.round(imp / 5),
        position: pos + 1,
      });
      bing.push({ date, kind: 'page', page, clicks: Math.round(imp / 50), impressions: Math.round(imp / 6), position: pos });
    }
  }
  n += await store.writeSearchFacts(siteId, 'bing', bing);
  // Search Console image search, search appearance and Google's branded split for the last 90 days.
  const image: SearchFactInput[] = [];
  const appearances: AppearanceInput[] = [];
  const branded: BrandedInput[] = [];
  for (let i = 0; i < 90; i++) {
    const date = addDays(end, -i);
    image.push({ date, kind: 'total', clicks: Math.round(4 + r() * 6), impressions: Math.round(300 + r() * 200), position: 14 });
    image.push({
      date,
      kind: 'query_page',
      query: 'gptbot user agent',
      page: '/blog/ai-crawlers-explained',
      clicks: Math.round(r() * 4),
      impressions: Math.round(80 + r() * 60),
      position: 9,
    });
    appearances.push({ date, appearance: 'VIDEO', clicks: Math.round(3 + r() * 5), impressions: Math.round(90 + r() * 40), position: 6.5 });
    appearances.push({
      date,
      appearance: 'REVIEW_SNIPPET',
      clicks: Math.round(r() * 3),
      impressions: Math.round(30 + r() * 20),
      position: 8,
    });
    branded.push({ date, branded: 'BRANDED', clicks: Math.round(30 + r() * 15), impressions: Math.round(200 + r() * 80), position: 1.6 });
    branded.push({
      date,
      branded: 'NON_BRANDED',
      clicks: Math.round(40 + r() * 30),
      impressions: Math.round(2_500 + r() * 900),
      position: 11.5,
    });
  }
  n += await store.writeSearchFacts(siteId, 'gsc', image, 'image');
  n += await store.writeSearchAppearances(siteId, 'web', appearances);
  n += await store.writeSearchBranded(siteId, branded);
  // Cloudflare: AI crawlers and AI referrals for the last 30 days.
  const crawlers = AI_CRAWLERS.slice(0, 12);
  for (let i = 0; i < 30; i++) {
    const date = addDays(today, -1 - i);
    n += await store.writeCrawlerRequests(
      siteId,
      PAGES.flatMap((path, pi) =>
        crawlers
          .filter((_c, ci) => (ci + pi + i) % 3 !== 0)
          .map((c, ci) => ({
            date,
            crawler: c.name,
            operator: c.operator,
            purpose: c.purpose,
            path: normalizePage(path, domain),
            status: (ci + pi) % 11 === 0 ? 404 : 200,
            requests: Math.round(2 + r() * (c.purpose === 'training' ? 30 : 10)),
          })),
      ),
    );
    n += await store.writeCrawlerRequests(
      siteId,
      PAGES.flatMap((path, pi) =>
        SEARCH_CRAWLERS.filter((c) => ['Googlebot', 'Googlebot-Image', 'Bingbot', 'Applebot', 'YandexBot'].includes(c.name)).map(
          (c, ci) => ({
            date,
            crawler: c.name,
            operator: c.operator,
            purpose: c.purpose,
            path: normalizePage(path, domain),
            status: (ci + pi + i) % 17 === 0 ? 404 : (ci + pi) % 9 === 0 ? 301 : 200,
            requests: Math.round(1 + r() * (c.name === 'Googlebot' ? 40 : 8)),
          }),
        ),
      ),
      'search',
    );
    n += await store.writeWebAnalytics(
      siteId,
      PAGES.flatMap((path) => [
        { date, path, refererHost: 'www.google.com', visits: Math.round(10 + r() * 40), pageViews: Math.round(14 + r() * 50) },
        {
          date,
          path,
          refererHost: 'chatgpt.com',
          visits: Math.round(r() * (path.startsWith('/blog') ? 9 : 2)),
          pageViews: Math.round(r() * 10),
        },
        { date, path, refererHost: 'www.perplexity.ai', visits: Math.round(r() * 4), pageViews: Math.round(r() * 5) },
        // Clicks from page to page: page views, but no visits.
        { date, path, refererHost: domain, visits: 0, pageViews: Math.round(4 + r() * 20) },
        { date, path, refererHost: 'news.ycombinator.com', visits: Math.round(r() * 6), pageViews: Math.round(6 + r() * 2) },
        { date, path, refererHost: '', visits: Math.round(5 + r() * 20), pageViews: Math.round(6 + r() * 25) },
      ]),
    );
    n += await store.writeWebVitals(
      siteId,
      PAGES.map((path) => ({
        date,
        path,
        lcpP75: Math.round(1400 + r() * 1800),
        inpP75: Math.round(80 + r() * 220),
        clsP75: Math.round(r() * 150) / 1000,
        samples: Math.round(20 + r() * 80),
      })),
    );
  }
  n += await store.writeAiCitations(
    siteId,
    PAGES.slice(1, 7).map((page, i) => ({ date: addDays(today, -7), page, surface: 'bing_copilot', citations: 40 - i * 6 })),
  );
  await store.replaceSitemaps(siteId, 'gsc', [
    {
      path: `https://${domain}/sitemap.xml`,
      lastSubmitted: `${addDays(today, -20)}T08:00:00Z`,
      lastDownloaded: `${addDays(today, -1)}T03:12:00Z`,
      errors: 0,
      warnings: 0,
      submitted: 128,
      indexed: null,
    },
  ]);
  // Index coverage: the sitemap's URLs, most inspected.
  const urls = PAGES.map((p) => `https://${domain}${p}`);
  n += await store.addIndexUrls(siteId, urls, addDays(today, -1), 5_000);
  const states: Array<[string, string]> = [
    ['PASS', 'Submitted and indexed'],
    ['PASS', 'Submitted and indexed'],
    ['NEUTRAL', 'Crawled - currently not indexed'],
    ['PASS', 'Submitted and indexed'],
    ['NEUTRAL', 'Duplicate, Google chose different canonical than user'],
    ['PASS', 'Submitted and indexed'],
    ['PASS', 'Submitted and indexed'],
    ['FAIL', 'Soft 404'],
  ];
  n += await store.writeUrlInspections(
    siteId,
    states.map(([verdict, coverageState], i): UrlInspectionInput => ({
      url: urls[i]!,
      inspectedAt: `${addDays(today, -1 - (i % 3))}T04:00:00.000Z`,
      verdict,
      coverageState,
      indexingState: 'INDEXING_ALLOWED',
      pageFetchState: verdict === 'FAIL' ? 'SOFT_404' : 'SUCCESSFUL',
      robotsTxtState: 'ALLOWED',
      lastCrawlTime: `${addDays(today, -4 - i)}T11:20:00Z`,
      googleCanonical: verdict === 'PASS' ? urls[i]! : null,
      userCanonical: urls[i]!,
      crawledAs: 'MOBILE',
      richResultsVerdict: i === 2 || i === 5 ? (i === 5 ? 'FAIL' : 'PASS') : null,
      richResultTypes: i === 2 || i === 5 ? ['Breadcrumbs', 'FAQ'] : [],
      richResultIssues: i === 5 ? [{ type: 'FAQ', severity: 'ERROR', message: 'Missing field "acceptedAnswer"' }] : [],
    })),
  );
  await store.replaceCrawlIssues(siteId, 'bing', [
    { url: `https://${domain}/old-page`, issue: 'Code4xx', httpCode: 404, detectedAt: today },
  ]);
  return n;
}

const APP_TERRITORIES: Array<[string, number]> = [
  ['US', 1],
  ['GB', 0.35],
  ['DE', 0.3],
  ['JP', 0.2],
];
const APP_SOURCES: Array<[string, number]> = [
  ['search', 1],
  ['browse', 0.45],
  ['web_referrer', 0.25],
  ['app_referrer', 0.12],
];
const PLAY_TERMS: Array<[string, number, number]> = [
  ['acme', 140, 0.42],
  ['analytics app', 90, 0.08],
  ['seo tracker', 70, 0.12],
  ['website stats', 45, 0.21],
  ['acme analytics', 30, 0.5],
];
const REVIEWS: Array<[number, string, string]> = [
  [5, 'Exactly what I needed', 'Clean, fast and the widgets are great.'],
  [4, 'Very good', 'Would love a dark mode for the charts.'],
  [2, 'Crashes on launch', 'Since the last update it crashes when I open it.'],
  [5, 'Love it', 'Simple and private. Thanks!'],
  [1, 'Sync broken', 'Data stopped syncing after the update.'],
  [3, 'OK', 'Does the job, a bit slow on older phones.'],
];

/** Demo data for one app (both stores, as configured), for local development only. */
export async function seedAppDemo(store: Store, app: AppConfig, siteDomain = 'acme.com', today = toIsoDate(new Date())): Promise<number> {
  const r = rng(7);
  const days = 120;
  const end = addDays(today, -2);
  const dates = Array.from({ length: days }, (_, i) => addDays(end, -(days - 1 - i)));
  const trend = (i: number) => (0.7 + (0.5 * i) / days) * (1 + 0.25 * Math.sin(i / 5));
  let n = 0;
  const domain = siteDomain.replace(/^www\./, '');
  if (app.appleId) {
    const rows: AppStoreDailyInput[] = [];
    const referrers: AppReferrerInput[] = [];
    const vitals: AppVitalsInput[] = [];
    dates.forEach((date, i) => {
      for (const [territory, tw] of APP_TERRITORIES)
        for (const [source, sw] of APP_SOURCES) {
          const impressions = Math.round(900 * tw * sw * trend(i) * (0.85 + 0.3 * r()));
          const pageViews = Math.round(impressions * (source === 'search' ? 0.18 : 0.5));
          rows.push({
            date,
            territory,
            source,
            impressions,
            impressionsUnique: Math.round(impressions * 0.8),
            pageViews,
            pageViewsUnique: Math.round(pageViews * 0.85),
            downloads: Math.round(pageViews * 0.35 + (source === 'search' ? impressions * 0.03 : 0)),
            redownloads: Math.round(pageViews * 0.05),
            installs: Math.round(pageViews * 0.25),
            deletions: Math.round(pageViews * 0.04),
            // Revenue and sessions (ADR 0010): search buyers pay more often than browsers.
            ...(() => {
              const purchases = Math.round(pageViews * (source === 'search' ? 0.04 : 0.02) * (0.6 + r()));
              const sessions = Math.round(pageViews * 1.8 * (0.7 + r() * 0.6));
              return {
                purchases,
                proceedsCents: purchases * 489,
                salesCents: purchases * 699,
                payingUsers: Math.round(purchases * 0.9),
                sessions,
                sessionSeconds: sessions * Math.round(70 + r() * 60),
                sessionDevices: Math.max(0, Math.round(sessions / 3)),
              };
            })(),
          });
        }
      referrers.push(
        { date, kind: 'web', referrer: domain, pageViews: Math.round(60 * trend(i)), downloads: Math.round(18 * trend(i)) },
        { date, kind: 'web', referrer: 'news.ycombinator.com', pageViews: Math.round(25 * r()), downloads: Math.round(6 * r()) },
        { date, kind: 'app', referrer: 'Messages', pageViews: Math.round(12 * r()), downloads: Math.round(4 * r()) },
      );
      for (const version of ['', '2.3', '2.4']) {
        const crashes = Math.round((version === '2.4' && i > days - 20 ? 9 : 3) * r() + 1);
        vitals.push({
          date,
          version,
          crashes: version === '' ? crashes * 2 : crashes,
          crashDevices: Math.max(1, Math.round(crashes * 0.7)),
        });
      }
    });
    const metrics = [
      'impressions',
      'impressionsUnique',
      'pageViews',
      'pageViewsUnique',
      'downloads',
      'redownloads',
      'installs',
      'deletions',
      'purchases',
      'proceedsCents',
      'salesCents',
      'payingUsers',
      'sessions',
      'sessionSeconds',
      'sessionDevices',
    ] as const;
    n += await store.writeAppStoreDaily(app.id, 'apple', { metrics: [...metrics], shape: 'cross', dates, rows });
    n += await store.writeAppReferrers(app.id, 'apple', { metrics: ['pageViews', 'downloads'], dates, rows: referrers });
    n += await store.writeAppVitals(app.id, 'apple', { metrics: ['crashes', 'crashDevices'], rows: vitals });
    n += await store.writeAppRatings(
      app.id,
      'apple',
      dates.filter((_, i) => i % 7 === 0).map((date, i) => ({ date, territory: 'US', average: 4.4 + 0.02 * i, count: 800 + 40 * i })),
    );
    n += await store.writeAppReviews(app.id, 'apple', reviewsFor('a', dates, r, 'USA'));
    // Public feed chart positions (the opt-in plugin): the last two checks, free charts only.
    n += await store.writeAppChartRanks(
      app.id,
      dates.slice(-2).flatMap((date, i) =>
        APP_TERRITORIES.flatMap(([territory], t) => [
          { date, territory, chart: 'top-free', genre: '', rank: t === 0 ? 74 - 6 * i : null },
          { date, territory, chart: 'top-free', genre: '6007', rank: t < 3 ? 12 + 9 * t - 3 * i : t === 3 && i === 1 ? 88 : null },
        ]),
      ),
    );
  }
  if (app.appleId) {
    // App Store subscription states and events (Analytics Reports).
    let paid = 300;
    const states: AppSubscriptionMetricInput[] = [];
    const events: AppSubscriptionMetricInput[] = [];
    for (const date of dates) {
      const trials = Math.round(8 * (0.5 + r()));
      const converted = Math.round(trials * 0.45);
      const churned = Math.round(3 * (0.5 + r()));
      paid += converted - churned;
      const ev = (metric: string, metricGroup: string, offerType: string, source: string, count: number) =>
        events.push({ date, metric, metricGroup, product: 'Pro Monthly', offerType, territory: 'US', source, count });
      ev('free_trial_starts', 'offer_starts', 'free_trial', 'search', trials);
      ev('full_price_from_free_trial', 'paid_subscriptions_from_offers', 'free_trial', 'search', converted);
      ev('full_price_renewals', 'renewals', '', 'search', Math.round(paid / 30));
      ev('voluntary_churn_from_full_price', 'voluntary_churn', '', 'search', churned);
      const st = (metric: string, metricGroup: string, offerType: string, count: number) =>
        states.push({ date, metric, metricGroup, product: 'Pro Monthly', offerType, territory: 'US', source: '*', count });
      st('full_price', 'paid_plans', '', paid);
      st('free_trials', 'subscription_offers', 'free_trial', trials * 7);
      st('billing_retry', 'billing_issue', '', Math.round(paid * 0.02));
    }
    n += await store.writeAppSubscriptionMetrics(app.id, { kind: 'state', dates, rows: states });
    n += await store.writeAppSubscriptionMetrics(app.id, { kind: 'event', dates, rows: events });
  }
  if (app.playPackage) {
    const byTerritory: AppStoreDailyInput[] = [];
    const bySource: AppStoreDailyInput[] = [];
    const terms: AppSearchTermInput[] = [];
    const vitals: AppVitalsInput[] = [];
    let active = 4200;
    dates.forEach((date, i) => {
      for (const [territory, tw] of APP_TERRITORIES) {
        const visitors = Math.round(320 * tw * trend(i) * (0.85 + 0.3 * r()));
        const installs = Math.round(visitors * 0.3);
        byTerritory.push({
          date,
          territory,
          source: '*',
          pageViewsUnique: visitors,
          downloads: Math.round(visitors * 0.28),
          installs,
          deletions: Math.round(installs * 0.2),
          activeDevices: Math.round(active * tw),
        });
      }
      active += Math.round(20 * r());
      const total = byTerritory.slice(-APP_TERRITORIES.length).reduce((t, x) => t + (x.pageViewsUnique ?? 0), 0);
      for (const [source, share] of [
        ['search', 0.62],
        ['browse', 0.25],
        ['referral', 0.09],
        ['other', 0.04],
      ] as const) {
        const visitors = Math.round(total * share);
        bySource.push({
          date,
          territory: '*',
          source,
          pageViewsUnique: visitors,
          downloads: Math.round(visitors * (source === 'search' ? 0.3 : 0.24)),
        });
      }
      for (const [term, v, conv] of PLAY_TERMS) {
        const visitors = Math.round(v * trend(i) * (0.8 + 0.4 * r()));
        terms.push({ date, term, visitors, acquisitions: Math.round(visitors * conv) });
      }
      for (const version of ['', '41', '42']) {
        const rate = version === '42' && i > days - 20 ? 0.016 : 0.006;
        vitals.push({
          date,
          version,
          crashRate: rate * (0.8 + 0.4 * r()),
          userPerceivedCrashRate: rate * 0.7,
          anrRate: 0.003 * (0.8 + 0.4 * r()),
          userPerceivedAnrRate: 0.002,
          distinctUsers: version === '' ? 3000 : 1500,
        });
      }
    });
    n += await store.writeAppStoreDaily(app.id, 'play', {
      metrics: ['pageViewsUnique', 'downloads', 'installs', 'deletions', 'activeDevices'],
      shape: 'territory',
      dates,
      rows: byTerritory,
    });
    n += await store.writeAppStoreDaily(app.id, 'play', {
      metrics: ['pageViewsUnique', 'downloads'],
      shape: 'source',
      dates,
      rows: bySource,
    });
    n += await store.writeAppSearchTerms(app.id, terms, dates);
    n += await store.writeAppReferrers(app.id, 'play', {
      metrics: ['pageViews', 'downloads'],
      dates,
      rows: dates.map((date) => ({
        date,
        kind: 'utm' as const,
        referrer: domain,
        pageViews: Math.round(30 * r()),
        downloads: Math.round(9 * r()),
      })),
    });
    n += await store.writeAppVitals(app.id, 'play', {
      metrics: ['crashRate', 'userPerceivedCrashRate', 'anrRate', 'userPerceivedAnrRate', 'distinctUsers'],
      rows: vitals,
    });
    n += await store.writeAppRatings(
      app.id,
      'play',
      dates.map((date, i) => ({ date, territory: '*', average: 4.2 + 0.001 * i, dailyAverage: 3.8 + r() })),
    );
    n += await store.writeAppReviews(app.id, 'play', reviewsFor('p', dates, r, null));
    // Earnings per buyer country in the payout currency, and one subscription product (ADR 0010).
    n += await store.writeAppStoreDaily(app.id, 'play', {
      metrics: ['purchases', 'proceedsCents', 'salesCents'],
      shape: 'territory',
      dates,
      rows: dates.flatMap((date) =>
        APP_TERRITORIES.map(([territory, tw]) => {
          const purchases = Math.round(6 * tw * (0.5 + r()));
          return { date, territory, source: '*', purchases, salesCents: purchases * 599, proceedsCents: purchases * 509 };
        }),
      ),
    });
    await store.setMeta(playCurrencyKey(app.id), 'EUR');
    let subscribers = 420;
    const subs = dates.flatMap((date) =>
      APP_TERRITORIES.map(([territory, tw]) => {
        const added = Math.round(5 * tw * (0.5 + r()));
        const canceled = Math.round(3 * tw * (0.5 + r()));
        if (territory === 'US') subscribers += added - canceled;
        return {
          date,
          territory,
          product: 'pro_monthly',
          basePlan: 'monthly',
          newSubscriptions: added,
          canceledSubscriptions: canceled,
          activeSubscriptions: Math.round(subscribers * tw),
        };
      }),
    );
    n += await store.writeAppSubscriptions(app.id, 'pro_monthly', dates, subs);
    // Per app version and device (ADR 0010): the newest version crashes more until a fix ships.
    const versions: Array<[string, number, number, number]> = [
      ['320', 0.55, 0.004, 4.6],
      ['319', 0.3, 0.012, 4.1],
      ['318', 0.15, 0.003, 4.4],
    ];
    const devices: Array<[string, number]> = [
      ['Pixel 8', 0.3],
      ['Galaxy S24', 0.25],
      ['Redmi Note 13', 0.2],
      ['Galaxy A54', 0.15],
      ['OnePlus 12', 0.1],
    ];
    const breakdown = (list: Array<[string, number, ...number[]]>) =>
      dates.flatMap((date) =>
        list.map(([value, share, crashRate, rating]) => {
          const installs = Math.round(180 * share * (0.6 + r()));
          const active = Math.round(9000 * share);
          return {
            date,
            value,
            installs,
            deletions: Math.round(installs * 0.2),
            activeDevices: active,
            crashes: Math.round(active * (crashRate ?? 0.005) * (0.5 + r())),
            anrs: Math.round(active * 0.001 * r()),
            dailyRating: Math.round(((rating ?? 4.3) - 0.3 + r() * 0.6) * 100) / 100,
            totalRating: rating ?? 4.3,
          };
        }),
      );
    for (const [dimension, list] of [
      ['app_version', versions],
      ['device', devices],
    ] as const)
      n += await store.writeAppBreakdowns(app.id, 'play', {
        dimension,
        metrics: ['installs', 'deletions', 'activeDevices', 'crashes', 'anrs', 'dailyRating', 'totalRating'],
        dates,
        rows: breakdown(list as Array<[string, number, ...number[]]>),
      });
    n += await store.writeAppBreakdowns(app.id, 'apple', {
      dimension: 'app_version',
      metrics: ['sessions', 'sessionSeconds', 'sessionDevices'],
      dates,
      rows: dates.flatMap((date) =>
        [
          ['2.4', 0.6],
          ['2.3', 0.4],
        ].map(([value, share]) => {
          const sessions = Math.round(2000 * Number(share) * (0.7 + r() * 0.6));
          return { date, value: String(value), sessions, sessionSeconds: sessions * 95, sessionDevices: Math.round(sessions / 3) };
        }),
      ),
    });
  }
  return n;
}

function reviewsFor(prefix: string, dates: string[], r: () => number, territory: string | null): AppReviewInput[] {
  return dates
    .filter((_, i) => i % 3 === 0)
    .map((date, i) => {
      const [rating, title, body] = REVIEWS[i % REVIEWS.length]!;
      return {
        id: `${prefix}-${date}`,
        createdAt: `${date}T${String(8 + Math.floor(r() * 10)).padStart(2, '0')}:00:00.000Z`,
        rating,
        title,
        body,
        territory,
        language: territory ? null : 'en',
        version: territory ? null : i % 2 ? '4.1' : '4.2',
        replied: rating <= 2 && i % 2 === 0,
      };
    });
}
