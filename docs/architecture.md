# Architecture

How Searchkeep is built: one Worker, its routes, and what lives where in this repository.

## Overview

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
  `/api/traffic`, `/api/web-vitals`, `/api/crawl-issues`, `/api/sitemaps` and `POST /api/inspect`.
- Apps: `/api/apps`, `/api/app-performance`, `/api/app-search-terms`, `/api/app-reviews`,
  `/api/app-stability`, `/api/app-framework-report`, `/api/app-ads`, `/api/app-changes`,
  `/api/app-revenue`, `/api/app-breakdown` and `/api/app-subscriptions`.
- Sync and setup: `/api/setup-status`, `/api/sync-progress`, `/api/sync-runs`, `POST /api/sync`,
  `POST /api/import/ai-citations`, `GET` and `POST /api/alerts`,
  `DELETE /api/alerts/:id`, `POST /api/alerts/:id/test`, and `/api/discover` and `/api/app-discover`, which list what the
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

The decisions behind this design are recorded in [docs/adr/](adr/README.md).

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
  features.md          Everything Searchkeep does, in detail
  architecture.md      This file
  mcp.md               MCP tool reference
  roadmap.md           Current version scope
  deploy.md            Deploy runbook for humans and agents
  maintainers.md       Repository setup, releases and the website (maintainers)
.claude/skills/maintain/SKILL.md   Automated maintenance loop
AGENTS.md              Instructions for AI agents working on this repository
```

## How the deploy path is verified

The `workers-builds` CI job replays the exact Workers Builds
commands on every change: a fresh `pnpm install --frozen-lockfile` from `apps/cloudflare`, the build
command, and a `wrangler deploy --dry-run`. Before the first release the whole path also ran for real
in Workers Builds, with exactly the settings above: the build installed the workspace, built the
dashboard into the assets, the deploy command tolerated the first (pre-database) migration attempt,
Wrangler created the D1 database from the name-only binding and uploaded the Worker with its assets,
and the retry applied the migration. A deployed Worker served the public setup page, returned
`403 locked` on `/api` and a JSON-RPC lock error on `/mcp`, and rejected forged Access JWTs.
