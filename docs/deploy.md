# Deploy Searchkeep

This runbook deploys Searchkeep into your own Cloudflare account. It is written so that an AI agent
can execute it directly and a non-technical person can follow it by hand.

- Every step is **idempotent**: running it again does no harm. If a step is already done, its
  **Verify** check passes and you move on.
- Every step ends with **Verify**. Do not continue until it passes.
- **[Human]** marks steps that only a person can do (accepting terms, authorizing apps, signing in
  to Google or Bing). An agent must stop at these steps, tell the person exactly what to do, and
  resume when they confirm.
- **[Agent or human]** steps have a dashboard path and a CLI or API alternative.
- Values in angle brackets are yours to substitute, for example `<your-domain>`.
- Never paste secrets into issues, pull requests, chat logs or commits. Your fork is public.

**For AI agents.** A person asked you to deploy Searchkeep with this runbook (the prompt in the
README's [Install with an AI agent](../README.md#install-with-an-ai-agent) points here). Then:

1. Check that you have **GitHub access** (the GitHub MCP server or `gh`, signed in as the person)
   and **Cloudflare access** (the Cloudflare MCP server signed in as them, or a short-lived deploy
   token, see [step 0](#0-choose-names-and-gather-prerequisites)). If either is missing, say so and
   stop.
2. Ask for the names in step 0 first: their GitHub username, the hostname for Searchkeep and the
   one email address Cloudflare Access should let in.
3. Go step by step, and run each **Verify** before moving on.
4. At every **[Human]** step, stop, tell the person exactly what to do, and wait for them.
5. Never ask for API keys or private keys in the chat: set secrets with `wrangler secret put` or the
   Cloudflare API.
6. Finish with [step 16](#16-verify-readiness) and show the person the result.

Time needed: about 30–45 minutes the first time.

## Overview

| #   | Step                                                                                    | Who                                                       |
| --- | --------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 0   | [Choose names and gather prerequisites](#0-choose-names-and-gather-prerequisites)       | Human                                                     |
| 1   | [Fork the repository](#1-fork-the-repository)                                           | Agent or human                                            |
| 2   | [Authorize the Cloudflare GitHub App](#2-authorize-the-cloudflare-github-app)           | **Human, once**                                           |
| 3   | [Create the Worker with Workers Builds](#3-create-the-worker-with-workers-builds)       | Agent or human                                            |
| 4   | [Add a custom domain](#4-add-a-custom-domain)                                           | Agent or human                                            |
| 5   | [Turn off workers.dev and preview URLs](#5-turn-off-workersdev-and-preview-urls)        | Agent or human                                            |
| 6   | [Create a Zero Trust organization](#6-create-a-zero-trust-organization)                 | **Human, once**                                           |
| 7   | [Create the Access application and policy](#7-create-the-access-application-and-policy) | Agent or human                                            |
| 8   | [Enable Managed OAuth](#8-enable-managed-oauth)                                         | Agent or human                                            |
| 9   | [Store the Access team domain and AUD](#9-store-the-access-team-domain-and-aud)         | Agent or human                                            |
| 10  | [Cloudflare account ID and API token](#10-cloudflare-account-id-and-api-token)          | Human (token), agent (secrets)                            |
| 11  | [Add your sites](#11-add-your-sites)                                                    | Human (dashboard) or agent (`SITES`)                      |
| 12  | [Google Search Console service account](#12-google-search-console-service-account)      | Human, or agent with gcloud; GSC user step is **Human**   |
| 13  | [Bing Webmaster Tools API key](#13-bing-webmaster-tools-api-key)                        | **Human** (key), agent (secret)                           |
| 14  | [Optional settings](#14-optional-settings)                                              | Agent or human                                            |
| 15  | [Connect an MCP client](#15-connect-an-mcp-client)                                      | Human (sign-in)                                           |
| 16  | [Verify readiness](#16-verify-readiness)                                                | Agent or human                                            |
| 17  | [Run the first sync](#17-run-the-first-sync)                                            | Automatic (cron), or human / agent with a browser session |

Then: [Troubleshooting](#troubleshooting) · [Upgrading](#upgrading) · [Uninstalling](#uninstalling)

## How to set a Worker Secret

Every configuration value is a Worker **Secret**. Nothing is stored in the repository. Several steps
below say "set secret `NAME`"; use either method.

**Dashboard:** Workers & Pages → `searchkeep` → **Settings** → **Variables and Secrets** → **Add** →
Type **Secret** → enter the name and value → **Deploy**. To change a value, edit the existing secret.

**CLI** (from a clone of your fork, after `pnpm install`):

```sh
cd apps/cloudflare
pnpm exec wrangler secret put NAME          # prompts for the value; nothing is echoed
```

Without a clone, use `npx wrangler@4 secret put NAME --name searchkeep`. `wrangler secret put`
also reads the value from standard input, for example `wrangler secret put SITES < sites.json`.
Run `wrangler login` first. (An agent without a browser can instead export its deployment token as
`CLOUDFLARE_API_TOKEN` and the account ID as `CLOUDFLARE_ACCOUNT_ID` in its shell for these
commands; that shell variable is unrelated to the read-only `CLOUDFLARE_API_TOKEN` secret of step
10.) CLI commands in the steps below assume you are in `apps/cloudflare` of your clone.

Setting a secret again overwrites it, so this is idempotent. Each change creates a new deployment of
the Worker within seconds.

**Verify:** `pnpm exec wrangler secret list` (or the dashboard list) shows the secret's **name**. Values
are never shown, which is expected.

### Configuration reference

| Secret                    | Required | Set in step | What                                                                                                                                                                             |
| ------------------------- | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ACCESS_TEAM_DOMAIN`      | yes      | 9           | Your Access team domain, for example `myteam.cloudflareaccess.com`                                                                                                               |
| `ACCESS_AUD`              | yes      | 9           | Application Audience (AUD) tag of the Access application                                                                                                                         |
| `CLOUDFLARE_ACCOUNT_ID`   | yes      | 10          | Your Cloudflare account ID                                                                                                                                                       |
| `CLOUDFLARE_API_TOKEN`    | yes      | 10          | Read-only API token (Account Analytics, Zone Analytics, Access: Apps and Policies); needed for the Access check                                                                  |
| `SITES`                   | no       | 11          | JSON array describing your sites; optional, sites can be added in the dashboard instead                                                                                          |
| `GSC_CLIENT_EMAIL`        | for GSC  | 12          | `client_email` from the service account key JSON                                                                                                                                 |
| `GSC_PRIVATE_KEY`         | for GSC  | 12          | `private_key` from the service account key JSON (real line breaks or literal `\n`)                                                                                               |
| `BING_API_KEY`            | for Bing | 13          | Bing Webmaster Tools API key (treat it as a password)                                                                                                                            |
| `BRAND_REGEX`             | optional | 14          | Default brand regex, matched case-insensitively, for example `acme\|acme\s?corp`                                                                                                 |
| `ENABLE_WRITES`           | optional | 14          | `true` to enable `submit_sitemap` (GSC **Full** permission) and `reply_review` (a reply key or Play permission)                                                                  |
| `GSC_ROWS_PER_DAY`        | optional | 14          | Max query × page rows stored per day from GSC, 100–100000. Default `2500`                                                                                                        |
| `GSC_BACKFILL_MONTHS`     | optional | 14          | Months of GSC history to backfill, 0–16. Default `16`                                                                                                                            |
| `SYNC_DAILY_WRITE_BUDGET` | optional | 14          | Rows written per UTC day (as D1 bills them) after which history (GSC backfill, Cloudflare lookback) waits. Default `80000` (D1 Free allows 100000)                               |
| `SYNC_MAX_CALLS_PER_RUN`  | optional | 14          | Max outbound API calls per sync pass, 5–900. Default `35` (Workers Free allows 50); on Workers Paid use `100` or more                                                            |
| `GSC_SEARCH_TYPES`        | optional | 14          | Search Console search types synced besides web search. Default `image,video,news,discover,googleNews`; add `webMultimodal` for Google Lens and Circle to Search; `none` for none |
| `GSC_SEARCH_APPEARANCE`   | optional | 14          | `false` to stop syncing search appearance (rich results, videos, ...). Default `true`                                                                                            |
| `GSC_BRANDED`             | optional | 14          | `false` to stop syncing Google's branded / non-branded split of web search. Default `true`                                                                                       |
| `GSC_GENERATIVE_AI`       | optional | 14          | `false` to stop syncing clicks and impressions from Google's generative AI features (AI Overviews, AI Mode, Discover). Default `true`                                            |
| `GSC_SEGMENT_SITES`       | optional | 14          | Site ids (comma-separated) or `all` whose queries and pages are also synced per country and device. Default none                                                                 |
| `GSC_INSPECTIONS_PER_DAY` | optional | 14          | URL inspections per site and day for index coverage, 0–2000. Default `200`; `0` turns index coverage off                                                                         |
| `APPS`                    | no       | 14a         | JSON array describing your apps; optional, apps can be added in the dashboard instead                                                                                            |
| `ASC_KEY_ID`              | for apps | 14a         | Key ID of an App Store Connect API key with the **Sales and Reports** role (never an Admin key)                                                                                  |
| `ASC_ISSUER_ID`           | for apps | 14a         | Issuer ID shown above the App Store Connect API keys                                                                                                                             |
| `ASC_PRIVATE_KEY`         | for apps | 14a         | Contents of that key's `AuthKey_<KEY ID>.p8` file                                                                                                                                |
| `ASC_VENDOR_NUMBER`       | optional | 14a         | Vendor number from Payments and Financial Reports: exact App Store revenue per product (Sales and Trends)                                                                        |
| `PLAY_REPORTS_BUCKET`     | for apps | 14a         | Cloud Storage bucket of your Play Console reports, `pubsite_prod_rev_…` (the full `gs://` URI is accepted)                                                                       |
| `PLAY_CLIENT_EMAIL`       | optional | 14a         | Service account for Google Play, when it is not the Search Console one (`GSC_CLIENT_EMAIL`)                                                                                      |
| `PLAY_PRIVATE_KEY`        | optional | 14a         | Its private key, when `PLAY_CLIENT_EMAIL` is set                                                                                                                                 |
| `PLAY_METADATA`           | optional | 14a         | `true` to snapshot Google Play store listings and tracks daily for `app_changes` (Android Publisher API, opt-in)                                                                 |
| `PLAY_REVIEWS_API`        | optional | 14a         | `true` to read Google Play reviews of the last week every 4 hours (needs "Reply to reviews")                                                                                     |
| `ASC_REPLY_KEY_ID`        | optional | 14a         | Key ID of a second App Store Connect key with the **Customer Support** role, only for `reply_review`                                                                             |
| `ASC_REPLY_PRIVATE_KEY`   | optional | 14a         | That key's `.p8` file contents                                                                                                                                                   |
| `APPLE_ADS_CLIENT_ID`     | optional | 14a         | Apple Ads API user's `clientId` (Account Settings → API in ads.apple.com)                                                                                                        |
| `APPLE_ADS_TEAM_ID`       | optional | 14a         | Its `teamId`                                                                                                                                                                     |
| `APPLE_ADS_KEY_ID`        | optional | 14a         | Its `keyId`                                                                                                                                                                      |
| `APPLE_ADS_PRIVATE_KEY`   | optional | 14a         | The `private-key.pem` whose public key was uploaded                                                                                                                              |
| `APPLE_ADS_ACCOUNT_ID`    | optional | 14a         | Read only this ad account; default every account the API user sees                                                                                                               |
| `APP_STORE_PUBLIC_DATA`   | optional | 14a         | `true` to turn on the opt-in plugin that reads Apple's public App Store feeds (your app's rating and chart position)                                                             |
| `ALERT_WEBHOOK_URL`       | optional | 14          | An alert webhook (https), instead of adding it in the dashboard. Treat it as a password                                                                                          |

`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are required even if you use no Cloudflare data:
they are how Searchkeep checks your Access setup. Values that do not parse (invalid JSON in `SITES`,
a bad regex) never crash the Worker; the dashboard's status page and `setup_status` list them as
configuration errors. Numbers outside a setting's range are clamped.

## 0. Choose names and gather prerequisites

**Who:** Human.

You need:

- A **Cloudflare account** (the Free plan is enough) with at least one domain (zone) active on
  Cloudflare. Searchkeep runs on a hostname in that zone, for example `searchkeep.example.com`.
  Sites you want AI crawler data for must be proxied through Cloudflare.
- A **GitHub account**.
- **Google Search Console** access to your properties, as an **Owner** (only owners can add users).
- **Bing Webmaster Tools** with your sites verified (optional but recommended; its AI Performance
  CSV export provides the "Cited" stage of the GEO funnel, see
  [Troubleshooting](#the-geo-funnel-has-no-cited-step)).
- Optional, for agents or command-line use: `git`, Node.js 22.19+, pnpm (the version in the root
  `package.json` `packageManager` field), the GitHub CLI `gh` or a GitHub MCP server, `curl`, `jq`,
  and `gcloud` for step 12. An agent working with Cloudflare needs either the Cloudflare MCP server
  (signed in as you) or a short-lived API token you create for the deployment with edit permissions
  for Workers Scripts, Workers CI (Builds), Access: Apps and Policies, Access: Organizations,
  Identity Providers, and Groups (for the global session in step 8), and read access to your zones. Delete that token when you are done. It is separate from the read-only runtime token in
  step 10. The API examples below read it from the shell variable `CF_DEPLOY_TOKEN`
  (`read -rs CF_DEPLOY_TOKEN && export CF_DEPLOY_TOKEN`); with the Cloudflare MCP server, make the
  same requests through its tools instead.

Write down:

| Placeholder     | Example                            | Where it comes from                        |
| --------------- | ---------------------------------- | ------------------------------------------ |
| `<your-domain>` | `searchkeep.example.com`           | You choose; must not have a DNS record yet |
| `<zone>`        | `example.com`                      | The Cloudflare zone that contains it       |
| `<github-user>` | `octocat`                          | Your GitHub username                       |
| `<account-id>`  | `023e105f4ecef8ad9ca31a8372d0c353` | Step 10                                    |
| `<your-email>`  | `you@example.com`                  | The email address you sign in with         |

**Verify:** `<zone>` is listed as **Active** under **Domains** (or **Websites**) in the Cloudflare
dashboard, and `<your-domain>` has no existing DNS record in that zone.

## 1. Fork the repository

**Who:** Agent or human.

**Dashboard:** open <https://github.com/noobnooc/searchkeep> → **Fork** → owner `<github-user>`,
repository name `searchkeep`, keep "Copy the `main` branch only" checked → **Create fork**.

**CLI / agent:**

```sh
gh repo fork noobnooc/searchkeep --clone=false
```

With a GitHub MCP server, use its `fork_repository` tool with owner `noobnooc` and repo `searchkeep`.
If the fork already exists, GitHub returns the existing fork; that is fine.

Do not commit anything to your fork's `main`. All configuration goes into Worker Secrets, and keeping
`main` identical to upstream makes "Sync fork" conflict-free.

**Verify:**

```sh
gh repo view <github-user>/searchkeep --json parent --jq .parent.nameWithOwner
# prints: noobnooc/searchkeep
```

## 2. Authorize the Cloudflare GitHub App

**Who:** **[Human]**, once per GitHub account.

This happens inside the flow of step 3: when you choose **Import a repository** and **Connect
GitHub** for the first time, GitHub asks you to install the **Cloudflare Workers and Pages** app.
Choose **Only select repositories** → `<github-user>/searchkeep` → **Install & Authorize**.

If the app is already installed but cannot see the fork: GitHub → **Settings** → **Applications** →
**Installed GitHub Apps** → **Cloudflare Workers and Pages** → **Configure** → add
`<github-user>/searchkeep` under **Repository access** → **Save**.

**Verify:** on <https://github.com/settings/installations>, **Cloudflare Workers and Pages** lists
`<github-user>/searchkeep` (or "All repositories").

## 3. Create the Worker with Workers Builds

**Who:** Agent or human. The dashboard is the simplest path because it creates the Worker, the
repository connection and the build trigger in one go.

**Dashboard:**

1. Cloudflare dashboard → **Workers & Pages** → **Create application** → **Import a repository**
   (or **Continue with GitHub**).
2. Select the GitHub account and `<github-user>/searchkeep`.
3. Configure the project:
   - **Project name:** `searchkeep` (must match the Worker name in `wrangler.jsonc`)
   - **Build command:** `pnpm run build`
   - **Deploy command:** `pnpm run deploy`
   - **Advanced settings** → **Root directory** (path): `apps/cloudflare`
4. **Create and deploy**. The first build installs dependencies, builds the dashboard into the
   Worker's static assets, deploys, and creates the D1 database `searchkeep` automatically (the
   repository only names the binding `DB`; the database ID is stored in your Cloudflare account,
   never in Git). The remote migration step is normally skipped on Workers Builds; see **About
   migrations** below.
5. Open the Worker → **Settings** → **Build**:
   - **Build watch paths** → **Include paths:** `apps/cloudflare/*`, `packages/*` and
     `pnpm-lock.yaml`
   - **Branch control:** production branch `main`; turn **off** builds for non-production branches.

**API alternative (agent):** the Workers Builds API needs the Worker to exist and the GitHub App
installation from step 2, so agents usually let the human do sub-steps 1–4 and then check or fix the
trigger by API (permission: Workers CI Write):

```sh
# Worker tag (external_script_id)
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/workers/scripts" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq -r '.result[] | select(.id=="searchkeep") | .tag'

# Current trigger(s)
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/builds/workers/<script-tag>/triggers" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq '.result'

# Fix a trigger in place
curl -s -X PATCH "https://api.cloudflare.com/client/v4/accounts/<account-id>/builds/triggers/<trigger-uuid>" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" -H "Content-Type: application/json" \
  --data '{"root_directory":"apps/cloudflare","build_command":"pnpm run build","deploy_command":"pnpm run deploy","branch_includes":["main"],"path_includes":["apps/cloudflare/*","packages/*","pnpm-lock.yaml"]}'
```

Creating everything by API uses `PUT .../builds/repos/connections`, `POST .../builds/tokens` and
`POST .../builds/triggers` with the same fields plus `external_script_id`, `repo_connection_uuid`,
`build_token_uuid`, `trigger_name`, `branch_excludes: []` and `path_excludes: []`.

**About migrations:** the deploy command (`apps/cloudflare/scripts/deploy.mjs`) tries to apply D1
migrations remotely, deploys, then tries the migrations once more, and never fails because of them.
The default Workers Builds build token has no D1 permission, so on Workers Builds the remote step is
skipped with a warning (`Remote migration skipped ...`). That is expected and fine: the Worker
applies any pending migrations itself on its first request and tracks them in the same
`d1_migrations` table wrangler uses, so the two paths never apply a migration twice. If you want the
build to migrate as well, add **D1 Edit** to the build token (optional).

The watch paths make a change to the Worker, its packages or its dependencies trigger a build, while
changes that only touch the docs or the website (`apps/site`) do not.

**Verify:**

- Workers & Pages → `searchkeep` → **Deployments** (or **Builds**) shows the latest build as
  **Success**.
- Storage & Databases → **D1** lists a database named `searchkeep`. CLI:
  `npx wrangler@4 d1 list` shows `searchkeep`. Its tables exist at the latest after the Worker's
  first request (step 4).
- The trigger shows root directory `apps/cloudflare`, build command `pnpm run build`, deploy command
  `pnpm run deploy` and all three include paths.

## 4. Add a custom domain

**Who:** Agent or human.

A custom domain is required: `wrangler.jsonc` turns off `workers.dev` and preview URLs and declares
no routes, so the custom domain is the only way to reach the Worker, and the Access application in
step 7 protects this hostname. Because you add the domain in the dashboard rather than in the
repository, it survives upgrades.

**Dashboard:** Workers & Pages → `searchkeep` → **Settings** → **Domains & Routes** → **Add** →
**Custom domain** → `<your-domain>` → **Add custom domain**. (In newer dashboards: the Worker's
**Domains** tab → **Add Domain**.) Cloudflare creates the DNS record and certificate.

**API (agent):** permission Workers Scripts Write.

```sh
ZONE_ID=$(curl -s "https://api.cloudflare.com/client/v4/zones?name=<zone>" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq -r '.result[0].id')
curl -s -X PUT "https://api.cloudflare.com/client/v4/accounts/<account-id>/workers/domains" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" -H "Content-Type: application/json" \
  --data "{\"hostname\":\"<your-domain>\",\"service\":\"searchkeep\",\"zone_id\":\"$ZONE_ID\",\"environment\":\"production\"}"
```

`PUT` attaches or re-attaches the domain, so it is safe to repeat.

**Verify** (the certificate can take a few minutes):

```sh
curl -s https://<your-domain>/healthz
# before step 7: {"ok":true}
# after step 7: a redirect or 401 from Access, which is also fine
```

Before step 7 the deployment is locked (`no_access`), and these checks confirm it:

```sh
curl -s https://<your-domain>/ | grep -o '<title>[^<]*'
# <title>Searchkeep is locked          (the public setup page)

curl -s -w ' %{http_code}\n' https://<your-domain>/api/status
# {"error":"Searchkeep is locked: Cloudflare Access is not protecting this request.","code":"locked","state":"no_access","setup":"/setup"} 403

curl -s -w ' %{http_code}\n' -X POST https://<your-domain>/mcp
# {"jsonrpc":"2.0","error":{"code":-32001,"message":"Searchkeep is locked: https://<your-domain> is not protected by Cloudflare Access yet. See https://<your-domain>/setup."},"id":null} 403
```

## 5. Turn off workers.dev and preview URLs

**Who:** Agent or human.

Searchkeep must be reachable only through `<your-domain>`, where Access protects it. (Even if another
URL were reachable, without a valid Access JWT for your application the Worker serves only
`/healthz`, `/robots.txt` and the public setup guide; this step removes the extra surface.) The
repository's `wrangler.jsonc` keeps both turned off on every deploy; this step confirms it.

**Dashboard:** Workers & Pages → `searchkeep` → **Settings** → **Domains & Routes** (or the
**Domains** tab) → **workers.dev** → **Disable**, and **Preview URLs** → **Disable**.

**API (agent):**

```sh
curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/<account-id>/workers/scripts/searchkeep/subdomain" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" -H "Content-Type: application/json" \
  --data '{"enabled":false,"previews_enabled":false}'
```

**Verify:**

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/workers/scripts/searchkeep/subdomain" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq '.result'
# {"enabled": false, "previews_enabled": false}
```

The dashboard shows both as disabled, and `https://searchkeep.<your-workers-subdomain>.workers.dev/healthz`
no longer returns `{"ok":true}`.

## 6. Create a Zero Trust organization

**Who:** **[Human]**, once per Cloudflare account. Skip if you already use Cloudflare Zero Trust.

1. Cloudflare dashboard → **Zero Trust**.
2. Choose a **team name** (this becomes `<team>.cloudflareaccess.com`).
3. Choose the **Free** plan and complete checkout. Cloudflare may ask for a payment method even for
   the Free plan.
4. Login methods: **One-time PIN** (a code sent to your email) works out of the box. You can add
   GitHub or Google later under **Settings** → **Authentication**.

**Verify:** Zero Trust → **Settings** shows your team domain `<team>.cloudflareaccess.com`. API
(agent, permission Access: Organizations, Identity Providers, and Groups Read):

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/organizations" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq -r '.result.auth_domain'
# <team>.cloudflareaccess.com
```

## 7. Create the Access application and policy

**Who:** Agent or human.

The application must cover the **whole hostname**: no path, no bypass rules, no exceptions. The
policy must allow **only your email address** (or a short explicit list). Policies that include
Everyone, a public email domain such as `gmail.com`, any login method or identity provider, every
IP address (`/0`), a whole country or any service token, and policies with the **Bypass** or
**Service Auth** action, put Searchkeep into the `policy_too_broad` state and keep it locked.

**Dashboard:**

1. Zero Trust → **Access controls** → **Applications** (older dashboards: **Access** →
   **Applications**) → **Add an application** → **Self-hosted**.
2. **Application name:** `Searchkeep`.
3. **Add public hostname:** subdomain and domain so that the hostname equals `<your-domain>`; leave
   **Path** empty.
4. **Access policies** → **Create new policy**:
   - **Policy name:** `Searchkeep owner`
   - **Action:** **Allow**
   - **Include** → selector **Emails** → `<your-email>` (add more addresses only if they should see
     all of your data)
   - Save the policy and select it for the application.
5. Keep the default session duration (24 hours is fine) → **Save** / **Create**.

Leave the application's token signing algorithm (`assertion_alg` in the API) at its default, `RS256`.
Searchkeep cannot verify tokens signed with `ML-DSA-44`, the post-quantum option that Access offers
in beta.

**API (agent):** permission Access: Apps and Policies Write. First check whether it already exists:

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/apps" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" \
  | jq '.result[] | select(any(.destinations[]?; .uri=="<your-domain>")) | {id, aud, name}'
```

If nothing is returned, create a reusable policy and the application:

```sh
POLICY_ID=$(curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/policies" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" -H "Content-Type: application/json" \
  --data '{"name":"Searchkeep owner","decision":"allow","include":[{"email":{"email":"<your-email>"}}]}' \
  | jq -r '.result.id')

curl -s -X POST "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/apps" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" -H "Content-Type: application/json" \
  --data "{\"name\":\"Searchkeep\",\"type\":\"self_hosted\",\"destinations\":[{\"type\":\"public\",\"uri\":\"<your-domain>\"}],\"session_duration\":\"24h\",\"policies\":[{\"id\":\"$POLICY_ID\",\"precedence\":1}]}" \
  | jq '.result | {id, aud}'
```

If it exists, update it with `PUT .../access/apps/<app-id>` instead of creating a second one. Send
the full object returned by `GET .../access/apps/<app-id>` with your changes, so nothing is lost.

**Verify:**

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://<your-domain>/healthz
# 302 (redirect to <team>.cloudflareaccess.com) or 401 — never 200
```

Opening `https://<your-domain>/` in a private browser window shows the Cloudflare Access login page.
After signing in with `<your-email>` you see the Searchkeep setup guide.

## 8. Enable Managed OAuth

**Who:** Agent or human.

Managed OAuth makes Access act as the OAuth 2.1 authorization server for MCP clients, with PKCE and
dynamic client registration, so clients register themselves and you never paste a client ID.

**Dashboard:** Zero Trust → **Access controls** → **Applications** → `Searchkeep` → **⋯** → **Edit** →
**Advanced settings** → turn on **Managed OAuth**. In its settings:

- Keep **dynamic client registration** on.
- Turn on **Allow localhost clients** and **Allow loopback clients** (used by Claude Code, Cursor and
  other local clients).
- If **Allowed redirect URIs** is restricted, add the callback URLs of the web clients you use, for
  example `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`.
- Set **Access token lifetime** to `15m` and **Grant session duration** to `336h` (two weeks).

→ **Save**.

**API (agent):** `GET .../access/apps/<app-id>`, set `oauth_configuration` as below on the returned
object, and `PUT` the whole object back:

```json
"oauth_configuration": {
  "enabled": true,
  "dynamic_client_registration": {
    "enabled": true,
    "allow_any_on_localhost": true,
    "allow_any_on_loopback": true
  },
  "grant": {
    "access_token_lifetime": "15m",
    "session_duration": "336h"
  }
}
```

The grant is what Cloudflare recommends for CLI and agent clients: a short access token that the
client refreshes silently, and a two-week grant session. Access re-evaluates the policy on every
refresh, so removing your email from the policy still locks a client out within 15 minutes. Without
a `grant`, MCP clients ask you to sign in again about once a day.

**Global session duration:** **[Human]** or agent (permission Access: Organizations, Identity
Providers, and Groups Write). The Zero Trust global session decides how often Access sends you back
to the login method (with One-time PIN, a new email code). Its default is 24 hours, so set it at
least as long as the grant session: Zero Trust → **Access controls** → **Access settings** → **Set
your global session duration** → **Edit** → two weeks or longer → **Save**. By API, `GET
.../access/organizations`, set `session_duration` to `"336h"` on the returned object, and `PUT` the
whole object back to `.../access/organizations`. This setting applies to every Access application in
the Zero Trust organization, not only Searchkeep. Keep the application's own session at 24 hours
(step 7): Access re-issues it silently while the global session is valid.

**Verify:**

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/apps/<app-id>" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq '.result.oauth_configuration.enabled'
# true

curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/apps/<app-id>" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq '.result.oauth_configuration.grant'
# {"access_token_lifetime": "15m", "session_duration": "336h"}

curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/access/organizations" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq -r '.result.session_duration'
# 336h (or longer)

curl -s -o /dev/null -D - https://<your-domain>/mcp | grep -iE '^(HTTP|www-authenticate)'
# HTTP/2 401 and a www-authenticate header pointing to Access. A 302 means Managed OAuth is off.
```

The session lengths are not readiness checks: a deployment with the defaults is still `ready`, it
only asks you to sign in more often.

## 9. Store the Access team domain and AUD

**Who:** Agent or human.

- **Team domain:** Zero Trust → **Settings** → team domain, for example `myteam.cloudflareaccess.com`
  (API: `.result.auth_domain` from step 6). Use the hostname only, without `https://`.
- **AUD tag:** Zero Trust → **Access controls** → **Applications** → `Searchkeep` → **Edit** →
  **Additional settings** (or **Basic information** / **Overview** in older dashboards) →
  **Application Audience (AUD) Tag** → copy. (API: `.result.aud` from step 7.)

Set secret `ACCESS_TEAM_DOMAIN` to the team domain and secret `ACCESS_AUD` to the AUD tag
([how](#how-to-set-a-worker-secret)).

Never derive these values from a JWT the Worker receives; they must come from your Access
configuration.

**Verify:** `wrangler secret list` shows `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. Open
`https://<your-domain>/` and sign in: the dashboard no longer reports `no_access`. It may report
another state until the remaining steps are done.

## 10. Cloudflare account ID and API token

**Who:** **[Human]** creates the token (an agent can do it only with a token that is allowed to
create tokens; prefer the human path). Agent or human sets the secrets.

Both secrets are required even if you do not use Cloudflare as a data source: the Worker uses them to
read your Access application and policies. Without them it stays in `oauth_disabled`.

**Account ID:** Cloudflare dashboard → **Workers & Pages** → **Account details** in the side panel
(or the zone **Overview** page, **API** section) → **Account ID**. CLI: `npx wrangler@4 whoami`.

**Read-only API token:**

1. Cloudflare dashboard → **My Profile** → **API Tokens** → **Create Token** → **Create Custom Token**
   → **Get started** (or, in newer dashboards, **Settings** → **User settings** → **API credentials**
   → **API tokens** → **Create token** → **Start from scratch**, adding one **Account** policy and
   one **Zone** policy).
2. **Token name:** `Searchkeep (read-only)`.
3. **Permissions:**
   - **Account** → **Account Analytics** → **Read**
   - **Zone** → **Analytics** → **Read**
   - **Account** → **Access: Apps and Policies** → **Read**
4. **Account Resources:** Include → your account. **Zone Resources:** Include → **All zones from an
   account** (your account), or the specific zones of your sites.
5. **Continue to summary** → **Create Token** → copy the token (it is shown once).

Set secret `CLOUDFLARE_ACCOUNT_ID` to the account ID and secret `CLOUDFLARE_API_TOKEN` to the token.

**Sites in several Cloudflare accounts** (for example a company account and your own): one token
can read them all, because a token made under **My Profile** belongs to you and reaches every
account you are a member of (an Administrator or Super Administrator role in the other account is
enough).

1. Make the token as above, with one more permission: **Account** → **Account Settings** → **Read**
   (Searchkeep lists the accounts and their Web Analytics sites with it, so the dashboard can offer
   them).
2. **Account Resources:** Include → **All accounts**, or Include → each account, one row per account.
   **Zone Resources:** Include → **All zones from an account**, one row per account (or the
   specific zones).
3. Keep `CLOUDFLARE_ACCOUNT_ID` set to the account that runs the Worker: the Access check reads
   that account.
4. For a site whose Web Analytics lives in another account, set the site's `cloudflareAccountId`
   to that account's ID (step 11; the dashboard's site form fills it in when you pick the site tag
   or use **Auto-fill**). Zone data needs nothing extra: the zone ID alone finds the zone in any
   account the token reads.

An **account-owned** token (made under **Manage Account** → **Account API Tokens**) reads only its
own account, so it cannot cover sites in another account.

**Verify:**

```sh
curl -s https://api.cloudflare.com/client/v4/user/tokens/verify \
  -H "Authorization: Bearer <token>" | jq -r '.result.status'
# active
```

and `wrangler secret list` shows both names.

## 11. Add your sites

**Who:** Human in the dashboard (recommended), or an agent through the `SITES` secret.

There are two ways to tell Searchkeep which sites to analyse. You can use both: sites from the
secret show up in the dashboard as read-only.

**Option A, dashboard (easiest).** After step 15, open the dashboard → **Settings** → **Sites** →
**Add site**. Enter the domain and press **Auto-fill**: Searchkeep looks the domain up in Search
Console, Bing Webmaster Tools and Cloudflare with the credentials you configured and fills in what
it finds. Every field also accepts a value you type yourself. Sites are stored in your D1 database;
edit or remove them on the same page. To pick Cloudflare zones and Web Analytics sites from a list,
give the API token two more read permissions (optional): **Zone: Read** and **Account Settings:
Read**.

**Option B, `SITES` secret (for agents and scripted setups).** Skip it if you use the dashboard.

`SITES` is a JSON array with one object per site:

```json
[
  {
    "id": "acme",
    "domain": "acme.com",
    "gscProperty": "sc-domain:acme.com",
    "bingSiteUrl": "https://acme.com/",
    "cloudflareZoneId": "023e105f4ecef8ad9ca31a8372d0c353",
    "webAnalyticsSiteTag": "abc123",
    "brandRegex": "acme"
  }
]
```

| Field                 | What                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | Optional. Short, stable identifier (lowercase letters, digits, dashes). Derived from the domain when omitted (`www.acme.com` becomes `acme-com`). Do not change it later; stored data is keyed by it. |
| `domain`              | Required. The site's bare hostname, for example `acme.com` (no scheme, no path).                                                                                                                      |
| `gscProperty`         | The Search Console property: `sc-domain:acme.com` for a Domain property, or the exact URL such as `https://acme.com/` for a URL-prefix property.                                                      |
| `bingSiteUrl`         | The site URL exactly as registered in Bing Webmaster Tools, usually with a trailing slash.                                                                                                            |
| `cloudflareZoneId`    | The site's Cloudflare zone ID (for AI crawler data).                                                                                                                                                  |
| `webAnalyticsSiteTag` | The Cloudflare Web Analytics site tag (for site traffic, AI referral visits and Web Vitals; also needs `CLOUDFLARE_ACCOUNT_ID`).                                                                      |
| `cloudflareAccountId` | Optional. The Cloudflare account that owns the Web Analytics site, when it is not `CLOUDFLARE_ACCOUNT_ID` (see [sites in several accounts](#10-cloudflare-account-id-and-api-token)).                 |
| `brandRegex`          | Optional. Overrides `BRAND_REGEX` for this site.                                                                                                                                                      |

Leave out a source's field if you do not use that source for a site.

**Zone ID:** dashboard → select the domain → **Overview** → **API** section in the right column →
**Zone ID**. API: `curl -s "https://api.cloudflare.com/client/v4/zones?name=acme.com" -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq -r '.result[0].id'`.

**Web Analytics site tag:** dashboard → **Analytics & Logs** → **Web Analytics** → select the site;
the site tag appears in the address bar as `siteTag~in=<tag>`. It is **not** the `token` value in
the JavaScript snippet. API (permission Account Settings Read):

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/<account-id>/rum/site_info/list" \
  -H "Authorization: Bearer $CF_DEPLOY_TOKEN" | jq '.result[] | {host, site_tag}'
```

Save the JSON in a file **outside** your clone (for example `~/searchkeep-sites.json`), check it, and
set it as a secret:

```sh
jq -e 'type=="array" and length>0 and all(.[]; .domain)' ~/searchkeep-sites.json
pnpm exec wrangler secret put SITES < ~/searchkeep-sites.json
```

In the dashboard, paste the JSON as the value of secret `SITES`.

**Verify:** after step 15, **Settings** → **Sites** lists every site (option A or B), the
`list_sites` tool returns them, and `setup_status` shows "At least one site is configured" as OK
with no configuration errors.

## 12. Google Search Console service account

**Who:** **[Human]** in the Google Cloud console, or an agent with an authenticated `gcloud`. Adding
the service account to Search Console is always **[Human]** (the Search Console API cannot manage
users).

### 12a. Create the service account and key

**Google Cloud console:**

1. <https://console.cloud.google.com/> → project picker → **New project** → name `searchkeep` →
   **Create** (or reuse an existing project).
2. **APIs & Services** → **Library** → search **Google Search Console API** → **Enable**.
3. **IAM & Admin** → **Service Accounts** → **Create service account** → name `searchkeep` →
   **Create and continue** → skip roles (no project roles are needed) → **Done**.
4. Open the service account → **Keys** → **Add key** → **Create new key** → **JSON** → **Create**. A
   key file downloads. Keep it private.

**gcloud (agent):**

```sh
PROJECT_ID=searchkeep-<random-suffix>        # globally unique; or reuse an existing project
gcloud projects create "$PROJECT_ID"          # skip if reusing
gcloud services enable searchconsole.googleapis.com --project "$PROJECT_ID"
gcloud iam service-accounts create searchkeep --display-name "Searchkeep" --project "$PROJECT_ID"
gcloud iam service-accounts keys create ~/searchkeep-gsc-key.json \
  --iam-account "searchkeep@$PROJECT_ID.iam.gserviceaccount.com"
```

`create` commands fail with "already exists" on a second run; that is fine. Avoid creating extra
keys: list them with `gcloud iam service-accounts keys list --iam-account ...`.

### 12b. Add the service account to Search Console

**[Human]**, for each property in `SITES`:

1. <https://search.google.com/search-console> → select the property.
2. **Settings** → **Users and permissions** → **Add user**.
3. Email: the `client_email` from the key file (`searchkeep@<project>.iam.gserviceaccount.com`).
4. Permission: **Restricted**. Use **Full** only if you will enable `submit_sitemap` (step 14).
5. **Add**.

### 12c. Store the credentials

```sh
jq -r .client_email ~/searchkeep-gsc-key.json | pnpm exec wrangler secret put GSC_CLIENT_EMAIL
jq -r .private_key  ~/searchkeep-gsc-key.json | pnpm exec wrangler secret put GSC_PRIVATE_KEY
```

In the dashboard, paste the `client_email` value into `GSC_CLIENT_EMAIL`, and the `private_key`
value (from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----`) into `GSC_PRIVATE_KEY`.
Real line breaks and the literal `\n` sequences from the JSON file both work.

Then delete the local key file, or move it to a password manager: `rm ~/searchkeep-gsc-key.json`.

**Verify:** in Search Console, **Users and permissions** lists the service account email with
**Restricted** permission, and `wrangler secret list` shows both secret names. After step 15,
`setup_status` reports that the service account can read each GSC property.

## 13. Bing Webmaster Tools API key

**Who:** **[Human]** gets the key. Agent or human sets the secret.

1. <https://www.bing.com/webmasters> → sign in.
2. **Settings** (gear icon) → **API access** → **API Key** → **Generate API Key** (or copy the
   existing one). There is one key per user.
3. Set secret `BING_API_KEY` to the key.

The key can also submit URLs and remove sites, so treat it like a password. Searchkeep only reads.

**Verify:**

```sh
read -rs BING_KEY   # paste the key; it is not echoed and not saved in shell history
curl -s "https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=$BING_KEY" | jq '.d[].Url'
unset BING_KEY
```

The output lists your sites, including each `bingSiteUrl` from `SITES`.

## 14. Optional settings

**Who:** Agent or human.

- **`BRAND_REGEX`**: a JavaScript regular expression source, matched case-insensitively, that
  identifies brand queries, for example `acme|acme\s?corp`. A site's `brandRegex` in `SITES`
  overrides it. Without it, the `brand` filter treats all queries as non-brand.
- **`ENABLE_WRITES`**: set to `true` to enable the `submit_sitemap` and `reply_review` tools. For
  sitemaps, change the service account's permission in Search Console to **Full** for the
  properties where you want to submit them. For App Store review replies, **[Human]** generate a
  second App Store Connect API key with the **Customer Support** role and set `ASC_REPLY_KEY_ID`
  and `ASC_REPLY_PRIVATE_KEY` (the Sales and Reports key never writes); for Google Play replies,
  set `PLAY_REVIEWS_API=true` and grant the service account **Reply to reviews**. `reply_review`
  always shows a preview first and posts only when called again with its confirmation token.
  Leave `ENABLE_WRITES` unset to stay read-only. **Verify:** `setup_status` → `config.review_replies`.
- **Sync budgets**: `GSC_ROWS_PER_DAY` (default `2500`), `GSC_BACKFILL_MONTHS` (default `16`),
  `SYNC_DAILY_WRITE_BUDGET` (default `80000`) and `SYNC_MAX_CALLS_PER_RUN` (default `35`). The
  defaults fit the free plans: D1 Free allows 100,000 rows written per day, Workers Free allows 50
  outbound requests and 10 ms of CPU per invocation. On Workers Paid, `SYNC_MAX_CALLS_PER_RUN=100`
  and `SYNC_DAILY_WRITE_BUDGET=1000000` make the first sync of many sites much faster (D1 on Workers
  Paid includes 50 million rows written a month). Change them only if you have a reason, for example a lower
  `GSC_ROWS_PER_DAY` when sync units keep being skipped (see
  [Troubleshooting](#sync-is-slow-or-units-are-skipped)).
- **More Search Console data**: `GSC_SEARCH_TYPES` (default all five: `image`, `video`, `news` for
  the News tab, `discover`, `googleNews`; `webMultimodal` for Google Lens, Circle to Search and image
  uploads is opt-in), `GSC_SEARCH_APPEARANCE` and `GSC_BRANDED` (Google's branded / non-branded
  split, from February 21, 2026; both default `true`) need nothing else, and so does
  `GSC_GENERATIVE_AI` (default `true`: clicks and impressions from Google's AI Overviews, AI Mode and
  Discover AI features per day and page, from May 18, 2026, for web search and the synced
  `discover` and `webMultimodal` types; `query_performance` reads them with `scope: "generativeAi"`); a search type without traffic costs one call per 30 days. `GSC_SEGMENT_SITES` (default off)
  also syncs each site's top 1,000 queries and pages per day by country and device, for the last 3
  months, so `query_performance` can answer "top queries in the US" or "top pages on mobile". It
  writes the most rows of these options: set it only for the sites you need it for.
- **Index coverage**: `GSC_INSPECTIONS_PER_DAY` (default `200`) is how many sitemap URLs per site
  and day are inspected with the URL Inspection API (2,000 per property and day; `inspect_url`
  uses the same quota). It needs no new permission: the service account's Restricted access is
  enough. Set `0` to turn it off.
- **Alerts** (off by default): in the dashboard, **Settings** → **Alerts** → **Add channel**, and enter
  an `https` webhook. For notifications and calls on a phone, choose **Echobell** and paste the
  webhook URL of a channel in [Echobell](https://echobell.one). For scripted setups, set
  `ALERT_WEBHOOK_URL` instead. Alerts are JSON `POST`s with `title`, `body` and `type` (`locked`,
  `sync_failing`, `clicks_drop`, `low_reviews` or `test`). They name sites, apps, weekly clicks and
  review titles, never queries, pages or credentials. **Verify:** **Test** next to the channel
  arrives.

**Verify:** `wrangler secret list` shows the names you set. `setup_status` reports whether writes are
enabled.

## 14a. Apps: App Store and Google Play (optional)

**Who:** **[Human]** creates the keys and permissions in App Store Connect and the Play Console, and
starts App Store reports. Agent or human sets the secrets. Skip this step if you have no apps.

Apps are kept apart from your sites ([ADR 0009](adr/0009-apps-as-a-second-kind-of-property.md)).
Each app has a name, its App Store Apple ID, its Google Play package name, or both, and optionally
one of your sites (referrals from it are marked as your own).

1. **Add the app.** Dashboard → **Settings** → **Apps** → **Add app**. Or set the `APPS` secret, for
   example `[{"id":"acme","name":"Acme","appleId":"1476097583","playPackage":"com.acme.app","siteId":"acme"}]`
   (`appleId`: App Store Connect → your app → **App Information** → **Apple ID**).
2. **App Store Connect key (read-only).** **[Human]** App Store Connect → **Users and Access** →
   **Integrations** → **App Store Connect API** → **Team Keys** → **Generate API Key**. Name it
   `Searchkeep`, choose the **Sales and Reports** role, and download the `.p8` file (Apple offers it
   only once). Set `ASC_KEY_ID` to the key ID, `ASC_ISSUER_ID` to the Issuer ID above the table, and
   `ASC_PRIVATE_KEY` to the file's contents:

   ```sh
   npx wrangler secret put ASC_PRIVATE_KEY < AuthKey_ABC123DEF4.p8
   ```

   Optional, for exact revenue per product: **[Human]** App Store Connect → **Payments and Financial
   Reports**; the vendor number is shown next to your legal entity name (top left). Set it as
   `ASC_VENDOR_NUMBER` (`npx wrangler secret put ASC_VENDOR_NUMBER`). The same Sales and Reports key
   reads the daily Summary Sales report of the whole account (one call a day, history back a year,
   which is how long Apple keeps daily reports); each app keeps only its own rows, aggregated per
   product, country, currency and price. Without it, revenue per product is Apple's USD estimate
   from the App Store Purchases report. **Verify:** `setup_status` shows `config.asc_vendor` and
   `probe.asc_sales` as `ok`.

   Store changes (`app_changes`): once a day the sync reads the App Store version on sale and the one
   in the works, the on-sale version's texts and the app's names and subtitles per locale with the
   same key (read only), and records the fields that changed. Apple has no read-only role for app
   metadata; if the key's role may not read it, `probe.asc_metadata` warns and only this feature is
   off. Google Play listings and tracks are opt-in: set `PLAY_METADATA` to `true`, enable the
   **Google Play Android Developer API** in the service account's Google Cloud project, and in the
   Play Console grant the service account **View app information (read-only)** for the app. The
   sync opens an edit, reads it and deletes it without committing; opening an edit closes any other
   edit the same service account has open, so do not share this service account with release
   tooling (use `PLAY_CLIENT_EMAIL` and `PLAY_PRIVATE_KEY` for a separate one). **Verify:**
   `probe.asc_metadata` and (when on) `probe.play_metadata` are `ok`.

   Reviews: App Store reviews are read every 4 hours. Google Play reviews come from the monthly
   files (3-7 days late); for the last week every 4 hours, set `PLAY_REVIEWS_API` to `true` and in
   the Play Console grant the service account **Reply to reviews** for the app (Google offers no
   read-only permission for the reviews API; Searchkeep replies only through `reply_review`, which
   needs `ENABLE_WRITES`). **Verify:** `probe.play_reviews` is `ok`.

   Framework Usage reports (optional, per app): in **Settings** → **Apps** → the app → **App Store
   framework reports**, list report names from Apple's Analytics Reports catalog (for example
   `Notification Summary Engagement, App Added to Focus`), or set `frameworkReports` in `APPS`.
   They come with the report requests already started; read them with `app_framework_report`.

   Apple Ads (optional, `app_ads`): **[Human]** in ads.apple.com → **Account Settings** → **User
   Management**, invite an API user with the **API Account Read Only** role. Signed in as that user,
   create a key pair (`openssl ecparam -genkey -name prime256v1 -noout -out private-key.pem`, then
   `openssl ec -in private-key.pem -pubout -out public-key.pem`), paste the public key under
   **Account Settings** → **API** and save. Set `APPLE_ADS_CLIENT_ID`, `APPLE_ADS_TEAM_ID` and
   `APPLE_ADS_KEY_ID` from the credentials shown there, and `APPLE_ADS_PRIVATE_KEY` to the contents of
   `private-key.pem`. Once a day the sync reads the search terms of the campaigns that promote each
   app (90 days the first time) and the app's impression share and search popularity per term and
   storefront (30 days the first time), through the Apple Ads Platform API. Days of search terms are in
   the ad account's reporting time zone, days of impression share in UTC. **Verify:**
   `setup_status` → `config.apple_ads` and `probe.apple_ads` are `ok` (a warning if the role could
   change campaigns).

3. **Start App Store reports, once per app.** **[Human]** Apple generates analytics reports only
   after a request made with an **Admin** key, and Searchkeep never stores one. Generate a second,
   temporary Team Key with the **Admin** role. In the dashboard: **Settings** → **Apps** → **Start
   App Store reports** → choose its `.p8` file, enter its key ID and the Issuer ID → **Start
   reports**. Keep **Also request history** checked to get data back to January 2024. Then revoke the
   Admin key right away (**Team Keys** → the key → **Revoke**). The key is sent only to Apple, for
   that one request; only the request ids are saved. Apple delivers the first reports within 24-48
   hours, and the sync picks them up on its own. If Apple ever stops the reports (when nothing
   downloaded them for a long time), the dashboard and `setup_status` say so: do this step again.
4. **Google Play reports.** **[Human]** Play Console → **Users and permissions** → **Invite new
   users** → the service account email (`GSC_CLIENT_EMAIL`, or another one set as
   `PLAY_CLIENT_EMAIL` and `PLAY_PRIVATE_KEY`) → **Account permissions** → **View app information
   and download bulk reports (read-only)** → **Invite user**. Google can take up to 24 hours to
   grant the access. Then: Play Console → **Download reports** → **Statistics** → **Copy Cloud
   Storage URI**, and set `PLAY_REPORTS_BUCKET` to it (for example
   `gs://pubsite_prod_rev_01234567890123456789/stats/installs/`; only the bucket name is used).
   For Google Play revenue and subscriptions (ADR 0010), also turn on **View financial data,
   orders and cancellation survey responses** under the same user's **Account permissions**. It is
   optional: without it everything else syncs, and `setup_status` reports `probe.play_finance` as
   `warn`. Searchkeep reads the earnings files only to sum them per day and buyer country; order
   numbers and buyer postcodes are never stored.
5. **Google Play crash and ANR rates.** **[Human]** In the Google Cloud project of the service
   account: **APIs & Services** → **Library** → **Google Play Developer Reporting API** → **Enable**.
6. **Optional plugin, off by default.** `APP_STORE_PUBLIC_DATA=true` reads Apple's official public
   App Store feeds once a day (the iTunes lookup and the top charts) and keeps only your own app's
   average rating, rating count and chart position. It checks up to 5 storefronts per app: the ones
   set on the app, or else the app's own biggest App Store storefronts by downloads, filled up with
   the largest storefronts (US, China, Japan, UK, Germany). A free app is checked in the free
   charts and a paid app in the paid ones, for all apps and for the app's category; storefronts
   where the app is not sold are skipped. Google Play has no such feed. Apple refuses the egress IP addresses of Workers
   (HTTP 403), so when a direct call is refused, the calls of that run go through Cloudflare Browser
   Run (the `BROWSER` binding, as for Bing). Nothing to set up: it is one short page load per
   storefront and chart a day.

What arrives: App Store impressions, product page views, first-time downloads, redownloads,
installs and deletions by territory and source (search, browse, websites, other apps;
institutional purchases, licenses bought in bulk through Apple Business Manager or Apple School
Manager, are kept out of the totals and shown only by source), referring
websites and apps, crash counts, customer reviews, and revenue (purchases, proceeds and sales in
USD, paying users) and sessions attributed to the same sources and storefronts (App Store
Purchases and App Sessions reports, from the same report requests; sessions count only people who
share analytics, and only where at least five people had sessions), and subscriptions (active
subscriptions, free trials, paid offers, billing retry and grace period, and trial starts, trial
conversions, paid starts, renewals, voluntary and involuntary churn and refunds, per subscription,
offer type, storefront and download source, from the App Store Subscription State and Event
reports; history from January 1, 2025), and the share of first-time downloaders who share analytics
(App Store Opt-in); Google Play store listing
visitors and
acquisitions by country and by traffic source with **search terms**, installs, uninstalls and
active devices, ratings, reviews, crash and ANR rates; installs, ratings, crashes and ANRs per app
version, device and OS version (and App Store sessions per app version and device; the 50 biggest
values a day, the rest as "Other"); and with View financial data: revenue
(proceeds net of Google's fees, taxes and refunds, sales and purchases, per day and buyer country in
your payout currency, from the monthly earnings files, so a month arrives early in the next one) and
subscriptions (new, canceled and active per product and country). Google groups the store listing visitors
and acquisitions of countries and traffic sources with few users into "Other" before it writes the
files, so a small app may see only "Other" there and no search terms; its installs by country are
not grouped, and Crash and ANR rates need a minimum number of users. App Store data is complete 2-5
days after a day ends, Google Play's 3-7 days. Numbers are not guaranteed to match the App Store Connect
website exactly, and Apple does not promise that either.

**Verify:** `setup_status` reports `config.asc` and `config.play` as `ok`, `probe.asc` ("App Store
Connect key can see each app") as `ok`, and `probe.play` as `ok` (or `warn` while the Play Console
has not written the first files yet). `list_apps` shows `appStoreReports.started: true`. Within 2 days,
the **Apps** area shows data and the sync progress lists the app.

## 15. Connect an MCP client

**Who:** **[Human]** completes the Access sign-in in a browser; the rest can be done by an agent.

The MCP endpoint is `https://<your-domain>/mcp`. Direct connections require a client that supports
Streamable HTTP and OAuth with RFC 8707 resource indicators (current versions of Claude, Claude Code
and Cursor do); stdio-only clients can connect through `mcp-remote` below.

**Claude (claude.ai, desktop and mobile):** **Settings** → **Connectors** → **Add custom connector** →
name `Searchkeep`, URL `https://<your-domain>/mcp` → **Add** → **Connect**. A browser window shows the
Cloudflare Access login; sign in with `<your-email>`. (On Team and Enterprise plans an owner may need
to add the connector in organization settings first.)

**Claude Code:**

```sh
claude mcp add --transport http searchkeep https://<your-domain>/mcp
```

Then, inside Claude Code, run `/mcp`, select `searchkeep` and choose **Authenticate**. Your browser
opens the Access login.

**Cursor:** **Settings** → **MCP** → **Add new MCP server**, or add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "searchkeep": { "url": "https://<your-domain>/mcp" }
  }
}
```

Cursor opens the Access login when it first connects.

**Stdio-only or CLI clients without built-in OAuth (`mcp-remote`, requires Node.js / `npx`):**
bridge the endpoint with `mcp-remote`, which handles the Streamable HTTP transport and Cloudflare
Access OAuth browser login and caches the grant locally:

```json
{
  "mcpServers": {
    "searchkeep": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-domain>/mcp"]
    }
  }
}
```

**Verify:** the client lists the Searchkeep tools: 27, including `setup_status`, or 29 with
`ENABLE_WRITES=true` (which adds `submit_sitemap` and `reply_review`). If the client reports an OAuth or redirect
error, see [Troubleshooting](#mcp-client-cannot-connect). While the deployment is not `ready`, the
endpoint answers every request, including the tool list, with a JSON-RPC error that explains the
lock; fix it with step 16 and reconnect.

## 16. Verify readiness

**Who:** Agent or human.

Open `https://<your-domain>/` and look at the dashboard's **Settings** (status) page, which reads
`GET /api/status` and works in every state once you are signed in through Access. It shows the
readiness state, one line per readiness check, and any configuration errors. Once the deployment is
`ready`, ask your MCP client to call **`setup_status`** (or open **Settings** → **Setup checks**) for the full report:
each credential, live probes of the Cloudflare token, Search Console and Bing, the last sync, and
each site's sources and data coverage. Before `ready`, `/mcp` and every other `/api/*` route refuse
requests with an error that names the state.

| State              | Meaning                                         | Action                                      |
| ------------------ | ----------------------------------------------- | ------------------------------------------- |
| `ready`            | Everything required is configured               | Continue to step 17                         |
| `no_access`        | Access is not protecting this request correctly | [Fix `no_access`](#no_access)               |
| `oauth_disabled`   | Managed OAuth is off                            | [Fix `oauth_disabled`](#oauth_disabled)     |
| `policy_too_broad` | The Access policy lets too many people in       | [Fix `policy_too_broad`](#policy_too_broad) |

The Access configuration check is cached for up to five minutes; `GET /api/status?refresh=1` (from
an authenticated session) re-checks immediately.

The first authenticated request that sees `ready` (this `setup_status` call, or opening the
dashboard) records a ready flag in D1. The cron syncs only while that flag is set. When
Cloudflare's API does not answer the check, requests are refused with a message to try again, but the
flag stays: only an answer that shows a problem, or a check that fails for a whole day, clears it.

**Verify:** `setup_status` reports `ready`, and each configured source (GSC, Bing, Cloudflare) shows
no credential errors.

## 17. Run the first sync

**Who:** automatic. To start right away: **[Human]** in the dashboard, or an agent that has an
authenticated browser session.

The cron runs **every 15 minutes**. Once the ready flag is set (step 16), each pass first re-reads
the Access application through the API (and locks again if Access was turned off or loosened), then
does whatever sync work is due. To start right away instead of waiting for the next pass:

- **Dashboard:** open `https://<your-domain>/` → **Settings** → **Sync** → **Sync now**.
- **API:** `POST https://<your-domain>/api/sync` from an authenticated session (it is behind Access
  like every other route). For example, with `cloudflared` installed:
  `cloudflared access curl https://<your-domain>/api/sync -X POST` (it opens a browser to sign in).

How the sync works:

- Each pass does only what fits its budgets (`SYNC_MAX_CALLS_PER_RUN` API calls, a time budget, and
  `SYNC_DAILY_WRITE_BUDGET` rows written per UTC day before history waits, counted as D1 bills them:
  every index entry is a row, so one new Search Console row costs about 4), keeps its progress in D1
  and resumes on the next pass. A run with status `partial` and "continues next run" is normal.
- **Many days per request:** Search Console and Cloudflare answer for a date range with one row per
  day, so one request covers up to 30 days of Search Console, 30 days of AI crawler requests or 90
  days of Web Analytics. A day without Search Console data costs nothing extra; a range with more
  rows than one request returns (or than a tenth of `SYNC_DAILY_WRITE_BUDGET`), or one the API
  refuses, is split into shorter ranges for the next pass, down to single days. A network error,
  time-out or server error (HTTP 5xx) is retried later with the same range, and splits it only if it
  happens on three attempts in a row. The per-day limit `GSC_ROWS_PER_DAY` applies as before.
- **One pass at a time:** a pass holds a lease in D1 while it runs. "Sync now" while the cron's pass
  runs (or the other way round) does nothing and says "Another sync pass is running"; the running pass
  continues. A pass the runtime stopped keeps the lease for at most 14 minutes, so the next cron pass
  runs as usual. Every call to an API has a time limit (60 seconds, 2 minutes for report downloads), so
  a stalled upstream cannot hold a pass.
- **The latest days first, for every site:** GSC re-pulls the last 4 days (its data lags 2–3 days)
  and fills gaps of up to 30 days, then asks again every 2 hours for a newer day (Google publishes a
  day at no fixed hour; one call per site when nothing is new, and **Sync now** asks right away); the GSC sitemap snapshot and Bing (traffic, queries, pages, crawl
  issues) are refreshed in full once a day; Cloudflare adds each missing day of AI crawler requests
  and Web Analytics with Web Vitals (a new site starts with yesterday). This work goes round-robin
  over the sites, so with many sites each one gets its latest days early instead of waiting for all
  the sites before it.
- **Then the other datasets' latest days:** Search Console's other search types
  (`GSC_SEARCH_TYPES`), search appearance, Google's branded split and, for `GSC_SEGMENT_SITES`, the country × device
  segments, plus search engine crawler requests from Cloudflare. Each dataset keeps its own cursors,
  so one added by an upgrade backfills on its own without re-pulling the others.
- **Then history, for all sites at once, newest day first:** GSC history back 16 months
  (`GSC_BACKFILL_MONTHS`; 3 months for the segments), Cloudflare AI and search engine crawler
  requests back 30 days and Web Analytics back 90 days. Every site moves back in time together.
- **Index coverage last, with the calls left over:** once a day the URLs of the sitemaps Search
  Console knows are read from your site (at most 25 sitemap files and 5,000 URLs per site; URLs
  outside the property are skipped), then up to `GSC_INSPECTIONS_PER_DAY` URLs are inspected, the
  ones never inspected first and then those inspected longest ago (each again after about 7 days).
  Reading the sitemaps may take several passes; it continues where it stopped. URLs that no sitemap
  lists for over a week are dropped, unless a sitemap could not be read that day.
  This work never makes a pass `partial`, and reaching the URL Inspection quota stops it for the
  day without pausing the rest of Search Console. A small site's full history takes a few dozen
  requests; on the free D1 write quota, sites with a lot of data take days.
- **Rate limits pause a source, not the sync:** when an API rate-limits Searchkeep (Bing answers
  `ThrottleUser`), that source is paused for every site for 30 minutes, doubling on each repeat up
  to 8 hours, and the other sources keep syncing. Bing calls are also spaced out and capped at 8 per
  pass.
- **Failed tasks back off:** a task that fails (for example a missing permission) is retried after
  10 minutes, doubling up to 6 hours, so it does not use up every pass's budget. **Sync now** retries
  failed tasks right away.
- A unit interrupted 3 times in a row (for example by the Workers Free CPU limit) is split into
  shorter ranges, and a single day is skipped, so the sync never gets stuck; a skipped day is
  reported as an error.
- **D1 is not overloaded:** D1 limits the work one database does per 10 seconds, so a pass pauses
  briefly after large writes, stops history once it wrote 20,000 rows, and classifies at most 4,000
  queries as brand or non-brand. If D1 still answers "D1 DB is overloaded", the pass stops and the
  next one continues; nothing fails. A run left as `running` (interrupted) is marked as such by the
  next pass.

**Verify:** the dashboard shows the sync progress (a banner on every page while a site's latest days
are still coming in, and **Settings** → **Sync** with each site and dataset). From an MCP
client, `setup_status` reports the same under `syncProgress` and in the `sync.progress` check, and
`list_sites` shows a date range for each connected dataset. Within hours for small sites (days for
sites with a lot of data on the free D1 write quota), history reaches back 16 months.

You are done. Keep your fork in sync to get updates ([Upgrading](#upgrading)).

## Troubleshooting

Start with the dashboard's status page (`GET /api/status`, available in every state once you are
signed in), or `setup_status` once the deployment is `ready`: it names the failing check.

### `no_access`

The request did not carry a valid Access JWT for your application, or the Access secrets are
missing.

1. `wrangler secret list` shows `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`. If not, do step 9.
2. `ACCESS_TEAM_DOMAIN` is just the hostname (`<team>.cloudflareaccess.com`), with no `https://`
   and no trailing slash.
3. `ACCESS_AUD` is the AUD tag of **this** application (the one whose hostname is `<your-domain>`),
   not of another Access application.
4. The Access application covers the whole hostname: the public hostname equals `<your-domain>` and
   the path is empty. There are no **Bypass** policies or path exceptions.
5. You are using `https://<your-domain>`, not a `workers.dev` or preview URL (step 5).
6. If the reason is `unsupported alg "ML-DSA-44"`, the application signs its tokens with the
   post-quantum option of Access, which Searchkeep does not support. Read the application with
   `GET .../access/apps/<app-id>`, set `assertion_alg` to `RS256` on the returned object, and `PUT`
   the whole object back.
7. After fixing, reload the page. A secret change redeploys the Worker within seconds.

### `oauth_disabled`

The JWT is valid, but the Access application does not have Managed OAuth turned on, so MCP clients
cannot sign in.

1. Do step 8 and check `oauth_configuration.enabled` is `true`.
2. Check that `CLOUDFLARE_ACCOUNT_ID` is set and that `CLOUDFLARE_API_TOKEN` has **Access: Apps and
   Policies Read** and covers your account. Without them the Worker cannot read the Access
   configuration and stays locked; the check's detail says so.
3. Re-check with `GET /api/status?refresh=1`, or wait up to five minutes for the cached check to
   expire.

### `policy_too_broad`

A policy on the application lets in more than specific people. The check's detail names the policy
and the reason.

1. Zero Trust → **Access controls** → **Applications** → `Searchkeep` → **Policies**.
2. Remove any policy, rule or include that uses **Everyone**, the **Bypass** or **Service Auth**
   action, any login method, an IP range that matches every address (`0.0.0.0/0`, `::/0`), a whole
   country, any valid service token, or **Emails ending in** a public domain (gmail.com,
   outlook.com, hotmail.com, yahoo.com, icloud.com, proton.me, qq.com and similar). A policy with no
   include rules, or no Allow policy at all, also counts as too broad.
3. Keep one **Allow** policy that includes **Emails** with your address (or an explicit list).
4. Re-check with `GET /api/status?refresh=1`, or reload the dashboard after five minutes.

### Build fails in Workers Builds

- **Cannot find `wrangler.jsonc` or `package.json`:** the root directory must be `apps/cloudflare`.
- **Wrong pnpm version or lockfile errors:** do not change the lockfile in your fork; sync the fork so
  `pnpm-lock.yaml` matches upstream.
- **Worker name mismatch:** the Workers project name must be `searchkeep`.
- **The log says "Remote migration skipped" or the D1 migration step reports an authentication or
  permission error:** expected with the default build token. The deploy continues and the Worker
  applies pending migrations on its first request (see step 3). If the deploy itself failed, open an
  issue with the build log, with any secrets removed.
- **A sync of your fork did not trigger a build:** the change did not touch the watch paths
  (`apps/cloudflare/*`, `packages/*`, `pnpm-lock.yaml`), so there was nothing to deploy. Check the
  include paths if a code change did not build.

### Custom domain cannot be added

The hostname already has a DNS record (for example a CNAME). Delete that record or choose another
hostname. The zone must be active in the same Cloudflare account as the Worker.

### MCP client cannot connect

- **Redirect URI not allowed / invalid client:** in Managed OAuth settings, allow localhost and
  loopback clients, and add the client's callback URL to **Allowed redirect URIs** (step 8).
- **The client opens a login page it cannot complete, or reports a 302:** Managed OAuth is off
  (step 8).
- **`Unauthorized` without an OAuth prompt:** the client may not support OAuth discovery or
  authentication. If it supports stdio servers, try bridging through `mcp-remote` as shown in step 15.
- **Signed in but every tool fails:** the deployment is not `ready`; check the dashboard status.
- **Signed in with the wrong account:** the email you used is not in the policy. Sign out at
  `https://<team>.cloudflareaccess.com/cdn-cgi/access/logout` and try again.
- Direct connections require Streamable HTTP and RFC 8707 resource indicators (otherwise bridge
  through `mcp-remote`, step 15).

### Asked to sign in again every day

The dashboard or an MCP client asks you to sign in about once a day (with One-time PIN, a new email
code each time). The Managed OAuth grant or the Zero Trust global session is still at its 24-hour
default.

1. Check the grant: `jq '.result.oauth_configuration.grant'` on the Access application should show
   `access_token_lifetime` `15m` and `session_duration` `336h`. If it is `null`, repeat step 8 with the
   `grant` block.
2. Check the global session: Zero Trust → **Access controls** → **Access settings** → global session
   duration is at least two weeks (step 8, **Global session duration**).
3. Sign in once more in each client. The new lengths apply to sessions started after the change.

### Google Search Console errors

- **"User does not have sufficient permission for site":** the service account is not added to this
  property (step 12b), or `gscProperty` does not match the property exactly (`sc-domain:acme.com`
  for a Domain property, `https://acme.com/` with the trailing slash for a URL-prefix property).
- **"Email address not found" when adding the service account in Search Console:** check that you
  copied `client_email` verbatim without leading or trailing spaces and that the Search Console API
  is enabled (step 12a). A newly created `@*.iam.gserviceaccount.com` address may take some time to
  appear in Search Console's user lookup; wait and retry step 12b, keeping the permission set to
  **Restricted** unless you plan to enable sitemap submission.
- **Private key cannot be parsed:** set `GSC_PRIVATE_KEY` again using the `jq -r .private_key`
  command from step 12c so the line breaks are exact.
- **"Search Console API has not been used in project ... or it is disabled":** enable it (step 12a).
- **Key creation is blocked** with `iam.disableServiceAccountKeyCreation`: your Google Cloud
  organization forbids service account keys. Ask the organization admin for an exception for this
  project, or create the project outside the organization.
- **Recent days are missing:** GSC data is delayed by a few days; Searchkeep re-pulls the last 4 days
  once a day and asks for a newer day every 2 hours (**Sync now** asks right away). Searchkeep keeps
  only Google's final data, so the Search Console web UI, which also shows the last day or two of
  fresh, not yet final data, can look a day or two ahead. Query-level totals are lower than site totals because Google hides anonymized
  queries.

### Bing errors

- **`InvalidApiKey` or 401:** generate a new key (step 13) and set `BING_API_KEY` again.
- **Site not found:** `bingSiteUrl` must match the site URL in Bing Webmaster Tools exactly.
- Bing data is weekly, and every call returns all of it. Queries against Bing data are aligned to
  whole Monday–Sunday weeks.

### Cloudflare data is empty

- **AI and search engine crawler data:** the site must be proxied through Cloudflare (orange
  cloud), and the API token's zone resources must include its zone. On Free plans, crawlers are
  identified by user agent only, so requests that fake Googlebot's user agent count as Googlebot.
  Cloudflare's GraphQL API keeps at least 31 days of HTTP request data, so the first sync goes back
  30 days; older crawler traffic cannot be recovered.
- **Web Analytics:** `webAnalyticsSiteTag` must be the site tag, not the snippet token, and
  `CLOUDFLARE_ACCOUNT_ID` must be set. When the Web Analytics site is in another Cloudflare
  account, the site also needs that account's ID in `cloudflareAccountId` (see
  [sites in several accounts](#10-cloudflare-account-id-and-api-token)). A wrong tag or account
  may show no error, only no data. After you correct it, the next sync goes back 90 days again if
  the site has no Web Analytics data yet. Web Analytics keeps about six months; the first sync
  goes back 90 days. Accounts with the EU data boundary enabled cannot query Web Analytics (RUM)
  data through the API.

### The GEO funnel has no "Cited" step

The step is hidden until citations are imported. Bing AI Performance has no API, so export its CSV
in Bing Webmaster Tools and upload it in **Settings** → **Import AI citations** (or `POST` it to
`/api/import/ai-citations?site=<id>`).

### Index coverage stays empty

**Who:** Agent or human.

- `index_coverage` lists URLs only from sitemaps Search Console knows: `list_sitemaps` must show at
  least one. Submit one in Search Console (**Sitemaps**) if it shows none.
- The Worker reads the sitemaps from your site once a day, as `Searchkeep sitemap reader`. If a bot
  protection (Bot Fight Mode, a WAF rule, a challenge) blocks it, the URLs are not found: allow that
  user agent for the sitemap paths, or exempt them. Only sitemaps on the site's own domain and its
  subdomains are read.
- Inspections use the calls each pass has left over, so on Workers Free they start once the first
  sync is mostly done. `index_coverage` reports how many URLs are still waiting.
- `GSC_INSPECTIONS_PER_DAY=0` turns it off.

**Verify:** `index_coverage` reports `totals.urls` greater than 0 the day after a sitemap is listed,
and `totals.inspected` grows each day.

### A site shows a letter instead of its icon

**Who:** Agent or human.

- The site switcher shows each site's own icon, which the Worker reads from the site itself as
  `Searchkeep icon reader`: the `apple-touch-icon` links on the home page, then
  `/apple-touch-icon.png`, then the `icon` links, then `/favicon.ico`. Only URLs on the site's own
  domain and its subdomains are read (redirects to other domains are not followed), and no
  third-party icon service is used.
- The first letter of the domain is shown when none of these loads as an image: the site has no
  icon, the icon is on another domain, or a bot protection (Bot Fight Mode, a WAF rule, a challenge)
  blocks the reader. Allow that user agent for the home page and the icon paths, or exempt them.
- Browsers keep the icon for a day, and the "no icon" answer for an hour.

**Verify:** `cloudflared access curl "https://<your-domain>/api/site-icon?site=<id>" -o icon` saves
an image (HTTP 200); a 404 means no icon was found.

### An app shows a letter instead of its icon

**Who:** Agent or human.

- The app switcher shows the app's icon from, in order:
  1. **App Store Connect:** the icon of the app's newest uploaded build, read with the stored
     `ASC_KEY_ID` key and downloaded from Apple's image CDN (`*.mzstatic.com`), where App Store
     Connect serves it. Needs an App Store Apple ID on the app and a key that can read its builds.
  2. **The linked site** (the app's **Your site** field): that site's own icon, read as described
     above.
- Google Play has no API that returns the icon with the read-only access Searchkeep uses, and store
  pages are never read, so a Google Play app without a linked site shows its first letter. Link the
  app to your site to show the site's icon instead.
- Browsers keep the icon for a day, and the "no icon" answer for an hour.

**Verify:** `cloudflared access curl "https://<your-domain>/api/app-icon?app=<id>" -o icon` saves
an image (HTTP 200); a 404 means neither source had an icon.

### App Store data stays empty

- `list_apps` shows `appStoreReports.started: false`: do step 14a.3 (start App Store reports).
- `probe.asc` fails with `NOT_AUTHORIZED` or a key import error: check the three `ASC_*` secrets;
  `ASC_PRIVATE_KEY` must be the whole `.p8` file, including its `BEGIN` and `END` lines.
- Right after starting reports: Apple needs 24-48 hours for the first ones. The sync checks once a
  day and needs no action.
- `asc.*` units are skipped after interruptions on large apps: reading a report file can exceed the
  10 ms CPU limit of Workers Free. Move to Workers Paid.

### Google Play data stays empty

- `probe.play` says there are no report files yet: the Play Console writes its monthly files a day or
  two after an app gets its first installs, and a newly invited service account can take up to 24
  hours to get access.
- `probe.play` fails with HTTP 403: the service account is not invited in the Play Console, or lacks
  **View app information and download bulk reports**; or `PLAY_REPORTS_BUCKET` is another
  developer account's bucket (copy it again from **Download reports**).
- Crash and ANR rates are missing: enable the Google Play Developer Reporting API (step 14a.5).
- Revenue and subscriptions are missing and `probe.play_finance` warns: grant **View financial data,
  orders and cancellation survey responses** to the service account (step 14a.4). Without it the
  financial files can still be listed but not read; the sync passes over them and tries again the
  next day. Earnings of a month arrive early in the next month.

### Sync is slow or units are skipped

- Open **Settings** → **Sync** in the dashboard (or `setup_status` → `syncProgress`): it
  shows for each site and dataset how far back the data goes, and which sources are paused or
  failing, with the error and the time of the next retry.
- History stops for the day once the day's writes reach `SYNC_DAILY_WRITE_BUDGET` rows as D1 bills
  them (80,000 by default, under D1 Free's 100,000), so sites with a lot of data take days. That is expected. With many sites, or on
  Workers Paid, raising `SYNC_MAX_CALLS_PER_RUN` and `SYNC_DAILY_WRITE_BUDGET` (step 14) speeds
  things up.
- "Bing is paused until ... (rate limited)" means Bing refused a call. The other sources keep
  syncing, and Bing is retried with a growing pause (30 minutes to 8 hours); **Sync now** retries it
  right away.
  - `ThrottleIP` (code 17): Bing throttles the shared egress IP addresses of Workers, not your key
    or your site, often for days. Searchkeep handles it: when a direct call gets `ThrottleIP`, it
    sends the Bing calls of that run through Cloudflare Browser Run (the `BROWSER` binding in
    `wrangler.jsonc`), whose IP addresses Bing accepts. Nothing to set up. Browser Run time shows
    under **Workers & Pages** → **Browser Run**; Bing needs one short page load per site and report
    a day, well inside the included time of both Workers plans. A pause with `ThrottleIP` means
    Browser Run was refused too; Searchkeep keeps retrying.
  - `ThrottleUser` or `ThrottleHost` throttle your key or site; they lift after a while on their
    own.
- A sync run that reports "Skipped ... after 3 interrupted attempts" hit a limit repeatedly, usually
  the 10 ms CPU limit of Workers Free. Lower `GSC_ROWS_PER_DAY` (step 14), or move to Workers Paid.
- "Nothing due." means the pass found no work; the next day's increments start after midnight UTC.
- If no runs appear at all, the ready flag is not set: open the dashboard (or call `setup_status`)
  once while the deployment is `ready`.

## Upgrading

Upstream `main` is always deployable. To upgrade:

1. Read [CHANGELOG.md](../CHANGELOG.md) for every version since your last sync. Do what the
   **Upgrade notes** say, if anything (for example a new secret), **before** or right after syncing,
   as the note says.
2. **[Agent or human]** sync your fork:
   - **Dashboard:** `https://github.com/<github-user>/searchkeep` → **Sync fork** → **Update branch**.
   - **CLI:** `gh repo sync <github-user>/searchkeep --source noobnooc/searchkeep --branch main`
3. Workers Builds rebuilds and deploys automatically when the sync touched the watch paths. The
   new Worker applies any new D1 migrations itself on its first request.

If GitHub offers only **Discard commits**, your fork's `main` has commits of its own. Searchkeep keeps
all configuration in secrets, so discarding is safe unless you changed code on purpose.

**Verify:** the new build shows **Success** under the Worker's **Deployments**, and `setup_status`
still reports `ready`.

**Rolling back:** Workers & Pages → `searchkeep` → **Deployments** → choose the previous version →
**Rollback**. Migrations are forward-only and designed to work with the previous release's code, so a
rollback of the code is safe; the database is not rolled back.

## Uninstalling

Delete, in any order: the Worker `searchkeep` (Workers & Pages → Settings → Delete), the D1 database
`searchkeep` (this deletes your history), the Access application and its policy, the custom domain's
DNS record if it remains, the API token `Searchkeep (read-only)`, the Google Cloud service account
key (or project), and the Bing API key if you no longer need it. Finally delete your fork on GitHub.
