# Features

What Searchkeep does, in detail. The short version is in the [README](../README.md).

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

![The Searchkeep dashboard: overview](assets/dashboard-overview.png)

_Screenshots use the built-in demo data (`pnpm dev`, then `POST /api/dev/seed`)._

## All features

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
- **Site traffic**: all visits and page views from Cloudflare Web Analytics per day against the
  previous period, with the top pages and the sources that sent visitors.
- **Apps (ASO)**: the store funnel of your own apps (App Store impressions, product page views and
  downloads; Google Play store listing visitors and acquisitions) by store, source and territory,
  Google Play search terms, the websites and apps that send people to your store page (your own site
  marked), ratings, reviews and crash rates. App Store reports are started once from the dashboard
  with a temporary Admin key that is never stored; the sync reads them with a Sales and Reports key.
- **Share your growth**: turn a trend into a picture for a post, with or without your site's name and
  exact numbers. It is drawn in your browser; nothing is uploaded.
- **Alerts** (opt-in): failing syncs, sudden click drops and low-star reviews, sent to any webhook or to
  your phone with [Echobell](https://echobell.one).
- **Your data stays in your account**: no telemetry, no vendor server, no third party in the path
  unless you connect one.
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
