# MCP tools

Every tool the MCP endpoint (`/mcp`) serves. To connect a client, see
[step 15 of the deploy runbook](deploy.md#15-connect-an-mcp-client).

## Tools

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
| `site_traffic`         | All visits and page views against the previous period, with top pages and sources.                      |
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
`non_brand`) and `limit` (at most 500; up to 3,660 for a daily series). `query_performance` also groups by search `appearance` and by
Google's `branded` classification, reads Google's generative AI clicks and impressions per page
(AI Overviews, AI Mode, Discover; `scope: "generativeAi"`), and
by country or device together with query or page for sites in `GSC_SEGMENT_SITES`. Results are aggregated on the server and capped,
so they stay small in your context window. The app tools take `app` instead of `site`, and an
optional `store` (`apple` or `play`). The full parameter reference is at
<https://searchkeep.dev/docs/mcp>.

The optional "Cited" step comes from Bing AI Performance, which has no API: export its CSV and
import it in **Settings** → **Import AI citations**. The step stays hidden until you do.
