<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-on-dark.svg" />
    <img alt="Searchkeep" src="docs/brand/logo-on-light.svg" height="48" />
  </picture>
</h1>

**Your search data, kept.** SEO and GEO analytics that runs in your own Cloudflare account.

Searchkeep is a self-hosted analytics tool for site owners. It runs as a single Cloudflare Worker
with a D1 database in _your_ account, analyzes only _your_ sites, and uses only first-party data you
already have access to: Google Search Console, Bing Webmaster Tools, and Cloudflare (AI and search
engine crawler traffic and Web Analytics). If you also ship iOS or Android apps, it keeps their store
data too, from App Store Connect and the Google Play Console, apart from the sites.

You use it in two ways over one data layer:

- **Ask** through MCP, from Claude, Cursor, ChatGPT or any other MCP client.
- **Look** through a built-in dashboard.

Website: <https://searchkeep.dev>

Sponsored by [**Echobell**](https://echobell.one): webhooks and emails as push notifications or calls
on your phone. [More below](#sponsor).

![The Searchkeep dashboard: GEO funnel](docs/assets/dashboard-geo-funnel.png)

## The GEO funnel, connected

Search is no longer just ten blue links. Searchkeep follows each page through the whole path from
AI crawler to visitor:

| Stage         | Question                        | Data source                                                       |
| ------------- | ------------------------------- | ----------------------------------------------------------------- |
| **Crawled**   | Do AI crawlers fetch this page? | Cloudflare AI crawler requests (by crawler, path and status)      |
| **Cited**     | Do AI answers cite this page?   | Bing AI Performance (imported from its CSV export; it has no API) |
| **AI visits** | Do people arrive from AI?       | Web Analytics page loads referred by AI assistants                |
| **Clicks**    | Do people arrive from search?   | Search Console and Bing clicks                                    |

The `geo_funnel` tool and the dashboard show every stage per page, next to classic search
performance. The funnel narrows: each stage counts only the pages that reached every earlier stage,
so Clicks are the search clicks of pages that AI crawled, cited and sent visitors to. A stage with
no data yet (such as Cited before an import) is skipped. Each stage counts its own unit, so a later
total can still be larger than an earlier one; the page counts always shrink.
Next to the stages, each page also shows its clicks and impressions from Google's AI Overviews and
AI Mode, from Search Console's generative AI data.

![The Searchkeep dashboard: overview](docs/assets/dashboard-overview.png)

_Screenshots use the built-in demo data (`pnpm dev`, then `POST /api/dev/seed`)._

## Features

- **GEO funnel per page**: crawled, then cited, then clicked.
- **Long-term history**: a sync into D1 every 15 minutes, in small batches, keeps your data for as
  long as you like, well past Google Search Console's 16-month limit. The earlier you deploy, the
  more history you keep.
- **Task-shaped analysis**: quick wins, cannibalization, CTR anomalies, content decay, period
  comparisons, brand vs. non-brand splits (your brand regex, or Google's own branded
  classification of all web search traffic).
- **Beyond web search**: Search Console's image, video, News, Discover and Google News traffic and
  search appearance (rich results, videos, ...), and optionally queries and pages per country and
  device.
- **Index coverage**: the URLs in your sitemaps are inspected in daily batches, so you can see how
  many are indexed, why the others are not, which have rich result (structured data) problems, and
  what changed.
- **Crawl stats**: Googlebot, Bingbot and other search engine crawlers from Cloudflare, by crawler,
  page, response status and day.
- **Apps (ASO)**: the store funnel of your own apps (App Store impressions, product page views and
  downloads; Google Play store listing visitors and acquisitions) by store, source and territory,
  Google Play search terms, the websites and apps that send people to your store page (your own site
  marked), ratings, reviews and crash rates. App Store reports are started once from the dashboard
  with a temporary Admin key that is never stored; the sync reads them with a Sales and Reports key.
- **Share your growth**: turn a trend into a picture for a post, with or without your site's name and
  exact numbers. It is drawn in your browser; nothing is uploaded.
- **Alerts on your phone** (opt-in): when syncing keeps failing or locks, a site's clicks drop sharply
  or an app gets a low-star review, Searchkeep posts to a webhook you set. It works out of the box
  with [Echobell](https://echobell.one); see [step 14](docs/deploy.md#14-optional-settings).
- **Your data stays in your account**: no telemetry, no vendor server, no third party in the path
  unless you connect one (an AI client, or a webhook for alerts).
  It runs on the Cloudflare free tier.
- **Read-only by default**: the only writes to external systems (`submit_sitemap`, `reply_review`)
  are off until you turn them on.
- **Secure by default**: protected by Cloudflare Access, with Managed OAuth for MCP clients
  (dynamic client registration and PKCE). The Worker re-verifies the Access JWT on every request
  and locks itself until Access is set up correctly.
- **Upgrade with one click**: "Sync fork" on GitHub, and Workers Builds rebuilds and deploys; the
  Worker applies new database migrations itself.
- **Agent-friendly**: the deploy guide is an idempotent runbook with a verification for every step,
  so an AI agent can deploy Searchkeep for you.

Not included, by design: backlink data, competitor data, rank tracking, SERP scraping and app store
keyword rankings. Apple's public App Store feeds (your own app's rating and chart position) are an
opt-in plugin, off by default.

## Install with an AI agent

Paste this into Claude Code, Cursor, Codex or any agent that can use MCP or a terminal:

```text
Deploy Searchkeep to my Cloudflare account by following docs/deploy.md
in the GitHub repository noobnooc/searchkeep.
```

**Required:** the agent needs GitHub access and Cloudflare access (an MCP server or CLI for each,
signed in as you; see [step 0](docs/deploy.md#0-choose-names-and-gather-prerequisites)). It asks
you for your domain and email, and stops at the few steps only you can do.

## Quick start

1. Fork this repository.
2. Connect the fork to Cloudflare Workers Builds (root directory `apps/cloudflare`, build command
   `pnpm run build`, deploy command `pnpm run deploy`, watch paths `apps/cloudflare/*`,
   `packages/*` and `pnpm-lock.yaml`).
3. Add a custom domain and protect it with a Cloudflare Access application with Managed OAuth.
4. Add your credentials as Worker Secrets.
5. Check readiness on the dashboard's status page, then with the `setup_status` MCP tool. Once it
   is `ready`, the cron syncs every 15 minutes; **Sync now** in the dashboard starts right away.
   Every site gets its latest days first, then history fills in for all sites; the dashboard shows
   the progress (**Settings** → **Sync**) and fills in as data arrives.

The full runbook, with click paths, CLI/API alternatives and a verification for every step, is in
**[docs/deploy.md](docs/deploy.md)**. You can hand that file to an AI agent and let it do the work;
the few steps that need a human are clearly marked.

There is no "Deploy to Cloudflare" button on purpose; see
[ADR 0005](docs/adr/0005-fork-and-workers-builds-deployment.md).

**How this deploy path is verified.** The `workers-builds` CI job replays the exact Workers Builds
commands on every change: a fresh `pnpm install --frozen-lockfile` from `apps/cloudflare`, the build
command, and a `wrangler deploy --dry-run`. Before the first release the whole path also ran for real
in Workers Builds, with exactly the settings above: the build installed the workspace, built the
dashboard into the assets, the deploy command tolerated the first (pre-database) migration attempt,
Wrangler created the D1 database from the name-only binding and uploaded the Worker with its assets,
and the retry applied the migration. A deployed Worker served the public setup page, returned
`403 locked` on `/api` and a JSON-RPC lock error on `/mcp`, and rejected forged Access JWTs.

## Architecture

```
                 Cloudflare Access (login + Managed OAuth)
                     │                        │
             dashboard + /api               /mcp            Cron Trigger (every 15 minutes)
                     │                        │                       │
                     └────────── one Worker: apps/cloudflare ─────────┘
                                              │
                                   packages/core (domain + analysis)
                                     │                      │
                          Store interface             Source adapters
                          (packages/store-d1 → D1)    (GSC, Bing, Cloudflare APIs)
```

- **One Worker, three entrances**: the dashboard (and its JSON API), the MCP endpoint, and the
  scheduled sync all call the same core and the same D1 database.
- **Authentication is Cloudflare Access**: the application contains no OAuth server. It verifies
  the `Cf-Access-Jwt-Assertion` JWT against your team domain's JWKS and your application's AUD tag.
- **Lock until ready**: until Access and Managed OAuth are configured correctly and the policy is
  tight, the dashboard only shows a setup guide, the API and MCP refuse requests, and the cron does
  not sync. Each cron pass re-checks Access through the API and locks again if it was loosened. A
  pass during a passing API outage is skipped instead; the cron locks only after a day of failures.
- **Portable core**: `packages/core` uses only Web standard APIs (fetch, Request/Response,
  WebCrypto). Platform-specific code lives only in `apps/cloudflare` and `packages/store-d1`, so a
  Node runtime or a Postgres store can be added later without rewriting the core.

Routes served by the Worker:

| Route         | What                                                                              |
| ------------- | --------------------------------------------------------------------------------- |
| `/`           | Dashboard (single-page app served as static assets); the setup guide while locked |
| `/sw.js`      | Service worker that makes the dashboard installable (caches only `/assets/*`)     |
| `/setup`      | Setup guide (generic steps only, never shows data)                                |
| `/healthz`    | Liveness check, returns only `{"ok":true}`                                        |
| `/robots.txt` | Disallows all crawlers, so the deployment is never indexed                        |
| `/mcp`        | MCP endpoint (Streamable HTTP, stateless)                                         |
| `/api/status` | Readiness state and checks                                                        |
| `/api/*`      | JSON API used by the dashboard (see below)                                        |

The JSON API mirrors the tools. Query parameters use the same names as the MCP tools.

- Sites: `/api/sites`, `/api/overview`, `/api/performance`, `/api/compare`, `/api/quick-wins`,
  `/api/cannibalization`, `/api/ctr-anomalies`, `/api/content-decay`, `/api/geo-funnel`,
  `/api/ai-crawlers`, `/api/search-crawlers`, `/api/index-coverage`, `/api/ai-referrals`,
  `/api/web-vitals`, `/api/crawl-issues`, `/api/sitemaps` and `POST /api/inspect`.
- Apps: `/api/apps`, `/api/app-performance`, `/api/app-search-terms`, `/api/app-reviews`,
  `/api/app-stability`, `/api/app-framework-report`, `/api/app-ads`, `/api/app-changes`,
  `/api/app-revenue`, `/api/app-breakdown` and `/api/app-subscriptions`.
- Sync and setup: `/api/setup-status`, `/api/sync-progress`, `/api/sync-runs`, `POST /api/sync`,
  `POST /api/import/ai-citations`, `/api/alerts`, `POST /api/alerts/test`, and `/api/discover` and `/api/app-discover`, which list what the
  stored credentials can see so the dashboard can offer choices instead of asking for identifiers.
- Sites and apps managed in the dashboard: `GET` and `POST /api/site-configs`,
  `DELETE /api/site-configs/:id`, `GET` and `POST /api/app-configs`, `DELETE /api/app-configs/:id`,
  and `POST /api/app-configs/:id/enable-app-store`, which starts App Store reports with a temporary
  Admin key that is never stored (ADR 0009).

`/api/site-icon?site=<id>` returns the site's own icon for the site switcher, read from the site
itself (its apple-touch-icon, icon or `/favicon.ico`), never from a third-party icon service.
`/api/app-icon?app=<id>` returns the app's icon: its newest build's icon from App Store Connect,
else its linked site's icon. Without a valid Access JWT, `/api/*` returns 403 `{"code":"locked","state":"no_access",...}` and `/mcp`
returns a JSON-RPC error.

The decisions behind this design are recorded in [docs/adr/](docs/adr/README.md).

## Repository map

```
apps/
  cloudflare/          Worker entry (Hono) and wrangler.jsonc
  site/                searchkeep.dev website (SvelteKit; deployed by the project, not by users)
packages/
  core/                Domain model, analysis logic, Store / Auth / Source interfaces
  store-d1/            Drizzle schema, D1 migrations, D1 implementation of Store
  mcp/                 MCP tool definitions (call core only)
  dashboard/           Dashboard UI (Svelte + Vite single-page app)
  sources/gsc/         Google Search Console adapter
  sources/bing/        Bing Webmaster Tools adapter
  sources/cloudflare/  Cloudflare GraphQL Analytics adapter
  sources/app-store-connect/  App Store Connect adapter (analytics reports, reviews)
  sources/google-play/        Google Play adapter (Console bulk reports, Developer Reporting API)
  sources/app-store-public/   Opt-in plugin: Apple's public App Store feeds
  sources/apple-ads/          Optional: Apple Ads Platform API adapter (search terms, read-only)
docs/
  charter.md           Mission and principles (maintainers only)
  adr/                 Architecture decision records
  roadmap.md           Current version scope
  deploy.md            Deploy runbook for humans and agents
  maintainers.md       Repository setup, releases and the website (maintainers)
.claude/skills/maintain/SKILL.md   Automated maintenance loop
AGENTS.md              Instructions for AI agents working on this repository
```

## MCP tools

| Tool                   | What it does                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `list_sites`           | Lists configured sites, their connected sources and the date range stored per dataset.                  |
| `query_performance`    | Clicks, impressions, CTR and position by date, dimension and filter, from GSC or Bing.                  |
| `compare_periods`      | Compares two periods and surfaces the queries and pages that moved most.                                |
| `find_quick_wins`      | Queries ranking 8–20 (by default) with high impressions, ranked by clicks available.                    |
| `find_cannibalization` | Queries where several of your pages compete for the same ranking.                                       |
| `find_ctr_anomalies`   | Queries whose CTR is clearly below what their position predicts.                                        |
| `find_content_decay`   | Pages whose clicks keep declining.                                                                      |
| `geo_funnel`           | Per page: AI crawler requests, imported Bing AI citations, AI referral visits and clicks; as a funnel.  |
| `ai_crawlers`          | AI crawler requests by crawler, operator, purpose, path, status or date.                                |
| `search_crawlers`      | Search engine crawler requests (Googlebot, Bingbot, ...): Search Console's Crawl stats, kept.           |
| `ai_referrals`         | Visits AI assistants (ChatGPT, Perplexity, ...) sent, by assistant, page or date.                       |
| `technical`            | Core Web Vitals per page rated against Google's thresholds, and Bing crawl issues.                      |
| `index_coverage`       | Indexed and not-indexed sitemap URLs by coverage state, rich result issues and recent changes.          |
| `inspect_url`          | Live Google Search Console URL inspection.                                                              |
| `list_sitemaps`        | Lists the sitemaps Search Console knows and their status.                                               |
| `submit_sitemap`       | Submits a sitemap to GSC. **Only registered with `ENABLE_WRITES=true`**; needs GSC Full access.         |
| `setup_status`         | Reports configuration, readiness and the last sync, so you (or an agent) can verify a deploy.           |
| `list_apps`            | Lists configured apps, their connected stores, App Store report status and stored data.                 |
| `app_performance`      | Store funnel, revenue and sessions per store and period; by date, territory, source or referrer.        |
| `app_search_terms`     | Google Play search terms: visitors, acquisitions, conversion, change and low converters.                |
| `app_reviews`          | Ratings over time, star distribution and reviews, filtered by stars, territory, version, text.          |
| `app_stability`        | Crash and ANR rates and counts (Google Play), crash counts and all crashes (App Store), with why empty. |
| `app_subscriptions`    | Subscriptions: Google Play new, canceled and active; App Store states, trials, renewals, churn.         |
| `app_breakdown`        | Per app version, device or OS version: installs, ratings, sessions, crashes and ANRs.                   |
| `app_changes`          | What changed on the store page and when: versions, names, keywords, texts, tracks, before/after.        |
| `app_revenue`          | App Store revenue per product: USD estimate, or exact per currency with Sales and Trends; refunds.      |
| `app_framework_report` | An app's chosen App Store Framework Usage report (notifications, Focus, calls, ...), by any dimension.  |
| `app_ads`              | Apple Ads search terms of your campaigns, with impression share and search popularity (optional).       |
| `reply_review`         | Replies to an App Store or Google Play review, preview first. **Only with `ENABLE_WRITES=true`**.       |

All tools are read-only except `submit_sitemap` and `reply_review`. Common parameters: `site`, `start` and `end`
(`YYYY-MM-DD`), `days` (default 28), `source` (`gsc` or `bing`, default `gsc`), `searchType` (`web`,
`image`, `video`, `news`, `discover`, `googleNews` or `webMultimodal`, default `web`), `brand` (`all`, `brand` or
`non_brand`) and `limit` (at most 500). `query_performance` also groups by search `appearance` and by
Google's `branded` classification, reads Google's generative AI clicks and impressions per page
(AI Overviews, AI Mode, Discover; `scope: "generativeAi"`), and
by country or device together with query or page for sites in `GSC_SEGMENT_SITES`. Results are aggregated on the server and capped,
so they stay small in your context window. The app tools take `app` instead of `site`, and an
optional `store` (`apple` or `play`). The full parameter reference is at
<https://searchkeep.dev/docs/mcp>.

The optional "Cited" step comes from Bing AI Performance, which has no API: export its CSV and
import it in **Settings** → **Import AI citations**. The step stays hidden until you do.

## Principles

Searchkeep is guided by a short [charter](docs/charter.md). In priority order:

1. Your data stays in your own account.
2. Only first-party data you have rights to; no backlinks, competitors or rank scraping.
3. Self-hosted with zero operations: free-tier friendly, upgrade by syncing your fork.
4. Read-only by default.
5. The core does not depend on any platform.
6. Docs are written for agents to execute: every step repeatable and verifiable.
7. Few dependencies; prefer Web standard APIs.

## Sponsor

<a href="https://echobell.one"><img alt="Echobell" src="docs/assets/echobell.png" width="72" align="left" /></a>

**[Echobell](https://echobell.one)** turns webhooks, emails and AI agents into push notifications, or
phone calls for what cannot wait, on iPhone, Apple Watch and Android. Point Searchkeep's alerts at an
Echobell channel and your phone tells you when a site needs you.

<sub>Echobell is made by the maintainer of Searchkeep.</sub>

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) first. If you work on this
repository with an AI agent, the agent must follow [AGENTS.md](AGENTS.md). Security issues: see
[SECURITY.md](SECURITY.md). Changes and upgrade notes: [CHANGELOG.md](CHANGELOG.md).

To run Searchkeep locally with demo data (dev mode skips Access, for requests to `localhost` only):

```sh
pnpm install
cp apps/cloudflare/.dev.vars.example apps/cloudflare/.dev.vars
pnpm dev                                  # http://localhost:8787
curl -X POST localhost:8787/api/dev/seed  # in another terminal
```

## License

[MIT](LICENSE)
