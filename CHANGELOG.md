# Changelog

All notable changes to Searchkeep are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Upgrade notes

Users upgrade by clicking **Sync fork** on GitHub; Workers Builds then rebuilds and deploys, and the
Worker applies any new database migrations itself on its first request. Most changes need nothing else. When a change needs the user to do
something by hand (add a secret, widen an API token's permissions, change an Access setting, re-run
a step from [docs/deploy.md](docs/deploy.md)), its entry gets an **Upgrade notes** subsection:

- Every pull request that needs user action includes the same notes in its description and adds
  them here under `Unreleased`.
- Each note says **what** to do, **where** (exact click path or command), **when** (before or after
  syncing), and **what happens if you skip it** (for example "the Bing source reports an error until
  the secret is set").
- Read the upgrade notes of every version since your last sync, oldest first, before syncing.

Because users sync `main` at any time, the `Unreleased` section is always accurate for what is on
`main`.

## [Unreleased]

### Added

- **Traffic** page in the dashboard: all visits and page views of a site from Cloudflare Web Analytics,
  per day against the previous period, with the top pages and the sources that sent visitors (direct,
  AI assistants and your own subdomains marked). It uses data the sync already stores, so history is
  there right away. Also at `/api/traffic`, and over MCP as the
  read-only tool `site_traffic` (the server now lists 28 read-only tools).
- **Alerts** (opt-in): add a webhook in **Settings** → **Alerts**, or an
  [Echobell](https://echobell.one) channel to get them on your phone. Searchkeep then tells you when a
  sync keeps failing, it locks itself, a site's weekly clicks drop by 30% or more, or an app gets a
  new 1 or 2 star review. `ALERT_WEBHOOK_URL` does the same for scripted setups.
- **Share** makes a picture of your growth to post or send: on Overview (sites and apps), AI crawlers
  and AI referrals. It shows the change against the previous period (or the total), the trend and
  the Searchkeep mark, wide or square, dark or light, and can leave out the site's name or the exact
  numbers. Copy it, download it, open a prefilled post on X, or use the system share sheet. The
  picture is drawn in the browser and nothing is sent anywhere until you share it. When a number
  grew by 10% or more, Overview offers the card in one line, which can be hidden for a month.
- Sites can live in different Cloudflare accounts. A site's new optional `cloudflareAccountId`
  names the account that owns its Web Analytics site (default `CLOUDFLARE_ACCOUNT_ID`, which stays
  the account the Access check reads). With a user API token that includes several accounts, the
  dashboard's site form lists the zones and Web Analytics sites of all of them and fills the
  account in. Crawler data needed no change: a zone ID finds the zone in any account the token
  reads. `docs/deploy.md` step 10 explains how to make such a token. Adds a nullable column to
  `site_configs` (migration `0017`, applied automatically).

- The dashboard is installable as an app (PWA): "Install" in Chrome and Edge, "Add to Home Screen"
  on iOS and Android. It opens in its own window behind the same Cloudflare Access login. The
  service worker caches only the hashed script, style and font bundles; pages, `/api/*` and `/mcp`
  always go to the network, so data is never stale.

### Changed

- `docs/deploy.md` says to keep the Access application on `RS256`, and how to switch back: Searchkeep
  rejects tokens signed with `ML-DSA-44`, the post-quantum option that Access offers in beta.
- The website's MCP reference, `llms.txt` and `docs/mcp.md` say that `limit` goes up to 3,660 for a
  daily series, for `ai_crawlers` too; `pnpm test` checks which tools accept it.
- `docs/deploy.md` documents the newer Cloudflare dashboard paths for the Access AUD tag
  (**Additional settings**) and custom API tokens (**Start from scratch** with separate account and
  zone policies), adds the `mcp-remote` bridge setup and troubleshooting note for stdio/CLI clients
  without built-in OAuth, and notes Google Search Console's "Email address not found" lookup delay
  for newly created service accounts.
- The README is much shorter, and starts with **Ask Claude** and **Ask ChatGPT** buttons that open a
  chat with a question about Searchkeep, answered from `llms-full.txt`. The details moved to
  `docs/features.md`, `docs/architecture.md` and `docs/mcp.md`; `pnpm test` checks the routes, tools
  and source packages listed there.
- The website's Deploy and Configuration pages give the path to a user API token in Cloudflare's
  redesigned dashboard (**User settings** → **API credentials** → **API tokens**) next to the older one.
- `SECURITY.md` and the website say where an alert webhook added in the dashboard is stored: in your D1
  database, unlike the other credentials, which are Worker Secrets. `ALERT_WEBHOOK_URL` keeps it as a
  secret.
- The website's privacy page and FAQ name everything Searchkeep reads: the app store sources and
  your own sites were missing. `llms-full.txt` also says that `days` defaults to 7 for
  `search_crawlers`, not only for `ai_crawlers`.
- `pnpm test` runs the store tests about 2.5 times as fast: they share local databases instead of
  starting one per test, and the site, app and long-range tests run in parallel.
- The website's MCP reference lists `includeVolumePurchases` of `app_performance`, marks the required
  parameters of `app_framework_report` and `reply_review` as required, says that `compare_periods`
  derives a missing end of the comparison period, and no longer calls `submit_sitemap` the only tool
  that writes. `pnpm test` now compares every tool's parameters, required flags and listed values
  with the MCP server's (`site-facts.test.ts`).
- The website's Deploy page says `npx wrangler` needs Node.js 22.19 or newer, as `docs/deploy.md`
  does; current wrangler releases refuse to start on older Node.js 22 versions.
- `pnpm test` also checks the README's JSON API route list against the routes
  `apps/cloudflare/src/index.ts` serves (`site-facts.test.ts`), so a new route cannot be left out of
  the README unnoticed.
- The website's architecture page and `llms-full.txt` name all seven source packages (the app store
  ones included) and every JSON API route; they listed only the three site sources and about half
  of the routes. The route list now lives in `apps/site/src/lib/content.ts`, and `pnpm test` checks
  it against the routes `apps/cloudflare/src/index.ts` serves (`site-facts.test.ts`).
- Search Console's newest day arrives within about 2 hours of Google publishing it, not the next UTC
  day: once a day's increment is done, the sync asks every 2 hours for the days after the newest one
  it has (one call per site when nothing is new), and the other Search Console datasets follow on
  the next pass. **Sync now** asks right away.
- **Sync now** is always in the sidebar, next to when the last sync ran; it was only in Settings →
  Sync once everything had synced.
- The Cloudflare source writes Cloudflare's non-fatal GraphQL warnings (`extensions.warnings`, for
  example a deprecated field name) to the Worker log as `Cloudflare GraphQL: <code>: <message>`,
  once per warning per sync pass, so a deprecated name shows up before Cloudflare removes it. The
  sync carries on as before.
- Syncing writes about half as many billed D1 rows for Search Console data: a migration drops five
  indexes that no query used (`search_facts_page`, `search_facts_query`, `ai_crawler_page`,
  `search_crawler_page`, `search_segments_item`). Every query on these tables reads by the primary
  key, which a test now checks with `EXPLAIN QUERY PLAN`. On D1 Free the history backfill of a large
  site finishes about twice as fast. The Worker applies the migration on its first request.

- The dashboard's Sync progress card no longer has a separate "Refresh progress" button, which
  looked like **Sync now** beside it. Progress still updates on its own: every minute while syncing,
  when the tab comes back into view, and after **Sync now**.

- `pnpm test` checks the website's facts against the code: the tool list in
  `apps/site/src/lib/content.ts` must name exactly the MCP server's tools with the same read-only
  flags, and its secrets table must cover every secret in the configuration reference of
  `docs/deploy.md` and no other (`apps/cloudflare/test/site-facts.test.ts`).

- The website's deploy guide covers apps: step 7 has an optional "Apps: App Store and Google Play"
  part (the read-only App Store Connect key, starting App Store reports with a temporary Admin key,
  and the Google Play service account and reports bucket) with troubleshooting for empty app data,
  and the Data sources page links to it instead of a "step 14a" that only exists in
  `docs/deploy.md`.

- The website now says what Searchkeep does for apps: the home page, the docs introduction and the
  site description name App Store Connect and the Google Play Console, and the Data sources page
  lists its App stores section in the table of contents. The read-only principle names both write
  tools (it still said "the single write, submitting a sitemap"), and its picture counts the
  read-only tools from the tool list instead of a fixed 12 (there are 25). Docs pages carry titles
  with the words people search for, such as "Deploy on Cloudflare Workers and D1".

- The dashboard loads faster on every visit after the first: its script, style and font files carry
  a content hash in their names and are now cached for good, instead of being checked again on each
  load (a round trip through Access and the Worker for each file).
- Settings → Checks runs its live checks of each source at the same time, so it waits for the
  slowest one instead of all of them in turn. Google calls made at the same time share one token
  exchange.
- Faint text in the dashboard (captions, axis labels, hints) has more contrast, at least 4.5:1 in
  both themes, and the site and app switchers work with the keyboard: the arrow keys, Home and End
  move between entries, and focus returns to the switcher after a pick.

- The maintenance agent now works autonomously: it picks its own issues, and merges its own and
  Dependabot pull requests once CI passes. It asks a maintainer only before dangerous operations
  (charter and ADRs, migrations and user data, secrets and auth, deployments, releases, repository
  settings, security). See ADR 0012, which supersedes ADR 0007.
- The GEO funnel now narrows like a funnel: each step's total counts only the pages that reached
  every earlier step (for example, Clicks counts search clicks of pages that were crawled and got AI
  visits), instead of summing the step over all pages. `geo_funnel` and `/api/geo-funnel` return
  this as a new `funnel` array; `totals` still sums each step over all pages, and the dashboard
  shows it on hover.
- Development tools are updated: `prettier` 3.10.3, `@cloudflare/workers-types` 5.20261223.1,
  `@sveltejs/vite-plugin-svelte` 7.4.0, `svelte-check` 4.8.2, `@sveltejs/kit` 3.7.0 (website),
  `miniflare` 5.20261217.1 (tests) and the self-hosted Inter, Inter Tight and IBM Plex Mono fonts;
  nothing to do by hand. `miniflare` 5.20261217.1 needs Node.js 22.19 or later for working on the
  repository; deploying is not affected.
- `@cloudflare/puppeteer` (the Browser Run client behind the Bing and App Store fallback fetches)
  is updated to 3.0 (Puppeteer 26.1, Chrome 159). It needs Node.js compatibility, which the Worker
  already enables; nothing to do by hand.
- `@cfworker/json-schema` is updated to 4.2.0 and `@modelcontextprotocol/sdk` to 1.32.3; nothing to
  do by hand.
- `cross-spawn` (pulled in by the MCP SDK) is updated to 7.1.2, which clears two `pnpm audit`
  advisories (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh). The Worker never spawns processes, so it
  was not exposed; nothing to do by hand.
- `dependency-cruiser`, which `pnpm lint` uses to enforce the package boundaries, is updated to
  18.9.1; no configuration change and nothing to do by hand.
- The README's JSON API list now covers every route the Worker serves: the app routes, the newer
  site routes (`/api/search-crawlers`, `/api/index-coverage`, `/api/discover`), the routes for sites
  and apps managed in the dashboard, and `/robots.txt` in the route table.
- `wrangler`, which Workers Builds uses to build and deploy the Worker, is updated to 4.177.0;
  nothing to do by hand. It needs Node.js 22.19 or later, so working on the repository
  (`pnpm install`, `pnpm test`) now does too; the root `package.json` `engines` field,
  `CONTRIBUTING.md` and `docs/deploy.md` say so. Deploying is not affected: Workers Builds reads
  `apps/cloudflare/.node-version` (`22`), which gives the latest Node.js 22.
- The website's Configuration, MCP and Deploy docs and `llms.txt` now name both write tools,
  `submit_sitemap` and `reply_review`, and the permissions each needs; they no longer call
  `submit_sitemap` the only write. `docs/deploy.md` step 15 gives the current tool counts.
- The dashboard and the website no longer use Svelte's deprecated `class:` directives and `{@const}`
  tags, so builds and type checks print no deprecation warnings. Nothing looks or works differently.
- `svelte` is updated to 5.63.0 and `vite` to 8.4.6 (dashboard and website builds); nothing to do
  by hand.
- `miniflare`, which the tests use for a local D1 database, is updated to 5.20261207.0, and the
  test helpers use its new options shape (`workers: [{ config }]`). Test-only change; the Worker is
  unchanged and there is nothing to do by hand.
- TypeScript is updated to 7.1 across the workspace (the website was on 6.0, everything else on
  5.9), with `svelte-check` 4.8.1. `svelte-check` type-checks `.svelte` files under TypeScript 7
  through the new `@sveltejs/ts-content-mapper` development dependency, enabled with a
  `contentMappers` entry in the dashboard's and website's `tsconfig.json`; the dashboard's
  `tsconfig.json` also loads the `vite/client` types for its CSS import. Development-only change:
  the Worker bundle is unchanged and there is nothing to do by hand.
- `hono`, the Worker's HTTP router, is updated to 5.0.5 (major release). The Worker uses only
  `Hono` and `Context` and none of the APIs or route shapes Hono 5 removed or rejects (`app.mount`,
  `hono/cloudflare-pages`, regex parameters, optional parameters after a wildcard). Hono 5 needs
  Node.js 22.12 or later, which the repository already requires. The release also fixes two
  advisories (GHSA-4g8q-x826-x59j, GHSA-j3r2-rrfw-mq2r) in features Searchkeep does not use, and
  5.0.5 fixes three more, also in features it does not use (streamed `GET` bodies, `validator` and
  `hono/jsx`). Nothing to do by hand.

### Added

- Google's generative AI performance data from the Search Console API: clicks and impressions from
  AI Overviews and AI Mode in web search and from Discover's AI features, per day and page, from
  May 18, 2026 (Search Console's new `generativeAi` scope). It syncs for web search and, when they
  are synced, the `discover` and `webMultimodal` types, and backfills on its own cursor.
  `query_performance` reads it with `scope: "generativeAi"` (page, date, week and month; Search
  Console gives no queries or positions for it). On by default; set `GSC_GENERATIVE_AI` to `false`
  to turn it off. No new secret or permission: the existing read-only Search Console access covers
  it (#110).

- `geo_funnel` and the dashboard's GEO funnel show Google's AI Overviews and AI Mode next to the
  funnel: each page has `googleAiClicks` and `googleAiImpressions`, the result has their sums in
  `googleAi`, and the pages can be sorted by them. The dashboard adds an "AI Overviews" column once
  Search Console reports any. The funnel steps and totals are unchanged (#110).

- Two read-only MCP tools for data the dashboard already showed: `ai_referrals` (visits that AI
  assistants such as ChatGPT and Perplexity sent, by assistant, page or date) and `technical` (Core
  Web Vitals per page with p75 LCP, INP and CLS rated against Google's thresholds, and Bing crawl
  issues by URL and type). The server now lists 27 read-only tools.

- Google's own branded / non-branded split of web search (Search Console's `brandedClassification`,
  added to the Search Analytics API in November 2026, with data from February 21, 2026). The sync
  reads it per day (one call per 30 days of history) into a new table, unless `GSC_BRANDED` is
  `false`. Unlike the `brand` filter (your brand regex), it covers all web search traffic, anonymized
  queries included. `query_performance` and `/api/performance` group by the new `branded` dimension
  or filter with `branded: "BRANDED" | "NON_BRANDED"`, combined only with date, week or month; the
  dashboard's Performance view has a **Branded** breakdown. Search Console provides it only for
  eligible properties; the others simply have no rows. Nothing to set up.
- Google Search Console's new `webMultimodal` search type (Google Lens, Circle to Search and image
  uploads, added to the Search Analytics API in November 2026). It is opt-in: add `webMultimodal`
  to `GSC_SEARCH_TYPES` to sync it. Like Discover and Google News it is synced by page only,
  because Search Console shows it without queries. `searchType: "webMultimodal"` works in the MCP
  search tools, the API and the dashboard's Performance view.
- Apple Ads search terms (optional). With the credentials of an Apple Ads API user
  (`APPLE_ADS_CLIENT_ID`, `APPLE_ADS_TEAM_ID`, `APPLE_ADS_KEY_ID`, `APPLE_ADS_PRIVATE_KEY`; optional
  `APPLE_ADS_ACCOUNT_ID`), the sync reads once a day, through the Apple Ads Platform API, the search
  terms of the campaigns that promote each app (impressions, taps, installs, spend; 90 days the first
  time) and the app's impression share, rank and search popularity per term and storefront (30 days
  the first time). The older Campaign Management API, which Apple sunsets on January 26, 2027, is not
  used. New package `@searchkeep/source-apple-ads` (no dependency: ES256 client secrets are signed
  with WebCrypto) and new read-only MCP tool and API `app_ads`; without credentials it answers
  `configured: false` with the setup steps, and `app_search_terms` says the same for App Store
  terms. `setup_status` gains `config.apple_ads` and `probe.apple_ads`, which warns when the API
  user's role could change campaigns.

  #### Upgrade notes
  - Optional: to use `app_ads`, invite an API user with the **API Account Read Only** role in
    ads.apple.com, upload its public key under Account Settings → API, and set the four
    `APPLE_ADS_*` secrets (see docs/deploy.md step 14a). Skipping it changes nothing else.

- App Store Framework Usage reports per app. An app can name up to 10 Framework Usage reports of
  App Store Connect Analytics (`frameworkReports` in `APPS` or **Settings** → **Apps**), for example
  Notification Summary Engagement or App Added to Focus. The sync reads them from the existing
  report requests and keeps, per day, each combination of their dimensions with the metric columns
  summed (at most 200 a day, the rest as "Other"). New read-only MCP tool and API
  `app_framework_report` groups any of them by date or any dimension. Nothing else to set up.

- Fresher reviews and review replies. App Store reviews are read every 4 hours (and marked replied
  when they have a developer response). With the opt-in `PLAY_REVIEWS_API=true`, Google Play reviews
  of the last week are read every 4 hours through the Android Publisher API, ahead of the monthly
  files (no reviewer names are kept). New write tool `reply_review`, registered only with
  `ENABLE_WRITES=true`: the first call shows a preview and returns a confirmation token, nothing is
  posted; the second call with the token (valid 15 minutes, single use) posts. App Store replies use a
  separate key with the Customer Support role (`ASC_REPLY_KEY_ID`, `ASC_REPLY_PRIVATE_KEY`), never the
  Sales and Reports key; Google Play replies use the reviews API. `setup_status` gains
  `config.play_reviews_api`, `probe.play_reviews` and, with writes on, `config.review_replies`.

  #### Upgrade notes
  - Nothing to do for App Store reviews.
  - Optional, Google Play reviews within hours: set `PLAY_REVIEWS_API` to `true` and grant the
    service account **Reply to reviews** for the app in the Play Console (Google offers no read-only
    permission for this API). Skipping it keeps the monthly files.
  - Optional, replies: with `ENABLE_WRITES=true`, create an App Store Connect API key with the
    **Customer Support** role and set `ASC_REPLY_KEY_ID` and `ASC_REPLY_PRIVATE_KEY`; for Google Play,
    the `PLAY_REVIEWS_API` setup above. Without them `reply_review` says what is missing.

- Data quality checks. `app_performance` flags `anomalies`: days where downloads, impressions,
  unique page views or installs are at least 50 times the median of the 28 days before (and at
  least 100), with the territory and source behind most of it; volume purchases are included in
  the check so a bulk license day is found. `includeVolumePurchases: true` counts institutional
  purchases in the totals, trend, conversion rates and proceeds per download (they stay out by
  default). For App Store history, `list_apps` shows per report where the daily reports start and
  what the one-time snapshot delivered (`filled`, `reading`, `waiting`, or `monthly_only` when Apple
  made only monthly instances, which Searchkeep does not split into days), and `app_performance`'s
  notes say which numbers start late and why. A regression test covers a snapshot that arrives after
  the daily reports and overlaps them: only earlier days are written, nothing is counted twice.

- Analytics sharing rate. The App Store Opt-in report (first-time downloaders and how many share
  analytics with developers) is read from the same report requests. `app_performance` returns
  `analyticsSharing` (downloading users, users opting in, rate) for the App Store, and its notes
  say how to scale installs, deletions, sessions and crashes, which count only people who share.
  Nothing to set up.

- Stability data that says why it is empty. The App Store's App Crashes Expanded report (every crash
  on device, not only those with a crash log) is read next to App Crashes, and each crash report now
  replaces the days it covers. Google Play crash and ANR rates are asked only up to the newest day
  Google has complete (the metric set's freshness), so a lagging day no longer fails the request.
  `app_stability` returns Google Play crash and ANR counts from the monthly crash files when the
  Reporting API has no rates, and its notes say why data is missing (Apple makes crash reports only
  when at least five people who share analytics had events; Google computes rates only above a
  minimum number of daily users). `setup_status` gains `probe.play_vitals` with the steps when the
  Reporting API is not enabled or not allowed.

- App Store funnel per product page. The Discovery and Engagement and App Downloads reports are now
  also kept per page type (Standard: product page, list views, store sheet, in-app event, ...) and
  per page title (Detailed: custom product pages, in-app events, "Default Product Page"). New
  `app_performance` `groupBy` values `page_type` and `page_title` return `pages` with impressions,
  page views, first-time downloads and page conversion. Product page optimization treatments are in
  no report Apple offers. Nothing to set up; the next snapshot fills history.

- Store change timeline. Once a day the sync snapshots each app's App Store presence with the
  existing key (the version on sale and the one in the works with state, release type and phased
  release; the on-sale version's description, keywords, promotional text and release notes per
  locale; names and subtitles) and, with the opt-in `PLAY_METADATA=true`, Google Play listings
  and tracks through an edit that is deleted, never committed. Fields that changed are recorded with
  the value before and after. New MCP tool and API `app_changes` (`/api/app-changes`);
  `app_performance` lists each day's changes in its series (`includeChanges: false` leaves them
  out). `setup_status` gains `probe.asc_metadata`, `config.play_metadata` and
  `probe.play_metadata`.

  #### Upgrade notes
  - Nothing to do for the App Store. If `probe.asc_metadata` warns, the key's role may not read app
    information and only this feature stays empty.
  - Optional, for Google Play: set `PLAY_METADATA` to `true`, enable the Google Play Android
    Developer API in the service account's Google Cloud project and grant it **View app information
    (read-only)** in the Play Console. Use a service account your release tooling does not use:
    opening an edit closes that account's other open edits.

- App Store revenue per product. The App Store Purchases report's Content Name is now kept per
  product, purchase type and storefront (Apple's USD estimate, refunds kept apart), and with the
  optional `ASC_VENDOR_NUMBER` secret the sync reads the daily Sales and Trends Summary Sales report
  of the account with the existing Sales and Reports key (one call a day, history back a year): units,
  proceeds and refunds per SKU, country, price and currency, and whether a subscription payment was
  new or a renewal. Free downloads, updates and redownloads are left out; amounts in different
  currencies are never added up. New MCP tool and API `app_revenue` (`/api/app-revenue`) with a
  `refunds` list per day and product; `app_subscriptions` returns `appStore.proceeds` split into
  first payments and renewals. `setup_status` gains `config.asc_vendor` and `probe.asc_sales`.

  #### Upgrade notes
  - Optional, any time after syncing: for exact revenue per product, copy the vendor number from App
    Store Connect → **Payments and Financial Reports** (next to your legal entity name) and run
    `npx wrangler secret put ASC_VENDOR_NUMBER` (or add it under the Worker's **Settings** →
    **Variables and Secrets**). Skipping it keeps the USD estimate per product;
    `setup_status` shows `config.asc_vendor` as `warn` until it is set.

- App Store subscriptions. The sync reads Apple's App Store Subscription State and Subscription
  Event reports (Standard), which the App Store report requests already produce: active
  subscriptions, free trials, paid offers, billing retry, grace period and suspended
  subscriptions per day, and trial starts, trial conversions, paid starts, renewals, voluntary and
  involuntary churn and refunds per subscription, offer type, storefront and (for events) the
  source the subscriber first downloaded the app from. History goes back to January 1, 2025 through
  the one-time snapshot. `app_subscriptions` (MCP and `/api/app-subscriptions`) takes a `store`
  and an `offerType` parameter and returns the App Store under `appStore`; Google Play keeps its
  top-level fields. Nothing to set up.

- App numbers per app version, device and OS version
  ([ADR 0010](docs/adr/0010-app-revenue-and-engagement.md)): Google Play installs, uninstalls,
  active devices, ratings, crashes and ANRs from the Play Console's per-version, per-device and
  per-OS files (now also `stats/crashes/`), and App Store sessions per app version and device. The
  new `app_breakdown` MCP tool and API, and a **Versions, devices and OS versions** card on an app's
  **Stability** page (also shown when there are no crash rates) tie a release, a device or an OS
  version to its ratings and crashes. At most 50 values a day are kept; the rest are summed into
  "Other". Nothing to set up.

- Google Play revenue and subscriptions ([ADR 0010](docs/adr/0010-app-revenue-and-engagement.md)).
  With the service account allowed to view financial data, the sync reads the account's monthly
  earnings files (ZIP) and keeps only each app's sums per day and buyer country in the payout
  currency: proceeds net of Google's fees, taxes and refunds, sales and purchases. Order numbers,
  postcodes and other per-order fields are never stored. It also reads the subscription statistics
  (new, canceled and active per product, base plan and country) into a new table, shown by the new
  `app_subscriptions` MCP tool and API and a **Google Play subscriptions** card on an app's overview.
  Without the permission everything else syncs as before, and `setup_status` warns
  (`probe.play_finance`).

- App revenue and sessions, attributed to acquisition
  ([ADR 0010](docs/adr/0010-app-revenue-and-engagement.md)). The App Store sync also reads the
  **App Store Purchases** and **App Sessions** reports (Standard), which the existing report requests
  already produce: purchases net of refunds, proceeds and sales in USD (Apple's estimates), paying
  users, sessions, session length and devices, per day, storefront and source. `app_performance`
  and an app's overview show them with proceeds per download, average session length and sessions
  per device; the acquisition page adds proceeds per source and storefront. Nothing to set up; a
  report kind added in a new version is looked for on the next sync. The charter now covers app
  engagement and revenue that the stores attribute to acquisition, and never stores per-order or
  per-person financial data.

- Apps, kept apart from sites ([ADR 0009](docs/adr/0009-apps-as-a-second-kind-of-property.md)).
  Add your iOS and Android apps in the dashboard (**Settings** → **Apps**) or the new `APPS` secret,
  with the App Store Apple ID, the Google Play package name, or both, and optionally one of your
  sites. The sync reads, on the same budgets as the sites:
  - **App Store Connect** (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY`, a key with the **Sales
    and Reports** role): the App Store Discovery and Engagement, App Downloads and App Store
    Installation and Deletion reports (Standard for counts, Detailed only for referring websites and
    apps), App Crashes, and customer reviews (stored without reviewer names). Report instances are
    read oldest first so the newest always wins for a day; a one-time snapshot fills history back to
    January 2024, only for the days before the ongoing reports.
  - **Google Play** (`PLAY_REPORTS_BUCKET`, and the Search Console service account or
    `PLAY_CLIENT_EMAIL` / `PLAY_PRIVATE_KEY`): the Play Console's monthly report files in Cloud
    Storage (store performance by country and by traffic source with search terms, installs,
    ratings, reviews), read again only when they change, and crash and ANR rates from the Play
    Developer Reporting API.
  - **App Store public feeds**, an opt-in plugin that is off by default (`APP_STORE_PUBLIC_DATA=true`):
    your own app's average rating and top chart position from Apple's official feeds, nothing about
    other apps.

  App Store reports are started once per app from **Settings** → **Apps** → **Start App Store
  reports** with a temporary **Admin** key, which the Worker sends only to Apple for that request
  and never stores, logs or returns (`POST /api/app-configs/<id>/enable-app-store`). New MCP tools
  `list_apps`, `app_performance` (store funnel per store against the previous period, by date,
  territory, source or referrer, with your own site marked), `app_search_terms`, `app_reviews` and
  `app_stability`, with `GET /api/apps`, `/api/app-performance`, `/api/app-search-terms`,
  `/api/app-reviews` and `/api/app-stability`. The dashboard gets an **Apps** area (a Sites | Apps
  switch in the sidebar): Overview, Acquisition, Ratings & reviews and Stability. `setup_status`
  checks the app credentials and probes both stores, and the sync progress lists apps. New tables
  `app_configs`, `app_store_daily`, `app_search_terms`, `app_referrers`, `app_ratings`,
  `app_reviews`, `app_vitals` and `app_chart_ranks` (migration `0003_apps`). The charter and roadmap
  now include apps.

- App icons in the app switcher, like the site icons. The new `GET /api/app-icon?app=<id>` reads the
  icon of the app's newest uploaded build from App Store Connect (`Build.iconAssetToken`, with the
  stored read-only key) and downloads it only from Apple's image CDN (`*.mzstatic.com`); when that
  gives nothing (a Google Play app, no build yet, or a key that cannot read builds), it uses the
  icon of the app's linked site. Google Play has no read-only API for the icon and store pages are
  never read, so such an app without a linked site keeps its first letter. The icons also show in
  **Settings** → **Sites** and **Apps** and in the sync progress tables.
- Site icons in the site switcher. Each site now shows its own icon instead of the first letter of
  its domain. The new `GET /api/site-icon?site=<id>` reads it from the site itself, as
  `Searchkeep icon reader`: the `apple-touch-icon` links on the home page, then
  `/apple-touch-icon.png`, then the `icon` links, then `/favicon.ico`. Only URLs on the site's own
  domain and its subdomains are read (redirects included), a response counts only if its bytes are an image, and no
  third-party icon service is used. The letter remains when no icon loads.
- Index coverage, kept (#24). Once a day the sync reads the URLs of the sitemaps Search Console
  knows (up to 5,000 per site, only URLs inside the property; URLs no sitemap lists for a week are
  dropped; large sitemap indexes are read over several passes) and inspects them with the URL
  Inspection API in batches, never-inspected URLs first and each again after about a week, up to
  `GSC_INSPECTIONS_PER_DAY` per site and day (default `200`; Google allows 2,000 per property and
  day, shared with `inspect_url`). It uses only the calls a pass has left over, never makes a pass
  `partial`, and reaching the quota stops it for the day without pausing Search Console. The new
  `index_coverage` tool (and `GET /api/index-coverage`, the **Index coverage** card on **Technical**)
  reports how many URLs are indexed, the URL counts per coverage state (Crawled - currently not
  indexed, Soft 404, duplicates, ...), rich result (structured data) verdicts and issues, the URLs
  in a state, and coverage changes. New table `index_status`.
- Search engine crawlers (#24). Cloudflare's HTTP request analytics now also give Googlebot (and its
  image, video and news crawlers), Bingbot, YandexBot, Baiduspider, DuckDuckBot, Applebot and other
  search engine crawlers by day, crawler, path and status: the closest thing to Search Console's
  Crawl stats report, which has no API. New tool `search_crawlers` (same parameters as
  `ai_crawlers`), `GET /api/search-crawlers`, the **Search engine crawlers** card on **Technical**
  and a `search_crawlers` dataset in the sync progress. Up to 2,000 path × status rows are kept per
  site and day; requests to the other pages are summed under `(other pages)`. Uses the existing
  Zone Analytics permission. New table `search_crawler_requests`.
- Search Console search types and search appearance (#24). Image and video search, the News tab,
  Discover and Google News are synced besides web search (`GSC_SEARCH_TYPES`, all by default;
  Discover and Google News have pages only, without queries or positions), and so is web search's
  search appearance (`GSC_SEARCH_APPEARANCE`, on by default), in two steps as Search Console
  requires: the appearances of a range, then one daily series each. `query_performance`,
  `compare_periods`, `find_quick_wins`, `find_cannibalization`, `find_ctr_anomalies` and
  `find_content_decay` take a `searchType` parameter; `query_performance` groups and filters by
  `appearance`. The dashboard's **Performance** page has a search type menu and an **Appearance**
  breakdown. Each of these datasets keeps its own cursors, so existing deployments backfill them
  without re-pulling web search; a search type without traffic costs one call per 30 days. New table
  `search_appearances`.
- Queries and pages by country and device, opt-in (#24). For the sites in `GSC_SEGMENT_SITES` (site
  ids or `all`; off by default because of the extra D1 writes) the top 1,000 queries and pages per
  day are also synced per country and device, for the last 3 months, so `query_performance` can
  combine `country`/`device` with `query` or `page` ("top queries in the US"). The **Performance**
  page shows country and device filters for those sites. New table `search_segments`.

- Bing data through Cloudflare Browser Run. Bing's Webmaster API refuses the egress IPs of Workers
  (`ThrottleIP`), often for days, so Bing never synced on many deployments. When a direct call gets
  `ThrottleIP`, the Bing calls of that run now go through Browser Run, whose IPs Bing accepts. One
  browser serves the whole run and is closed afterwards. Nothing to set up: the new `BROWSER`
  binding in `wrangler.jsonc` is all it needs, and it stays unused while Bing answers directly.
  New runtime dependency: `@cloudflare/puppeteer`, Cloudflare's client for Browser Run.

- Sync progress you can see. While a site's latest days are still coming in, every dashboard page
  shows a banner with each source's progress (how far back the data goes, what is paused or
  failing, and when it is retried), the sidebar shows the overall progress, and the views refresh
  on their own when a sync brings new rows. **Settings** → **Sync** lists every site and
  dataset. Overview shows no period-over-period deltas until the comparison period is synced. New
  API: `GET /api/sync-progress`; `setup_status` returns the same as `syncProgress` and adds a
  `sync.progress` check.
- Manage sites in the dashboard: **Settings → Sites** adds, edits and removes the sites Searchkeep
  analyses. Sites are stored in D1 (`site_configs` table). **Auto-fill** looks the domain up in
  Search Console, Bing Webmaster Tools and Cloudflare with the configured credentials and fills in
  the identifiers it finds. New API: `GET`/`POST /api/site-configs`,
  `DELETE /api/site-configs/:id`, `GET /api/discover`.
- The GEO funnel's page table can be sorted by impressions. `geo_funnel` and
  `GET /api/geo-funnel` accept `sortBy: "impressions"`, and an unknown `sortBy` now returns a
  `bad_request` error instead of an unsorted list.

### Changed

- The GEO funnel hides the "Cited" step (and its column in the pages table) until AI citations
  have been imported, and the guidance for importing the Bing AI Performance CSV is shorter.
- Website SEO: every page now carries a `WebPage` node (`TechArticle` for docs) linked to the
  site's `WebSite` and `Organization` nodes in its JSON-LD, and a robots meta that allows large
  image previews and full snippets. The 404 page no longer declares a canonical next to its
  `noindex`. The home, Configuration and Data sources descriptions fit in 160 characters (their
  Open Graph cards are re-rendered), the structured data counts MCP tools from the tool list
  instead of a stale "14", and the web manifest has an `id`, `scope` and `lang`.
- An app's **Territories** table shows installs instead of conversion when Google Play is in view,
  with the full country name on hover. Google groups the store listing visitors and acquisitions of
  countries with few users into **Other (grouped)**; the card says so, and installs by country
  (not grouped) are what is sorted for Google Play.

- The opt-in App Store public feeds check the storefronts that matter to each app: the ones set on
  the app, or else (new default, instead of only `us`) its own biggest App Store storefronts by
  downloads, filled up with the largest storefronts (US, China, Japan, UK, Germany), up to 5.
  Storefronts where the app is not sold are skipped, and a free app is checked only in the free
  charts, a paid app only in the paid ones. Each storefront is saved as soon as it is read, so a run
  that runs out of calls (`SYNC_MAX_CALLS_PER_RUN`) continues with the next one. The **App Store charts** card on an app's overview is
  now a table of storefronts (most important first) by chart, with the category's name and the
  change since the previous check; charts no longer checked drop out.

- **Settings** is split into sections with their own addresses (`#/settings/<section>`), grouped
  in a side menu (a scrolling row on phones): **Sites** and **Apps** (what Searchkeep tracks),
  **Sync** (progress, **Sync now** and recent runs in one place), **Stored data** (data coverage per
  site, now without empty rows, and **Import AI citations**), **Setup checks** (in columns, with a
  "to fix or check" filter and the problem count in the menu), **AI clients** (the MCP endpoint and
  each client's setup) and **Appearance** (theme, the signed-in account and **Sign out**). The
  separate "Sites and data coverage" card, which repeated the site list, is gone. Old links such as
  `#/settings/progress` and `#/settings/import` still open the right section. Editing a site or an
  app opens the form under its row instead of at the top of the list.

- Bing site totals have an average position (#24). Bing reports none for them, so they now take the
  impression-weighted position of Bing's query rows (by day, week and month too); query and page
  rows keep their own positions.
- `list_sitemaps` returns `indexed: null` instead of `0`: Google's Sitemaps API no longer fills it
  ("Deprecated; do not use"). Use `index_coverage` instead. The dashboard's sitemap table drops the
  Indexed column.

- Much faster first sync: one request now covers many days. Search Console and Cloudflare answer
  for a date range with one row per day, so a request covers up to 30 days of Search Console (totals,
  country × device, query × page), 30 days of AI crawler requests or 90 days of Web Analytics, where
  each used to cover one day. A small site's 16 months of Search Console history take about 50
  requests instead of about 1,500. A range with more rows than one request returns (or than a tenth
  of `SYNC_DAILY_WRITE_BUDGET`), or one the API refuses, is split into shorter ranges for the next
  pass, down to single days, so sites with a lot of data sync as before. So is a range that needs
  more calls than one pass allows. `GSC_ROWS_PER_DAY` still caps each day. Existing deployments
  continue from where they are.
- `SYNC_MAX_CALLS_PER_RUN` defaults to `35` instead of `20`: still within the Workers Free limit of
  50 outbound requests per invocation, with headroom for the Access check, the Search Console token
  and retries. Deployments that set it keep their value.
- Cloudflare GraphQL rate limits ("Rate limiter budget depleted", code `budget`) now pause
  Cloudflare like other rate limits instead of failing the task.
- Dashboard tables: a sorted column's label no longer moves when its arrow appears, and every
  header label sits on the same line. In the GEO funnel table, impressions get a neutral bar like
  the steps, so each row's values line up.
- Dashboard pages no longer shift when their data arrives. Each page header keeps the line for its
  date range and shows a skeleton there while loading, so the title and the filters stay put. Card
  subtitles that come from the data do the same.
- A faster first sync for many sites. The latest days now go round-robin over all sites, so every
  site gets data early instead of waiting for the sites before it; history (16 months of Search
  Console, 30 days of AI crawler requests, 90 days of Web Analytics) then fills in for all sites at
  once, newest day first. The Cloudflare lookback now counts towards `SYNC_DAILY_WRITE_BUDGET`, like
  the Search Console backfill. Deployments that already synced Cloudflare keep their data and are
  not re-pulled.
- Rate limits no longer stall the sync. Bing answers throttling with HTTP 400 `ThrottleUser`, which
  used to fail every Bing task of every site on every pass and use up the API call budget, so the
  other sources barely progressed. Now a rate-limited source is paused for every site for 30
  minutes, doubling up to 8 hours, while the other sources keep syncing; Bing calls are spaced out
  and capped at 8 per pass. HTTP 429 with `Retry-After` from any source is handled the same way.
- Failed tasks are retried after 10 minutes, doubling up to 6 hours, instead of on every pass, so a
  misconfigured site no longer uses up the budget of the others. **Sync now** retries them right
  away.
- Bing's `ThrottleIP` (code 17) is recognized. Bing throttles Cloudflare's shared egress IPs, so
  Workers often get it from the first call, for days. The dashboard says so instead of reporting a
  rate limit, and **Sync now** retries a paused source once, since a manual sync runs from a
  different location than the cron. A paused or failing dataset no longer keeps a site in the
  "latest days" phase while its other datasets are in.
- A day without Search Console data (the 2–3 days GSC lags, and days without impressions on small
  sites) costs 1 API call instead of 3, so the latest days and history of small sites sync about
  three times faster.
- New brand, "Horizon": the mark is a line that runs past a dashed 16-month horizon (what Search
  Console keeps) and ends in an orange dot (today). Lowercase `searchkeep` wordmark in Inter Tight,
  Inter Tight for website headings and IBM Plex Mono for labels, a cool Night/Fog palette with one
  Signal orange, no gradients or glows. The website hero, Open Graph image and closing call to action
  draw the same line at full width. New favicons, app icons (including a maskable icon), dashboard
  palette and Worker setup page. Brand files and usage notes are in `docs/brand/`.
- The website's "Built on data you already own" strip shows each source's and client's mark
  (monochrome, brand color on hover), and the agent panel uses the Cloudflare logo. Marks come from
  Simple Icons (the Microsoft Bing and OpenAI marks from its earlier releases).
- The docs sidebar marks the current page with a Signal dot instead of an accent bar.
- Dashboard: the GEO funnel draws its own rounded ends instead of being clipped at the corners,
  and the Overview icon is an even grid of rounded squares.
- The website's GEO funnel section is now a ribbon that narrows from crawled to cited to clicked.
  Dots stand for pages: stalled ones fade where they drop off, and clicked ones turn Signal. Each
  step shows its icon and its sources' marks. Motion is off for reduced-motion users.
- More of the website explains with visuals instead of lists:
  - Data sources: the three sources, with their marks and what each pulls, wired into the D1
    database in your account.
  - Security: a request passes Cloudflare Access, the JWT check and the setup checks on its way to
    your data, while another is refused at Access. The readiness states follow as a short stepper.
  - Ownership: each principle is a small picture (your account and no vendor server, the write
    switch that is off, usage under the free plan, GitHub's Sync fork). The full architecture
    diagram stays in the docs.
  - MCP: the tools are grouped by what they answer, and the two the chat calls are marked.
- Install with an AI agent: a two-line prompt to copy into Claude Code, Cursor, Codex or another
  agent, pointing it at `docs/deploy.md` in the repository (read with the agent's GitHub access), which now opens with the rules for agents (check GitHub and
  Cloudflare access, ask for the names, stop at [Human] steps, keep secrets out of chat). Shown as a
  compact panel with the required GitHub and Cloudflare access on the website, and in the README.
  The site build checks that the README and the website show the same prompt.
- Less copy, more layout: the website's sections now say it with one headline, one short lead line
  (kept for search engines) and a visual (tool chips, a real dashboard screenshot, the timeline, the
  diagram, the comparison table); the docs
  introduction is shorter; the dashboard drops page descriptions and restating subtitles, folds data
  notes into one line and keeps empty states to a sentence.
- Every docs page, the changelog and the privacy page now have their own Open Graph image, each with
  its own line; plus `favicon.ico`, a Safari pinned-tab icon and a GitHub social preview image
  (`docs/assets/social-preview.png`).
- The dashboard uses the brand type: Inter Tight for titles and figures, IBM Plex Mono for labels
  and chart axes, bundled with the dashboard and served by your Worker (no third-party requests).
  The locked screen and the public setup page show the horizon line, paused until every check
  passes.
- The `SITES` secret is now optional. Sites defined there keep working and appear read-only in the
  dashboard; when both define the same `id`, the secret wins. Site definitions are validated more
  strictly: a site with an invalid `brandRegex` (or other invalid field) is now skipped and reported
  by `setup_status` instead of being loaded without the field.
- [docs/deploy.md step 8](docs/deploy.md#8-enable-managed-oauth) now sets the Managed OAuth grant
  (a 15-minute access token, a two-week grant session) and the Zero Trust global session duration,
  so the dashboard and MCP clients no longer ask you to sign in again every day. A new
  troubleshooting entry, "Asked to sign in again every day", points to it.
- Working on the repository (`pnpm install`, `pnpm test` and the other commands) now needs Node.js
  22.12 or later, the minimum of the test runner Vitest 5. The root `package.json` `engines` field
  says so, and `pnpm install` warns on older versions. Deploying is not affected: Workers Builds
  reads `apps/cloudflare/.node-version` (`22`), which gives the latest Node.js 22.

### Fixed

- The Worker accepts changes under `/api/` only from the dashboard itself and from tools outside a
  browser, not from pages of other origins. CSV exports escape every text cell that a spreadsheet
  could read as a formula.
- Opening the dashboard or calling MCP while Cloudflare's API is down no longer stops the scheduled
  sync. The failed Access check cleared the ready flag, and syncing stayed off until someone opened
  the dashboard again. The request itself is still refused, now with a message that says to try again;
  the cron checks Access on its own and still stops when that check fails for a whole day. A policy
  list that could not be read is no longer taken for an app without policies. The website's
  Security page and `llms-full.txt` describe it that way too.
- The website and `llms-full.txt` say, as `docs/deploy.md` does, that a sync unit interrupted three
  times is split into shorter ranges and only a single day is skipped, not the whole range.
- Long date ranges show their newest days. The dashboard's daily charts and tables stopped at a row
  limit counted from the oldest day, so "All time" and long ranges silently ended too early: Search
  performance and AI referrals after 500 days, the overview trend after 800 days (previous period
  included), Stability after about 8 months for an app on both stores, AI crawlers after about 4
  months. Over MCP, `ai_crawlers`, `search_crawlers`, `ai_referrals`, `app_performance` and
  `app_stability` grouped by date returned only the oldest 50 or 100 days; they now return every
  period of the range by default, as `query_performance` does, accept a `limit` of up to 3,660, and
  say in a note when a limit cut rows.
- `ai_crawlers` and `search_crawlers` count every request in `totalRequests`; it was the sum of the
  rows returned, so it was too low, and the shares on the AI crawlers page too high, when a list was
  cut. The overview's AI crawler total counted only the ten busiest crawlers.
- `app_reviews` shows the current Google Play rating of an app rated in many countries. The daily
  ratings per country filled the row limit before the newest days, so the rating shown was weeks old.
- `app_revenue` lists the newest refunds of an app with many sales; they were looked for only in the
  oldest 5,000 rows of the range. `app_subscriptions` has the newest days of a trend longer than
  about 11 months.
- `app_performance` no longer flags the first days of a newly connected app, or of a metric that only
  began to be reported, as anomalies. Days before the first stored one counted as zero; a day is now
  judged only with at least 14 days of history before it, and compared with the days there are.
- Importing AI citations reads the separator from the header row, so a comma inside a value of a
  semicolon-separated file no longer splits it into two columns, and an invalid `date` is refused.
- `/api/web-vitals` and the `technical` tool refuse invalid dates instead of returning an empty or
  failed result, and a negative `limit` no longer means no limit.
- An impossible character reference (such as `&#x110000;`) in a sitemap or home page no longer makes
  the whole sitemap or the site's icon fail, and neither does a malformed review link in a Google
  Play reviews file.
- The last two date labels under a chart no longer overlap.
- The daily write budget counts what a sync pass wrote before it failed. Unchanged App Store product
  page rows are no longer written again.
- `db:check` detects schema changes without a migration again. drizzle-kit could not read the
  temporary copy of the migrations but still exited with success, so the check always passed. The
  checks that merged migrations are never edited, and that new ones apply on an existing database,
  now compare with `main` instead of the latest release tag, which does not exist yet. The website's
  Upgrading page describes the check that way too.
- The README shows all MCP tools in one table again (the last three were cut off by a blank line), and
  its repository map lists the Apple Ads package. The website's Architecture, Security, Data sources
  and FAQ pages and `llms-full.txt` match the code again: the number of tools and write actions, who
  merges, the four steps of the GEO funnel, and the app data sources, Apple Ads included.
- The Apple Ads search term report is requested the way Apple documents it: in the ad account's
  reporting time zone (`ORTZ`; Apple excludes UTC for this report), with a valid sort order and the
  campaign ID as text. If Apple refused the old request, that also kept the impression share from being read. Days of
  search terms in `app_ads` are now days of that time zone; impression share stays in UTC. Nothing
  to do by hand.
- Correcting a site's `webAnalyticsSiteTag` or `cloudflareAccountId` brings its Web Analytics history
  in: when the site has no Web Analytics data yet, the next sync goes back 90 days again. Before,
  the days synced empty with the wrong setting stayed empty. Sites with a site tag but no data are
  pulled once more after this update. Data already stored is kept as it is, so a site that has
  collected new days since it was corrected keeps its gap. Nothing to do by hand.
- A passing Cloudflare API problem (network error, time-out, HTTP 429 or 5xx) during the cron's
  Access check no longer switches the sync off until the dashboard is opened again. The pass is
  skipped and the ready flag kept; only an answer from the API (application missing, Managed OAuth
  off, a broad policy, a refused token) locks right away, and 24 hours of failed checks lock too
  (a dashboard request that finds Access set up starts that clock afresh).
  The Access check also reads an application's reusable policies at the same time instead of one
  after another.

- Follow-ups to the sync and MCP fixes above. A sync pass now holds its lease for 14 minutes: the
  time budget is checked between steps, so one step with several slow report downloads could
  outlast the old lease and let "Sync now" start a second pass; a pass the runtime stopped still
  frees the lease before the next cron pass. `geo_funnel` leaves out only a step that is more than
  a week behind and still aligns the others (one stale source made it give up on alignment).
  `query_performance` caps a daily series without `limit` at 3,660 rows also for explicit
  `start` and `end`. Listing apps no longer reads the whole review history of an app that has
  reviews in only one store (20,000 rows read for 10,000 reviews; now under 200).

- A dashboard page no longer turns into an error when its background refresh after a sync fails
  once: it keeps what it showed, which is still right, and refreshes again with the next sync. A
  reload you ask for still shows the error.

- `query_performance` grouped by `date`, `week` or `month` returned only the oldest 50 periods: a
  90-day series stopped 40 days short with no note, and MCP clients could not pass `limit` at all
  (the parameter was documented but not accepted). A time series now returns every period of the
  range (at most 3,660), `limit` works, and a note says when the limit cut rows. A two-letter
  `country` such as `us` matched nothing without a word; it is now refused with the expected form
  (`usa`).
- `geo_funnel` compared steps over different days: its default window ended on the newest Cloudflare
  day, but Search Console lags 2-3 days, so clicks looked 10-40% short. Without dates the window now
  ends on the last day every synced step has, the answer gives each step's last day
  (`latestDates`), and a note names a step that ends early.
- MCP tool hints: `reply_review` is marked destructive (posting replaces an existing reply) and
  `list_sitemaps` as reaching an external system; `list_sitemaps` no longer promises indexed counts,
  which Google stopped reporting. The server instructions now say how rates, percentages and money
  are expressed.

- A network error, time-out or server error (HTTP 5xx) no longer makes the sync ask for shorter
  date ranges for good. Each such error split the range (30 days became 9 after one HTTP 503), and
  ranges never grow back, so a few passing errors made history need many more calls. The range is
  now split only when the API refuses it, or when the same range fails three times in a row.
- Calls to the APIs, token exchanges, report downloads and your own sitemaps now have time limits
  (60 seconds; 2 minutes for report downloads). Workers' fetch has none, so a stalled upstream held a
  sync pass, and "Sync now", until the runtime ended it.
- The cron and "Sync now" no longer run a sync pass at the same time. Both made the same calls and
  the last to finish overwrote the other's rate-limit pauses and daily write count. A pass now holds
  a lease in D1; one that finds another running does nothing and says so.
- App Store report files (tab-separated and unquoted) lost every row after a value containing a
  double quote, such as an in-app purchase named `12" Ruler`: the reader took the quote as the start
  of a quoted field. Quotes now count only at the start of a field, as when the row is split.

- The daily write budget (`SYNC_DAILY_WRITE_BUDGET`) now counts rows the way D1 bills them. It
  counted the rows a write changed, but D1 bills every index entry too: one new Search Console row
  costs 4 billed rows, so a day that stopped history at the default 80,000 had really written about
  250,000 to 320,000 rows, and on D1 Free every write then failed until 00:00 UTC. The budget now
  adds up D1's own `rows_written` for everything the sync writes (brand flags and bookkeeping
  included), and brand flags also wait for the next day once it is spent. History on the free plan
  fills in more slowly but no longer runs into D1's daily limit. Nothing to change by hand; if you
  raised the budget on Workers Paid, it now means billed rows.
- Google Play's monthly earnings and subscription files, which Google rewrites every day, were
  deleted and inserted again in full each time they changed, billing every row again. Only changed
  rows are written now, and rows a file no longer has are removed.

- Queries that run on every sync pass or dashboard load read far fewer rows. D1 bills rows read and
  the free plan allows 5 million a day, and SQLite on D1 has no planner statistics, so several of
  them read every row of a site or app:
  - Looking for queries the brand regex has not classified yet read every query of every site on
    every pass (96 passes a day; 9.6 million rows a day for a site with 100,000 queries). It now
    reads only the unclassified ones: 2 rows instead of 20,000 in the new cost test.
  - The first and last day of each dataset (`list_sites`, `list_apps`, `setup_status`, the GEO
    funnel and the dashboard's start) read every row of the site or app, because SQLite seeks an
    index only for a lone `MIN` or `MAX`. Each is now its own seek, in one statement per site or
    app: 93,000 rows became 10 for a site, 80,000 became 26 for an app. `list_apps` no longer scans
    the app tables for app ids.
  - Apple Ads impression share found each term's newest day with a correlated subquery that walked
    back through all earlier days for every row (5.5 million rows read for 36,000 rows of data); it
    is now one pass over the range (37,000 rows).
  - Trimming the sync run history read the 500 kept runs on every pass; it now reads only the runs
    it deletes.

- App Store history (downloads, purchases, download referrers) of an app stayed empty while Apple
  had made no daily instance of that report since the reports were started, which for a small app
  with no downloads or purchases on those days can take weeks or never happen. History waited for
  the daily report's first day to know where to stop; it is now written right away, and the daily
  report's days replace the ones they cover when they come.

- A volume purchase through Apple Business Manager or Apple School Manager (an "institutional
  purchase": an organization can take 100,000 licenses of a free app at once) counted as
  first-time downloads, so one such day swamped the downloads trend, the conversion rates and the
  storefronts the public feeds check. The funnel totals, trend and rows by date or territory now
  leave institutional purchases out, `app_performance` names how many in a note (and as
  `volumePurchaseDownloads`), and rows by source still list them.

- Google Play stopped syncing when the service account could list the financial files but not read
  them (no **View financial data**): the first earnings or subscriptions file answered 403 and failed
  the whole Google Play sync. Such a file is now passed over with the other financial files until the
  next day, the rest of Google Play syncs, and `probe.play_finance` tries reading a financial file
  instead of only listing them, so it warns in this case too. A new version that finds more kinds of
  Play files also lists the bucket again on its first sync, instead of the next day.

- Google Play uninstalls were 0 for apps whose installs files leave "Daily Device Uninstalls" at 0
  and report them as "Uninstall events"; such a file now uses the uninstall events. Installs files
  already read are read once more, so past months are corrected too.

- On phones, short dashboard pages no longer show a large empty space under the top bar.
- Monospace identifiers in **Settings** → **Sites** and **Apps** use the dashboard's mono font
  (undefined CSS variables made them fall back to the system font).

- Apple's public App Store feeds (the opt-in `APP_STORE_PUBLIC_DATA` plugin) refuse the egress IP
  addresses of Workers with HTTP 403, so the plugin wrote nothing. When a direct call is refused,
  the calls of that run now go through Cloudflare Browser Run, like Bing's `ThrottleIP` fallback.
  Nothing to set up.

- Through Browser Run, the App Store lookup still failed with "appstore: network error": Apple sends
  the lookup API's answer as a download (`Content-Disposition: attachment`), and the browser stops
  such a navigation. Browser Run now reads a download with `fetch()` from a page on the same site,
  so ratings and chart positions arrive.

- Apple's current chart feeds (`rss.marketingtools.apple.com`) often time out with HTTP 504 after 30
  seconds (China's top paid chart, for example). One such chart failed the app's whole App Store
  public task, and the waits used up the run's time before the other apps. Now a chart that times
  out is read from the older iTunes feed, without a retry, and each chart is fetched once per sync
  run instead of once per app.

- An App Store storefront without ratings showed an average of 0 (Apple's lookup reports 0 when
  there are none); it now has no rating, and the rating shown for an app is the first storefront
  that has ratings. A paid app was looked up in the free category chart; it is now checked in the
  paid charts.

- The faster first sync no longer overloads D1. Requests that cover many days write their rows in
  bursts, and D1 answered "D1 DB is overloaded. Too many resources consumed within a 10 second
  window"; the run then failed and stayed `running` in the sync history. Now a pass pauses briefly
  after large writes, history stops for the pass at 20,000 rows, one request returns at most 10,000
  rows (larger ranges are split), and brand classification does at most 4,000 queries per pass. A
  busy database stops the pass without failing a task; the next pass continues. The final writes of
  a pass retry while the database is busy, and a run left as `running` for 20 minutes is marked as
  interrupted.
- Brand classification no longer resets D1 ("D1 DB exceeded its CPU time limit and was reset"),
  which failed every sync pass once a site had many queries. Writing the brand flags joined the
  queries table to the batch, and without planner statistics SQLite scanned all of a site's queries
  once per query in the batch (1.5 million rows read for 500 flags on a site with 3,000 queries). It
  now looks each query up by its id. A failure while writing brand flags no longer fails the pass:
  the synced data and the daily write count are kept, and the next pass continues the flags.

### Upgrade notes

- Optional, for Google Play revenue and subscriptions: Play Console → **Users and permissions** → the
  service account → **Account permissions** → turn on **View financial data, orders and
  cancellation survey responses** → **Save**, at any time after syncing. Skipping it only leaves
  Google Play revenue and subscriptions empty; `setup_status` reports `probe.play_finance` as `warn`.

- Nothing is required. The new tables are created automatically on the first request after syncing.
  A deployment without app secrets keeps working as before and syncs no app data.
- Optional, to add apps: follow [docs/deploy.md step 14a](docs/deploy.md#14a-apps-app-store-and-google-play-optional)
  after syncing. In short: set `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_PRIVATE_KEY` (a **Sales and
  Reports** key), invite the service account in the Play Console with **View app information and
  download bulk reports**, set `PLAY_REPORTS_BUCKET`, enable the Google Play Developer Reporting API,
  add the app in **Settings** → **Apps**, and start App Store reports there with a temporary Admin key
  (then revoke it). Skipping any of these only leaves that store's data empty; `setup_status` says
  which step is missing.
- Optional: to pick Cloudflare zones and Web Analytics sites from a list when adding a site, edit the
  API token in `CLOUDFLARE_API_TOKEN` (Cloudflare dashboard → **My Profile** or **Account** →
  **API Tokens** → your token → **Edit**) and add **Zone: Read** and **Account Settings: Read**.
  Without them you type the zone ID and site tag yourself.
- Optional, to stop signing in again every day: at any time, in Zero Trust → **Access controls** →
  **Applications** → `Searchkeep` → **Edit** → **Advanced settings**, set **Access token lifetime**
  to `15m` and **Grant session duration** to `336h`; then in **Access controls** → **Access
  settings**, set the global session duration to two weeks or longer (it applies to every Access
  application in your Zero Trust organization). See
  [docs/deploy.md step 8](docs/deploy.md#8-enable-managed-oauth). If you skip it, nothing breaks;
  you keep signing in about once a day.

## [0.1.0] - 2026-11-03

First release.

### Added

- One Cloudflare Worker (`apps/cloudflare`) serving the dashboard, its JSON API, the MCP endpoint
  and a cron sync every 15 minutes, backed by one D1 database.
- Data sources: Google Search Console (Search Analytics, sitemaps, URL inspection), Bing Webmaster
  Tools (traffic, query and page statistics, crawl issues), and Cloudflare (AI crawler requests, Web
  Analytics and Web Vitals).
- AI citations (the "Cited" step of the GEO funnel) imported from Bing AI Performance CSV exports,
  from the dashboard or with `POST /api/import/ai-citations`; the report has no API.
- Sync in small batches within call, time and D1 write budgets, resuming on the next pass: daily
  increments first (GSC re-pulls the last 4 days and fills gaps of up to 30 days, Bing is pulled in
  full, Cloudflare goes back 30 days for AI crawlers and 90 days for Web Analytics on the first run),
  then a 16-month GSC backfill one day at a time. History is kept beyond GSC's 16-month limit.
- MCP tools: `list_sites`, `query_performance`, `compare_periods`, `find_quick_wins`,
  `find_cannibalization`, `find_ctr_anomalies`, `find_content_decay`, `geo_funnel`, `ai_crawlers`,
  `inspect_url`, `list_sitemaps`, `setup_status`, and `submit_sitemap` (registered only with
  `ENABLE_WRITES=true`).
- Dashboard (Svelte + Vite) using the same analysis functions as the MCP tools, with **Sync now**.
- Configurable sync budgets: `GSC_ROWS_PER_DAY`, `GSC_BACKFILL_MONTHS`, `SYNC_DAILY_WRITE_BUDGET`
  and `SYNC_MAX_CALLS_PER_RUN`, with defaults sized for the free plans.
- Brand vs. non-brand filtering with `BRAND_REGEX` or a per-site `brandRegex`.
- Authentication by Cloudflare Access with Managed OAuth for MCP clients; the Worker re-verifies the
  Access JWT on every request and stays locked (`no_access`, `oauth_disabled`, `policy_too_broad`)
  until Access is configured correctly.
- Deployment by fork and Workers Builds, with an agent-executable runbook in `docs/deploy.md`. The
  Worker applies pending D1 migrations itself, so the default build token needs no D1 permission.
- Local development with `pnpm dev` and demo data (`POST /api/dev/seed`, localhost only).
- Project governance: charter, ADRs 0001–0007, roadmap, `AGENTS.md`, the maintain skill, issue and
  PR templates, labels, CODEOWNERS and CI.

[Unreleased]: https://github.com/noobnooc/searchkeep/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/noobnooc/searchkeep/releases/tag/v0.1.0
