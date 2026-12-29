<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-on-dark.svg" />
    <img alt="Searchkeep" src="docs/brand/logo-on-light.svg" height="48" />
  </picture>
</h1>

**Your search data, kept.** Self-hosted SEO and GEO analytics that runs in your own Cloudflare
account, on data you already own: Google Search Console, Bing Webmaster Tools and Cloudflare, plus
App Store Connect and Google Play if you ship apps.

Is it for you? Ask an AI; it reads the docs first:

<a href="https://claude.ai/new?q=Read%20https%3A%2F%2Fsearchkeep.dev%2Fllms-full.txt%20and%20tell%20me%20what%20Searchkeep%20does%2C%20how%20it%20works%20and%20what%20it%20does%20not%20do.%20Then%20ask%20me%20about%20my%20sites%20and%20apps%2C%20and%20help%20me%20decide%20whether%20it%20fits%20me."><img alt="Ask Claude about Searchkeep" src="docs/assets/ask-claude.svg" height="36" /></a>
<a href="https://chatgpt.com/?q=Read%20https%3A%2F%2Fsearchkeep.dev%2Fllms-full.txt%20and%20tell%20me%20what%20Searchkeep%20does%2C%20how%20it%20works%20and%20what%20it%20does%20not%20do.%20Then%20ask%20me%20about%20my%20sites%20and%20apps%2C%20and%20help%20me%20decide%20whether%20it%20fits%20me."><img alt="Ask ChatGPT about Searchkeep" src="docs/assets/ask-chatgpt.svg" height="36" /></a>

[Website](https://searchkeep.dev) · [Deploy](docs/deploy.md) · [Features](docs/features.md) ·
[MCP tools](docs/mcp.md) · [Architecture](docs/architecture.md)

![The Searchkeep dashboard: GEO funnel](docs/assets/dashboard-geo-funnel.png)

## What you get

- **The GEO funnel, per page:** which pages AI crawlers fetch, AI answers cite, and AI assistants and
  search send visitors to.
- **History that stays:** your data is kept in your own D1 database, past Search Console's 16-month
  limit. The earlier you deploy, the more you keep.
- **Answers, not only charts:** quick wins, cannibalization, CTR anomalies, content decay and index
  coverage.
- **Two ways in:** ask from Claude, ChatGPT, Cursor or any MCP client, or look at the built-in
  dashboard.
- **Your apps too:** store funnel, search terms, reviews and crash rates from the App Store and
  Google Play.
- **Private by default:** no telemetry and no vendor server, read-only unless you turn writes on,
  behind Cloudflare Access. It runs on the Cloudflare free tier.

No backlinks, competitor data or rank tracking, [by design](docs/charter.md). The full list is in
[docs/features.md](docs/features.md).

## Install with an AI agent

Paste this into Claude Code, Cursor, Codex or any agent that can use MCP or a terminal:

```text
Deploy Searchkeep to my Cloudflare account by following docs/deploy.md
in the GitHub repository noobnooc/searchkeep.
```

The agent needs GitHub and Cloudflare access, signed in as you
([step 0](docs/deploy.md#0-choose-names-and-gather-prerequisites)). It asks for your domain and
email, and stops at the few steps only you can do.

**By hand:** follow the same runbook, [docs/deploy.md](docs/deploy.md). You fork this repository,
connect it to Cloudflare Workers Builds, protect it with Cloudflare Access and add your credentials.
It takes about 30–45 minutes. To upgrade later, click **Sync fork** on GitHub.

## Contributing

Contributions are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md), which also covers running
Searchkeep locally with demo data. AI agents must follow [AGENTS.md](AGENTS.md). Report security
issues as described in [SECURITY.md](SECURITY.md). Changes and upgrade notes are in
[CHANGELOG.md](CHANGELOG.md).

## Sponsor

<a href="https://echobell.one"><img alt="Echobell" src="docs/assets/echobell.png" width="72" align="left" /></a>

**[Echobell](https://echobell.one)** turns webhooks and emails into notifications and calls on your
phone. Made by the maintainer of Searchkeep.

<br clear="left" />

## License

[MIT](LICENSE)
