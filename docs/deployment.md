# Deployment

blkfndr runs as one Docker Compose stack: the Next.js app plus six small cron
containers that call it on a schedule. The stack is deployed through Portainer.
The database and sign-in live in Supabase, and the contracts live on Stellar.

The current deployment is testnet, at `https://blkfndr.com`. Nothing
deploys automatically. CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml))
type-checks and lints the app and builds and tests the contracts. The host is
rebuilt by hand.

For on-chain and database steps that are merged but not yet applied on testnet,
see [Pending live operations](#pending-live-operations).

## Prerequisites

1. A host with Docker and Docker Compose, managed by Portainer (Community or Business)
2. A Supabase project, set up as in [Supabase setup](#supabase-setup)
3. Deployed contracts, as in [Contracts](#contracts)
4. A reverse proxy that terminates TLS (see [Reverse proxy](#reverse-proxy))

## What the stack runs

Defined in [docker-compose.yml](../docker-compose.yml).

| Service | Image | Schedule | Calls | Needs |
|---|---|---|---|---|
| `blkfndr-app` | Built from [Dockerfile](../Dockerfile) (`node:24-alpine`, Next.js standalone) | Always on | — | Every variable below |
| `indexer-cron` | `curlimages/curl:8.11.1` | Every `INDEX_INTERVAL_SECONDS` (default 60) | `POST /api/indexer` | `INDEXER_SECRET` |
| `ops-funding-cron` | `curlimages/curl:8.11.1` | Every `OPS_FUNDING_INTERVAL_SECONDS` (default 86400, daily) | `POST /api/ops-funding` | `INDEXER_SECRET`; the app needs `OPS_FUNDING_SUBMITTER_SECRET` |
| `settle-stalled-cron` | `curlimages/curl:8.11.1` | Every `SETTLE_STALLED_INTERVAL_SECONDS` (default 86400, daily) | `POST /api/settle-stalled` | `INDEXER_SECRET`; the app needs `OPS_FUNDING_SUBMITTER_SECRET` |
| `keep-alive-cron` | `curlimages/curl:8.11.1` | Every `KEEP_ALIVE_INTERVAL_SECONDS` (default 86400, daily) | `POST /api/keep-alive` | `INDEXER_SECRET`; the app needs `OPS_FUNDING_SUBMITTER_SECRET` |
| `governance-keeper-cron` | `curlimages/curl:8.11.1` | Every `GOVERNANCE_KEEPER_INTERVAL_SECONDS` (default 900, 15 minutes) | `POST /api/governance-keeper` | `INDEXER_SECRET`; the app needs `OPS_FUNDING_SUBMITTER_SECRET` |
| `risk-run-cron` | `curlimages/curl:8.11.1` | Every `RISK_RUN_INTERVAL_SECONDS` (default 3600, hourly) | `POST /api/risk-run` | `INDEXER_SECRET`; to anchor, the app needs `BLKFNDR_REPORT_ANCHOR_CONTRACT_ID` and `RISK_ATTESTOR_SECRET` |
| `notification-emails-cron` | `curlimages/curl:8.11.1` | Every `NOTIFICATION_EMAILS_INTERVAL_SECONDS` (default 60) | `POST /api/notification-emails` | `INDEXER_SECRET`; the app needs a Resend key to send (see [Email](#email)) |

Each cron waits until the app passes its healthcheck, then loops. It calls
`http://blkfndr-app:3000` over the stack's internal network, sending
`Authorization: Bearer $INDEXER_SECRET` and an empty JSON body. `curl --fail`
makes an HTTP error visible: the log shows `<name>: run failed at <time>`. A
successful run prints the route's JSON reply. The request timeout is 120 seconds,
or 600 seconds for keep-alive, 300 for the governance keeper and 800 for the
risk run.

All seven routes check the bearer token with a constant-time compare. If
`INDEXER_SECRET` is unset in the app, they refuse every request and the app logs
`INDEXER_SECRET is not set — rejecting request.`

### indexer-cron

Copies chain state into Postgres. The ledger is the source of truth, but the
site reads Postgres, and nothing in the app triggers the indexer itself. Without
this service a new project never appears and a funded one never updates.

[src/lib/event-indexer.ts](../src/lib/event-indexer.ts) records each event once,
keyed by event id, and stores a ledger cursor. It follows the RPC cursor through
quiet stretches; Soroban RPC scans at most about 10,000 ledgers per request. A
cursor older than the RPC's retention restarts at the oldest retained ledger.
Each run also retries metadata for up to 5 projects still titled `Project #<id>`.

### risk-run-cron

Keeps the risk reports current and anchored. The indexer starts a re-run when a
listing changes, but that is one attempt: this run is what retries a re-run that
failed, scores a listing once it has been approved, and anchors a report stored
while the registry was out of reach.

[src/lib/risk/pipeline.ts](../src/lib/risk/pipeline.ts) is bounded on purpose:

- Only vaults a signed-out visitor can see are scored. A listing awaiting
  approval, or hidden, costs no model call and no anchor.
- The model is asked only when a vault's listing, builder record, terms or the
  rules changed. A model that is down never replaces a report that has model
  findings with a rules-only one while those are unchanged.
- At most `RISK_MAX_REPORTS_PER_DAY` reports are stored in 24 hours (default
  200). Past that, changed vaults are marked `deferred` and wait for a later
  run. A run with `{"force": true}` is an operator's own and is not held back.
- One run at a time: a scheduled run and an indexer re-run queue behind each
  other.
- An anchor that would cost more than `RISK_MAX_ANCHOR_FEE_XLM` (default 1) is
  not signed. The run stops anchoring, puts the price in `anchorSkipped`, and
  the next run tries again. Storage rent climbs steeply when the network holds
  more than its target: on 22 Dec 2026 a Testnet anchor was quoted at about
  20,500 XLM, against 0.04 in November.

Anchoring also needs `keep-alive-cron`, which holds the registry's own storage
above 30 days. Without it, the next anchor is charged for the registry's top-up,
at least 7 XLM, and stays over the limit.

After a change to the rules (`RULES_VERSION` in
[rules.ts](../src/lib/risk/rules.ts)), the next run rewrites every listed
vault's report and anchors each one, a transaction per report paid by the
attestor key.

### ops-funding-cron

Calls the treasury's permissionless `fund_operations`. The contract allows one
transfer every 30 days, so polling daily moves money at most once a month. The
route reads first and returns a skip when funding is not configured, not yet
due, or has nothing to move. It does nothing until the owners vote
`SetOpsFunding`. See [src/lib/ops-funding.ts](../src/lib/ops-funding.ts).

### settle-stalled-cron

Simulates `settle_stalled` on every vault whose project is `funded` or `active`
in Postgres. The contract reverts unless the vault has been abandoned past its
stall window, so only vaults that are due are sent. See
[src/lib/settle-stalled.ts](../src/lib/settle-stalled.ts).

### keep-alive-cron

Keeps shared contract storage from expiring. Soroban archives any entry whose
rent lapses, and the next transaction to touch it pays to restore it. A lapsed
vault code once added about 60 XLM to every project launch.

[src/lib/ttl-keeper.ts](../src/lib/ttl-keeper.ts) reads the TTL of every shared
instance and code entry: the factory, identity registry, attestation registry,
admin roster, Operations Vault, report-anchor registry, the treasury (read from
the factory's fee wallet), and the vault code the factory currently deploys. It restores anything
archived and extends anything with under 40 days left to 60 days. The threshold
sits above the contracts' own 30-day top-up, which otherwise charges the first
launch or stake after a quiet spell for the days since the last one. When
nothing is due it sends nothing and returns `skipped`. Project vaults still raising
are included (instance, contributor list and token balance); once a vault stops
raising it is extended only by its own calls.

One run spends at most `KEEP_ALIVE_MAX_FEE_XLM` (default 50). Entries whose fee
does not fit are listed in `overLimit` with their price and tried again the next
day. If they stay there for weeks, the entries lapse, and whoever uses them next
pays to restore them, so check the log when `overLimit` is not empty.

A dry run reports what is due and the simulated cost, and sends nothing:

```bash
docker exec <keep-alive-cron container> sh -c \
  'curl -s -X POST http://blkfndr-app:3000/api/keep-alive \
     -H "Authorization: Bearer $INDEXER_SECRET" \
     -H "Content-Type: application/json" \
     -d "{\"dryRun\": true}"'
```

In Portainer, run the `curl` part from the container's console. Without
`OPS_FUNDING_SUBMITTER_SECRET` a dry run still lists the entries, but cannot
estimate the cost.

### governance-keeper-cron

Carries out what a vault's rules have already decided, so a payout, a refund or
a builder's bond never waits for someone to press a button. For every project
not yet `completed` or `refunding` in Postgres it reads the vault's own state
and stages from the ledger, then:

- sends `release_milestone` for a stage whose vote has carried;
- sends `settle_lapsed_milestone` for a stage whose voting window ended short,
  which opens refunds;
- sends `settle` for a vault that missed its goal and isn't on the builder's
  record yet (`attested` is false);
- sends `return_bond` for a vault that missed its goal while its bond is still
  held (`bond_returned` is false and `bond_amount` above zero), after the
  `settle` when both are due. A `failed` project stays on the list until the
  vault reports the bond returned. Backers are not paid out this way: each
  claims their own refund.

Each call is simulated first and sent only if the vault accepts it, so a run
with nothing due sends nothing. All four are permissionless and gated by the
vault: the key decides timing only, never an outcome. At most 20 are sent per
run, the bond return counted with the rest. See
[src/lib/governance-keeper.ts](../src/lib/governance-keeper.ts); what a pass
reads and tries is in
[src/lib/governance-keeper-pass.ts](../src/lib/governance-keeper-pass.ts),
which `npm test` runs against stand-in vaults.

A dry run lists what is due and sends nothing. A freshly failed raise shows two
`would-send` actions, `record-missed-goal` then `return-bond`; one already on
the record shows `return-bond` alone:

```bash
docker exec <governance-keeper-cron container> sh -c \
  'curl -s -X POST http://blkfndr-app:3000/api/governance-keeper \
     -H "Authorization: Bearer $INDEXER_SECRET" \
     -H "Content-Type: application/json" \
     -d "{\"dryRun\": true}"'
```

That asks the deployed app, so it shows what the deployed code would do. To see
what the code in a checkout would send before it is merged,
`node scripts/keeper-dry-run.mjs --env-file <path to .env.local>` (or
`npm run keeper:dry-run -- --env-file …`) bundles that checkout's keeper and
runs the same dry run against the live RPC and Supabase, with
`OPS_FUNDING_SUBMITTER_SECRET` removed from its environment so it can never
sign; each action line names the project behind the vault.

### notification-emails-cron

Three jobs, every minute:

- **Vote reminders.** For each stage vote closing within a day that opened more
  than a day ago, it adds "One day left to vote on Stage N of …" to the bell of
  every stakeholder who hasn't voted. Each reminder is claimed once in
  `notification_once`, so it is never repeated, even after it is dismissed.
  These reach the bell whether or not email is set up.
- **Identity renewal reminders.** It tells a builder when the ID behind their
  verification expires within 30 days, and again once it has expired. Once it
  has expired, it also tells the KYC reviewers to revoke it. Claimed the same
  way, once per verification and date. See
  [authentication.md](authentication.md#renewal-when-the-id-expires).
- **Email.** It sends the notifications queued for email (`email_status =
  'pending'`), oldest first, up to 50 a run, paced under Resend's rate limit.
  It skips anyone who turned that kind of email off, and any account without a
  confirmed address. A temporary Resend failure is retried on later runs, up to
  5 times, with the notification id as Resend's idempotency key, so a retry
  can't send twice. A refused key, an unverified domain or a used-up quota
  stops the run and leaves the queue as it is. Nothing more than a day old is
  sent, so switching email on later doesn't send a backlog.

See [src/lib/email/notification-emails.ts](../src/lib/email/notification-emails.ts)
and [src/lib/data/vote-reminders.ts](../src/lib/data/vote-reminders.ts). A dry
run lists the reminders due and the emails it would send, and writes and sends
nothing:

```bash
docker exec <notification-emails-cron container> sh -c \
  'curl -s -X POST http://blkfndr-app:3000/api/notification-emails \
     -H "Authorization: Bearer $INDEXER_SECRET" \
     -H "Content-Type: application/json" \
     -d "{\"dryRun\": true}"'
```

To see what happened to a notification's email, read its row:
`email_status` is `pending`, `sent`, `skipped` or `failed`, and
`email_error` says why for the last three.

### The gas payer

`OPS_FUNDING_SUBMITTER_SECRET` pays the network fees for ops-funding,
settle-stalled and keep-alive. It is gas-only. Every call it pays for is
permissionless, and it holds no authority over project vaults, the treasury or
any vote. Unset, all three routes return `skipped` with
`OPS_FUNDING_SUBMITTER_SECRET is not set.`

Keep it funded. On testnet, keeping all shared entries alive costs roughly 180
XLM a month, and the first restore pass on 2026-10-01 cost about 390 XLM.

## Build time vs runtime

Two kinds of variable reach the container by different routes. Confusing them
is the most common way this deployment goes wrong.

| | Build time | Runtime |
|---|---|---|
| Prefix | `NEXT_PUBLIC_` | anything else |
| Reaches Docker through | `build.args` in compose, plus an `ARG` and `ENV` line in the Dockerfile | `environment:` in compose |
| Who can see it | **Every visitor.** `next build` inlines it into the JavaScript | Server only |
| A change needs | A **rebuild** of the image | A redeploy that recreates the container |

**A secret behind `NEXT_PUBLIC_` is published to every visitor.** The prefix is
the switch that makes Next.js inline the value. `SUPABASE_SECRET_KEY`,
`PINATA_JWT`, `INDEXER_SECRET` and `OPS_FUNDING_SUBMITTER_SECRET` must never
carry it.

The reverse also fails. A `NEXT_PUBLIC_` value set only in the stack environment
is empty in the bundle, so the app builds cleanly and then breaks in the browser.
A new `NEXT_PUBLIC_` variable needs three things: an `ARG` and an `ENV` line in
the Dockerfile, a `build.args` entry in compose, and the value in the Portainer
stack environment. Then rebuild.

A plain `docker restart` keeps the container's old environment. A runtime change
takes effect when the container is recreated: a Portainer stack update, or
`docker compose up -d`.

## Environment variables

Every variable the code reads, from a search of `process.env` in `src/`, plus the
ones compose reads.

### Build time (public)

| Variable | Required | Read in | Notes |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | **Yes.** The build fails if empty | [supabase/server.ts](../src/lib/supabase/server.ts), [supabase/admin.ts](../src/lib/supabase/admin.ts), [proxy.ts](../src/proxy.ts) | |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | **Yes.** The build fails if empty | [supabase/server.ts](../src/lib/supabase/server.ts), [proxy.ts](../src/proxy.ts) | Public by design. Row Level Security protects the data |
| `NEXT_PUBLIC_BLKFNDR_FACTORY_CONTRACT_ID` | **Yes.** The build fails if empty | [stellar-clients.ts](../src/lib/stellar-clients.ts), [ListingForm.tsx](../src/components/create/ListingForm.tsx) | |
| `NEXT_PUBLIC_BLKFNDR_IDENTITY_CONTRACT_ID` | Yes | [stellar-clients.ts](../src/lib/stellar-clients.ts), the profile and KYC pages, [IdentityRegistryPanel.tsx](../src/components/admin/IdentityRegistryPanel.tsx), [ListingForm.tsx](../src/components/create/ListingForm.tsx) | KYC registry. The builder check reads it |
| `NEXT_PUBLIC_BLKFNDR_ADMIN_CONTRACT_ID` | Yes | [stellar-clients.ts](../src/lib/stellar-clients.ts) | On-chain admin roster |
| `NEXT_PUBLIC_BLKFNDR_ATTESTATION_CONTRACT_ID` | Yes | [stellar-clients.ts](../src/lib/stellar-clients.ts) | Builder completion record |
| `NEXT_PUBLIC_BLKFNDR_OPERATIONS_CONTRACT_ID` | Yes | [stellar-clients.ts](../src/lib/stellar-clients.ts), [managed-wallet.ts](../src/lib/managed-wallet.ts) | Operations Vault. Unset, the governance panel shows "Not configured" |
| `NEXT_PUBLIC_STELLAR_XLM_TOKEN_ID` | At least one currency | [currencies.ts](../src/lib/currencies.ts) | A currency left blank is not offered when creating a project |
| `NEXT_PUBLIC_STELLAR_USDC_TOKEN_ID` | At least one currency | [currencies.ts](../src/lib/currencies.ts) | Same |
| `NEXT_PUBLIC_STELLAR_NETWORK` | No. Defaults to testnet | [network.ts](../src/lib/network.ts) | `public` for Mainnet. Picks the passphrase that wallet connect, linking and signing use |
| `NEXT_PUBLIC_SOROBAN_RPC_URL` | Testnet: no. **Mainnet: yes.** The build fails if empty | [network.ts](../src/lib/network.ts) | Testnet default `https://soroban-testnet.stellar.org`. SDF runs no Mainnet RPC |
| `NEXT_PUBLIC_HORIZON_URL` | No | [network.ts](../src/lib/network.ts) | Defaults to `https://horizon-testnet.stellar.org`, or `https://horizon.stellar.org` on Mainnet |
| `NEXT_PUBLIC_APP_URL` | Yes in production | [auth/app-origin.ts](../src/lib/auth/app-origin.ts) | Public origin, `https://` included. Must match the Supabase Site URL. Read only by the server, but still inlined at build |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | No | [ProjectLocation.tsx](../src/components/project/ProjectLocation.tsx) | Unset shows a Maps link instead of an embedded map. Restrict the key by HTTP referrer, since every visitor can read it |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | No, but phones can't connect without it | [wallet-api.ts](../src/lib/wallet/wallet-api.ts) | Reown (WalletConnect) project id from https://dashboard.reown.com. Lets phones connect Varial's or LOBSTR's app, and computers connect a phone wallet by QR code. Add this site's domains to the project's allowed domains. Also opens the CSP to Reown's hosts. Unset: other wallets (LOBSTR, xBull, Albedo, Varial's extension) still work |

Token contract addresses are derived from the asset and network, not looked up,
and differ between testnet and mainnet:

```bash
stellar contract id asset --asset native --network testnet
stellar contract id asset --asset USDC:<ISSUER_G_ADDRESS> --network testnet
```

### Runtime (server only)

| Variable | Required | Read in | Notes |
|---|---|---|---|
| `SUPABASE_SECRET_KEY` | **Yes** | [supabase/admin.ts](../src/lib/supabase/admin.ts) | Service-role key. Bypasses RLS. The indexer, the crons, KYC review and the Vault secret reads use it. Unset, every service-role call throws `SUPABASE_SECRET_KEY is not set` |
| `INDEXER_SECRET` | **Yes** | The six cron routes under [src/app/api](../src/app/api) | Bearer token shared by the app and the crons. Use a long random value |
| `PINATA_JWT` | Yes, unless set in the Vault | [secrets.ts](../src/lib/secrets.ts) | Pinning key. Read from Supabase Vault first (see below). Without either, uploads fail and no project can be created |
| `PINATA_GATEWAY_URL` | No | [pinata-client.ts](../src/lib/pinata-client.ts), [upload-image/route.ts](../src/app/api/upload-image/route.ts) | Dedicated gateway host, e.g. `nft.blkfndr.com`. Only the hostname is used. The indexer tries it first, then `gateway.pinata.cloud` |
| `PINATA_GATEWAY_KEY` | With a dedicated gateway | [pinata-client.ts](../src/lib/pinata-client.ts) | The dedicated gateway's Gateway Key (Pinata → Gateways → Access Controls → Gateway Keys), **not** the JWT. See the note below |
| `PINATA_GROUP_BLKDFNDR` | No | [upload-image/route.ts](../src/app/api/upload-image/route.ts) | Pinata group id that uploads are added to. The spelling is the one the code reads |
| `OPS_FUNDING_SUBMITTER_SECRET` | No | [ops-funding.ts](../src/lib/ops-funding.ts), [settle-stalled.ts](../src/lib/settle-stalled.ts), [ttl-keeper.ts](../src/lib/ttl-keeper.ts), [governance-keeper.ts](../src/lib/governance-keeper.ts) | Stellar secret seed of a funded, gas-only account. See [The gas payer](#the-gas-payer) |
| `APP_URLS` | No | [auth/app-origin.ts](../src/lib/auth/app-origin.ts) | Extra origins, comma separated. See [Serving from more than one domain](#serving-from-more-than-one-domain) |
| `LEGACY_HOSTS` | No | [legacy-hosts.ts](../src/lib/legacy-hosts.ts), through [proxy.ts](../src/proxy.ts) | Retired hostnames, comma separated. A request on one is sent permanently to the same path on `NEXT_PUBLIC_APP_URL`. See [Moving the site to a new domain](#moving-the-site-to-a-new-domain) |
| `UNSLOTH_BASE_URL` | No | [unsloth.ts](../src/lib/ai/unsloth.ts) | The Unsloth server for the AI listing review and the risk reports' model findings, e.g. `http://host.docker.internal:8888` for Unsloth on the Docker host. Unset turns the review off and makes risk reports rules-only. Runtime only, so a change needs a redeploy, not a rebuild. See [AI Features](ai-features.md#model-and-configuration) |
| `UNSLOTH_API_KEY` | With a key on the server | [unsloth.ts](../src/lib/ai/unsloth.ts) | The server's `sk-unsloth-…` key, sent as a bearer token. Server-only |
| `UNSLOTH_MODEL` | No | [unsloth.ts](../src/lib/ai/unsloth.ts) | A model id from `GET /v1/models`. Unset means the model the server has loaded. It must read pictures |
| `BLKFNDR_REPORT_ANCHOR_CONTRACT_ID` | To anchor risk reports | [anchor.ts](../src/lib/risk/anchor.ts) | The report-anchor registry's address (`C…`). Read at run time, so no rebuild. Without it reports are stored and shown as not anchored yet. |
| `RISK_ATTESTOR_SECRET` | To anchor risk reports | [anchor.ts](../src/lib/risk/anchor.ts) | Secret seed of the attestor key on the registry's roster. Used for nothing else; keep only fee money on it. |
| `RISK_MAX_REPORTS_PER_DAY` | No | [run-plan.ts](../src/lib/risk/run-plan.ts) | Most reports stored in 24 hours. Default 200. |
| `RISK_MAX_ANCHOR_FEE_XLM` | No | [fee-limit.ts](../src/lib/fee-limit.ts) | Most XLM one report anchor may cost. Default 1; 0 anchors nothing. Anything that is not a plain amount counts as unset. |
| `KEEP_ALIVE_MAX_FEE_XLM` | No | [fee-limit.ts](../src/lib/fee-limit.ts) | Most XLM one keep-alive run may spend. Default 50; 0 pays nothing. Anything that is not a plain amount counts as unset. |
| `KYC_FINGERPRINT_SECRET` | For the KYC duplicate check | [fingerprint.ts](../src/lib/kyc/fingerprint.ts) | At least 32 characters (`openssl rand -hex 32`). Keys the ID fingerprint the pre-check's duplicate check compares. Set once and never change it: a new value makes every stored fingerprint stop matching. Unset turns the duplicate check off. See [Private data](privacy.md#ai-pre-check) |
| `KYC_PRECHECK_MAINNET` | No | [kyc-precheck.ts](../src/lib/data/kyc-precheck.ts) | `1` runs the KYC AI pre-check on Mainnet too. Unset: Testnet only |
| `RESEND_API_KEY` | No | [secrets.ts](../src/lib/secrets.ts) | Env fallback for the `resend_api_key` Vault secret, which the notification emails cron sends with. Prefer the Vault (Settings in the admin console). Without either, nothing is emailed |
| `EMAIL_FROM` | No | [notification-emails.ts](../src/lib/email/notification-emails.ts) | Sender, e.g. `BLKFNDR <notifications@blkfndr.com>` (the default). Its domain must be verified in Resend. See [Email](#email) |

The image also sets `NODE_ENV=production`, `PORT=3000`, `HOSTNAME=0.0.0.0` and
`NEXT_TELEMETRY_DISABLED=1`. Leave them alone.

**Secrets in Supabase Vault.** [src/lib/secrets.ts](../src/lib/secrets.ts) reads
`pinata_jwt` and `resend_api_key` from Supabase Vault through the service role,
and falls back to `PINATA_JWT` and `RESEND_API_KEY` only when the Vault has no
value. An owner sets them in the admin console under Settings, without a
redeploy. Once set in the Vault, the Vault wins. Owners can write these values
but cannot read them back.

<a id="email"></a>
**Email.** Notifications are also emailed, through [Resend](https://resend.com),
once a key is set. To switch it on:

1. Create a Resend account. The free plan sends 100 emails a day and 3,000 a
   month.
2. **Domains → Add domain.** Use the domain in `EMAIL_FROM`: `blkfndr.com`
   for the default sender, or a subdomain such as `mail.blkfndr.com` to keep
   its sending reputation separate (then set `EMAIL_FROM` to match).
3. Add the DNS records Resend lists, at the DNS host for that domain: the DKIM
   `TXT` record, and the `MX` and SPF `TXT` records on its `send`
   subdomain. A DMARC `TXT` record on `_dmarc` is recommended. Wait until
   Resend shows the domain as verified.
4. **API Keys → Create API key**, with sending access. Paste it into the admin
   console under **Settings → Resend API key**. It goes to the Vault; nothing
   needs a redeploy.
5. **Update the stack** once, so `notification-emails-cron` starts (and
   `EMAIL_FROM`, if you set it, reaches the app).
6. Run the dry run above. `wouldSend` lists what the next run sends.

Until the domain is verified, Resend refuses every send with a 403; the cron
logs it and stops each run without using up any retries, so nothing is lost
except emails that turn a day old in the meantime.

**Pinata Gateway Key.** For this account's pins, the dedicated gateway
(`PINATA_GATEWAY_URL`) answers `401 ERR_ID:00024` unless the request carries the
gateway's own Gateway Key, which is separate from the JWT. `PINATA_GATEWAY_KEY`
is sent as `x-pinata-gateway-token` to the dedicated gateway only, never to the
shared one, and metadata reads do not follow redirects (fetch would carry the
header to the redirect target). Without the key, every server-side metadata
read falls back to the shared `gateway.pinata.cloud`, which rate-limits (429)
after a few dozen requests.

To set it on a running stack: add it to the stack environment in Portainer and
**Update the stack**, which recreates the app container. No rebuild is needed,
and a plain `docker restart` keeps the old environment. Afterwards the app logs
stop showing `[Indexer] nft.blkfndr.com answered 401 for metadata …`, and
projects still titled `Project #N` fill in over the next indexer runs. The key
reached `main` in #104; it was first written for #91 but pushed after that PR
merged.

### Read by compose only

| Variable | Default | Effect |
|---|---|---|
| `APP_PORT` | `8788` | Host port the app is published on |
| `INDEX_INTERVAL_SECONDS` | `60` | Seconds between indexer runs |
| `OPS_FUNDING_INTERVAL_SECONDS` | `86400` | Seconds between ops-funding runs |
| `SETTLE_STALLED_INTERVAL_SECONDS` | `86400` | Seconds between settle-stalled runs |
| `KEEP_ALIVE_INTERVAL_SECONDS` | `86400` | Seconds between keep-alive runs |

### Choosing the network

The network is a build arg, like every `NEXT_PUBLIC_` value.
[network.ts](../src/lib/network.ts) derives the passphrase, the endpoint
defaults, Friendbot and the explorer links from `NEXT_PUBLIC_STELLAR_NETWORK`,
and nothing else in `src` names a network. A Mainnet stack sets:

- `NEXT_PUBLIC_STELLAR_NETWORK=public`
- `NEXT_PUBLIC_SOROBAN_RPC_URL`, a Mainnet RPC provider (SDF runs none)
- the Mainnet contract and token ids, which differ from Testnet's

Then rebuild. `next.config.js` fails the build if Mainnet has no RPC URL, or
if either endpoint names the other network.

## Quick start

### 1. Prepare the variables

Keep the Portainer variables in `portainer-env.txt` at the repository root. It
is gitignored, because it holds the service-role key, the Pinata JWT and the
indexer secret.

```bash
cp .env.example portainer-env.txt
```

Fill it in, then paste the whole file into Portainer.

For a local Docker run instead, Compose reads `.env` from the working directory.
`.dockerignore` keeps `.env` and `.env*.local` out of the build context.

```bash
cp .env.local .env
```

### 2. Deploy through Portainer

Portainer supplies the stack variables to both the build and the container,
which is what makes the build-time/runtime split work.

**Option A: Web editor**

1. **Stacks** → **Add stack**, and name it
2. Choose **Web editor** and paste `docker-compose.yml`
3. **Environment variables** → **Advanced mode**, and paste `portainer-env.txt`
4. **Deploy the stack**. The first build takes 5–10 minutes

**Option B: Git repository**

1. **Stacks** → **Add stack** → **Repository**
2. Repository URL, reference `refs/heads/main`, compose path `docker-compose.yml`
3. **Environment variables** → **Advanced mode**, and paste `portainer-env.txt`
4. **Deploy the stack**

The app service has no `image:` key, so Compose names the image after the stack
(for example `<stack>-blkfndr-app`). Two stacks on one host therefore never share
an image, and with it each other's inlined `NEXT_PUBLIC_` values.

### 3. Or from the command line

```bash
docker compose up -d --build
docker compose logs -f blkfndr-app
```

## Ports

| Where | Port |
|---|---|
| `npm run dev` | `9002` |
| Inside the container | `3000` (`PORT=3000`, `EXPOSE 3000`) |
| Published on the host | `APP_PORT`, default `8788` |

If 8788 is taken on the host, the whole stack fails at container networking:

```
Bind for 0.0.0.0:8788 failed: port is already allocated
```

Set `APP_PORT` to a free port (`ss -ltnp` lists the taken ones) and point the
reverse proxy at it. You can also publish `"3000"` alone and let Docker pick a
port. That never collides, but the host port changes on every recreate, which a
proxy configuration cannot follow.

## Healthcheck

The app's healthcheck runs `node -e` against `http://localhost:3000/api/health`
every 30 seconds, with a 10-second timeout, 3 retries and a 40-second start
period. [/api/health](../src/app/api/health/route.ts) returns
`{"status":"ok","timestamp":…}`. It is liveness only. It does not touch
Supabase or the RPC, so a database blip does not restart the app.

## Supabase setup

### 1. Apply the migrations

The schema, RLS policies and functions are in
[supabase/migrations/](../supabase/migrations). Apply them in filename order with
the Supabase CLI:

```bash
supabase link --project-ref <project-ref>
supabase db push
```

The repository carries only the `migrations` folder, with no `config.toml`. If
the CLI asks for one, run `supabase init` once; it does not touch existing
migrations.

**Change the bootstrap administrator first** on any deployment other than this
one. See [First administrator](#first-administrator).

The live project's migration history has drifted from the repository (M-09 in
[progress.md](../progress.md)), so a clean replay does not reproduce live
exactly.

### 2. Enable the providers

- **Google:** Authentication → Providers → Google, with the Google OAuth client id
  and secret. In Google Cloud, the authorised redirect URI is
  `https://<project-ref>.supabase.co/auth/v1/callback`. Google sign-in goes
  through Supabase, so the app holds no Google client secret.
- **Email:** sign-up with password, with email confirmation.

### 3. URL configuration

Authentication → URL Configuration:

| Setting | Value on testnet |
|---|---|
| `NEXT_PUBLIC_APP_URL` | `https://blkfndr.com` |
| **Site URL** | `https://blkfndr.com` |
| **Redirect URLs** | `https://blkfndr.com/auth/callback`<br>`https://blkfndr.com/auth/confirm` |

Use `https://`, and exact paths with no wildcard. The app asks Supabase to
return to `<origin>/auth/callback` (Google) and `<origin>/auth/confirm` (email
links). The post-sign-in destination travels in a short-lived cookie
([next-cookie.ts](../src/lib/auth/next-cookie.ts)), not in the query string, so
those bare paths are all an entry has to match.

**An unmatched redirect does not fail.** Supabase silently sends the user to the
Site URL instead. Its default Site URL is `http://localhost:3000`, so a wrong
setting lands users on localhost, or back on the home page still signed out.
The allow-list is matched as a glob against the whole URL: `*` matches anything
except `.` and `/`, and `**` matches anything.

### 4. Email templates

[/auth/confirm](../src/app/auth/confirm/route.ts) accepts only the `token_hash`
form of email link. Without `token_hash` and `type` it redirects to
`/login?error=InvalidLink`. Point the templates at it:

| Template | Link |
|---|---|
| Confirm signup | `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email` |
| Reset password | `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=recovery` |

`{{ .RedirectTo }}` is the `<origin>/auth/confirm` the app sent, so this also
works for a second domain. There is no "forgot password" screen yet
(`requestPasswordReset` is unwired), so only the signup template is reachable
today.

### Serving from more than one domain

`NEXT_PUBLIC_APP_URL` is one origin, inlined at build. `APP_URLS` adds more,
comma separated:

```
NEXT_PUBLIC_APP_URL=https://blkfndr.com
APP_URLS=https://app.blkfndr.com,https://staging.blkfndr.com
```

A request arriving on any configured origin is sent back to the same origin
after sign-in. The app checks `X-Forwarded-Host`, then `Host`, against the list.
Anything else, including a forged header, gets `NEXT_PUBLIC_APP_URL`, so this is
not an open redirect.

- Every origin needs its own two Redirect URL entries in Supabase.
- `APP_URLS` is runtime. Adding a domain needs a redeploy, not a rebuild.
- Hosts are compared including the port. `https://example.com` does not match
  `example.com:8443`.

### Moving the site to a new domain

The site moved from `testnetv2.blkfndr.com` to `https://blkfndr.com` on
21 Oct 2026. The old name keeps resolving at Cloudflare and keeps reaching the
app, and the app sends it on:

- `LEGACY_HOSTS` lists retired hostnames; compose defaults it to
  `testnetv2.blkfndr.com,www.blkfndr.com`, so the www name lands on the bare
  domain the same way. A request arriving on one of them is answered with a
  `308` to the same path and query on `NEXT_PUBLIC_APP_URL`
  ([legacy-hosts.ts](../src/lib/legacy-hosts.ts), run first thing in
  [proxy.ts](../src/proxy.ts)). Nothing else runs for it: no session refresh,
  no page.
- It is inert while `NEXT_PUBLIC_APP_URL` still names a listed host, so the
  redirect starts with the first build whose `NEXT_PUBLIC_APP_URL` is
  `https://blkfndr.com`. That is a build argument: a rebuild, not a restart.
- Only listed hosts are redirected, and only to that origin, so a forged `Host`
  header cannot turn this into an open redirect. The compose crons call the app
  by its container name, which is never on the list.
- Check with `curl -I https://testnetv2.blkfndr.com/projects/22`: `308`, with
  `Location: https://blkfndr.com/projects/22`. Same for
  `https://www.blkfndr.com/projects/22`.
- `www.blkfndr.com` needs its own proxied DNS record at Cloudflare (a CNAME to
  `blkfndr.com`) before any request on it reaches the app.

To move again, in order: make the new name answer (DNS, a certificate, and the
reverse proxy's `server_name`, keeping the old name there too so it still
reaches the app); in Supabase set the Site URL to the new origin and add its two
Redirect URL entries, keeping the old ones for a while; list the old origin in
`APP_URLS` so a sign-in started there still completes; rebuild with the new
`NEXT_PUBLIC_APP_URL`; add the old host to `LEGACY_HOSTS` and update the stack.
The same redirect can also be set at the edge as a Cloudflare redirect rule,
which works even while the origin is down; the two do not conflict.

### First administrator

The console roster is the `platform_admins` table. One bootstrap address is
seeded, currently `tzarumang@gmail.com`, by
[20260808090000_correct_bootstrap_admin.sql](../supabase/migrations/20260808090000_correct_bootstrap_admin.sql).
Whoever controls that mailbox becomes the first administrator on first sign-in
and can add others from the console.

**On any other deployment, change that address before applying the
migrations.** The roster cannot be bootstrapped from the app. With an empty
roster `is_admin()` is false for everyone, and RLS then refuses the insert that
would add the first administrator.

To replace the address later, write another migration in the same shape: insert
the replacement, then delete the old row. `guard_admin_removal` refuses to
remove the last administrator, so the other order fails.

### Platform secrets

After the first sign-in, an owner can store the Pinata JWT in the Vault from the
admin console under Settings. The app then reads it from there instead of
`PINATA_JWT`.

## Contracts

The contract sources are in [contracts/](../contracts). The app uses the
generated TypeScript bindings in [src/packages/](../src/packages). Contract
behaviour is in [smart-contracts.md](smart-contracts.md).

### Build

```bash
bash scripts/build-contracts.sh
```

[build-contracts.sh](../scripts/build-contracts.sh) builds all seven contracts
(vault, factory, attestation, identity, admin, treasury, operations) for
`wasm32-unknown-unknown` with the toolchain pinned in
[rust-toolchain.toml](../rust-toolchain.toml) (1.81.0). It prints each wasm's
size and SHA-256. Run it before `cargo test --workspace`, because the factory's
deployment tests need `blkfndr_vault.wasm`.

**Hashes only reproduce on the same build paths.** The wasm embeds absolute
cargo registry paths (for example `C:\Users\admin\.cargo\registry\…`) in panic
locations. The same source built on another machine gives a different hash,
and the hashes CI records in its run summary come from CI's own paths. A pinned
Docker build would fix this; there is none yet.

### Deploy

```bash
bash scripts/deploy-contracts.sh --network testnet --source <cli-identity> [--fee-wallet <address>]
```

To replace the live set, also carry over the project numbering, the treasury's
shareholders, the admin roster and the KYC attestors:

```bash
bash scripts/deploy-contracts.sh --network testnet --source ba-escrow-deployer --first-project-id <live get_project_count + 1> --shareholders-from <live treasury> --roster-admins <G…,G…> --attestors <G…,G…>
```

[deploy-contracts.sh](../scripts/deploy-contracts.sh) builds, uploads the vault
wasm, and deploys the rest with constructors. Each contract is configured inside
its own deploy transaction, so there is no window in which anyone could
initialise it first. The order matters:

1. Upload the vault wasm. It is not deployed; the factory instantiates one vault
   per project from its hash.
2. Deploy identity, admin and attestation. Attestation takes no factory at
   construction, which breaks the old factory↔attestation cycle. With
   `--attestors` and `--roster-admins`, add the identity registry's attestors
   and the roster's admins, signed by the source as their admin and owner.
3. Deploy the factory with both registry addresses, the vault wasm hash, the fee
   wallet, platform fee (default 10,000,000 stroops, 1 unit of the project's
   token), voting window (default 7 days), minimum contribution (default
   50,000,000 stroops) and first project id (default 1).
4. Call `add_factory` on attestation. This is the one post-deploy step, and it
   is admin-gated.
5. With `--shareholders` or `--shareholders-from`, deploy a treasury against
   the new factory and make it the factory's fee wallet. Until then the factory
   pays fees to an interim wallet, but it has created no vaults yet.
6. Read the wiring back, and exit non-zero if anything is wrong. The checks
   cover:
   - the registries, admin, fee, next project id and fee wallet;
   - the treasury's factory and shareholders;
   - each attestor and roster admin.

The IDs go to `deployed-contracts.env` (gitignored). Copy them into the
`NEXT_PUBLIC_BLKFNDR_*` variables and **rebuild**.

The treasury's `factory` is fixed at construction, so a new factory needs a new
treasury, which is why the script deploys it last. The app, ops-funding and
keep-alive all read the treasury from the factory's fee wallet, so nothing else
needs its address. The script does not deploy the **Operations Vault**, which
references neither the factory nor the treasury (see
[smart-contracts.md](smart-contracts.md)).

### Migrating KYC

A new identity registry starts empty, and a builder it does not approve cannot
launch. Before the app points at a new registry, copy every approved builder
into it with [migrate-kyc.mjs](../scripts/migrate-kyc.mjs):

```bash
node --env-file=.env.local scripts/migrate-kyc.mjs --registry <new identity> --from <live identity> --source ba-escrow-deployer
```

It reads the approved rows of `kyc_requests` with the service-role key.

- **Each row** is attested with its `details_hash`, signed by `--source`, which
  must be the registry's admin or an attestor. The key stays in the Stellar CLI.
- **With `--from`,** a row the live registry does not approve, or approves with
  a different hash, is reported and skipped. Copying it could re-approve a
  revoked builder. `--include-unattested` migrates the unapproved ones anyway.
- **It is a dry run** until you add `--send`. Every write is read back.
- **It is safe to re-run:** rows already present are left alone, and a row
  whose hash conflicts with the target is reported, never overwritten.

### Switching the vault code

The factory deploys new vaults from a stored wasm hash, and its admin can change
it. Existing vaults are immutable and keep the code they were created with.

**Since 2026-12-29 the live factory's admin is the treasury**, so the deployer key
can still upload code but can no longer switch the factory to it. The switch is a
treasury `SetWasmHash` proposal carried by 2 of the 3 owners.

Upload the code from the maintainer's machine (any funded key works). The
Portainer stack has neither the Stellar CLI nor a key, and should not:

```bash
bash scripts/build-contracts.sh
stellar contract upload --wasm target/wasm32-unknown-unknown/release/blkfndr_vault.wasm --source-account ba-escrow-deployer --network testnet
```

Then an owner proposes the switch. The console's governance panel leaves
`SetWasmHash` out on purpose, so this step is the CLI (or Stellar Lab), with that
owner's key:

```bash
stellar contract invoke --id CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW --source-account <owner key name> --network testnet -- propose --proposer <owner address> --action '{"SetWasmHash":"<hash printed by the upload>"}'
```

Two owners approve and anyone executes, in the panel or the CLI.

Built from `main` on the maintainer's machine, that wasm hashes `e9009410…`.
Another machine gives a different hash (see the build caveat above). Use the hash
the upload prints. If that code is already on testnet, the upload only reprints
its hash.

Last switch: 2026-10-06, from `70e5f3a8…` to `e9009410…` (the #99 release rule
plus the money majority), on the previous factory `CDIXGE5M…`, in transaction
[`9dd7ed93…`](https://stellar.expert/explorer/testnet/tx/9dd7ed938ad0ef0db7e357cc6567e70c1620abb296a7baa301932888d7a13508).
The current factory `CBRUIRJX…` was deployed with `e9009410…` from the start.

When the factory is redeployed, keep the four `NEXT_PUBLIC_BLKFNDR_*_CONTRACT_ID`
values saved on the Portainer stack itself. On 2026-10-07 an automatic rebuild
after a merge served the previous addresses again until they were.

To check, `GET /api/vault-wasm-hash` reads the hash straight from the factory's
storage and caches it for 5 minutes. The homepage's "check it yourself" box shows
the same value. keep-alive follows the factory's current hash, so the new code
is kept alive with no change.

Deploy the app before switching the hash. Contract structs decode by field
position, so an older binding can fail on a newer vault shape. #99 is the
exception: its structs are unchanged, so either order works.

## Pending live operations

Merged is not the same as live. The Operations Vault cutover votes,
switching on email, the Pinata Gateway Key and the
unapplied browser table-grant migration are tracked in
**[progress.md](../progress.md)** under "Not yet done".
They are not repeated here.

## Verifying a deployment

In order, because each step depends on the one before:

1. **Containers healthy.** All seven running, `blkfndr-app` marked healthy.
2. **App answers.** `GET /api/health` returns `{"status":"ok",…}`.
3. **Supabase wired.** The projects list renders, even if empty. A blank page
   with console errors about a missing URL means the build args were not set,
   which needs a rebuild.
4. **Indexer running.** `indexer-cron` prints a JSON reply every interval. A
   wrong `INDEXER_SECRET` shows as repeated `run failed` lines and 401s.
5. **Projects appear.** Create one and wait one interval.
6. **Crons.** The three daily services print a reply once a day. `skipped` is
   normal when nothing is due or the gas payer is unset.
   `notification-emails-cron` prints one every minute; its `emails.status` is
   `skipped` until a Resend key is set.

## Updating

| Change | What it needs |
|---|---|
| New code from `main` | Rebuild the image |
| Any `NEXT_PUBLIC_` value | Rebuild the image |
| A runtime variable (`SUPABASE_SECRET_KEY`, `PINATA_*`, `APP_URLS`, …) | Recreate the container. No rebuild |
| A cron interval | Recreate that cron container |
| A Vault secret (`pinata_jwt`, `resend_api_key`) | Nothing. Set it in the console |

**Portainer:** **Stacks** → your stack → **Update the stack** (Web editor), or
**Pull and redeploy** (Git repository). The app image is built here, not pulled
from a registry, so **Re-pull image** does not apply to it. Only the curl images
come from a registry.

**CLI:**

```bash
git pull && docker compose up -d --build
```

**Check the bundle is new.** A redeploy that reused the old image still serves
the old JavaScript, with the old inlined values. To check without signing in,
fetch a page, list its `/_next/static/…js` chunks, and grep them for a string
from the change:

```bash
curl -sL https://blkfndr.com/ | grep -o '/_next/static/[^"]*\.js' | sort -u
```

## Troubleshooting

### Build fails on a missing variable

The Dockerfile fails on purpose when `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY` or `NEXT_PUBLIC_BLKFNDR_FACTORY_CONTRACT_ID` is
empty. An image built without them cannot be fixed at runtime.

### Stack fails to start: port already allocated

`Bind for 0.0.0.0:<port> failed`. See [Ports](#ports). The crons then wait for an
app that never becomes healthy.

### No projects appear

In order of likelihood:

1. **`SUPABASE_SECRET_KEY` unset.** `indexer-cron` logs `run failed`, and the app
   logs `Error in indexer API route: Error: SUPABASE_SECRET_KEY is not set`.
2. **Wrong `INDEXER_SECRET`.** The cron gets 401.
3. **Wrong network.** The RPC URL points somewhere other than the factory's
   network.

The indexer cannot replay events older than the RPC's retention window. A stack
left down longer than that misses those events.

### Projects are listed as "Project #N"

The indexer could not fetch the project's metadata from IPFS. Look for
`[Indexer] <host> answered <status> for metadata <cid>` in the app logs.

- `401` from the dedicated gateway means `PINATA_GATEWAY_KEY` is missing, wrong
  or not yet in the container's environment. See the note under
  [Runtime](#runtime-server-only). The shared gateway then serves the read.
- `429` from `gateway.pinata.cloud` is the shared gateway's rate limit. Each
  indexer run retries up to 5 unresolved projects, so they fill in over later
  runs.
- `400` on every gateway means the CID is not valid content.

### Sign-in lands on the wrong host or on localhost

`NEXT_PUBLIC_APP_URL` and the Supabase Site URL disagree, or the redirect is not
on the allow-list. Both must be the public `https://` origin. Changing
`NEXT_PUBLIC_APP_URL` needs a rebuild.

### Google sign-in succeeds, but the user comes back signed out

`NEXT_PUBLIC_APP_URL` (or an entry in `APP_URLS`) uses `http://` on a site served
over https. The app then asks Supabase to return to `http://…/auth/callback`,
which does not match the `https://` Redirect URLs. Supabase returns the user to
the Site URL with a one-time code that nothing exchanges. Users see the home
page, still signed out.

How to recognise it:

- Supabase auth logs show `/authorize` → `/callback` pairs with no following
  `/token` (`grant_type=pkce`).
- The API gateway logs show `redirect_to=http%3A%2F%2F…` on `/auth/v1/authorize`.
- The app logs `[auth] Public origin configured over plain http` once, at the
  first sign-in.

Fix: set `NEXT_PUBLIC_APP_URL=https://…`, remove any `http://` entry from
`APP_URLS`, then **rebuild**.

This caused the 2026-09-28 testnet outage. It was fixed on the live host by
2026-10-01: Google redirects now use https and PKCE exchanges complete.

### Email confirmation link says "That link is not valid"

The email template does not use the `token_hash` form. See
[Email templates](#4-email-templates).

### Image upload fails

The app answers `/api/upload-image` with a reason:

| Status | Cause |
|---|---|
| 401 | Not signed in |
| 413 | Over 8 MB |
| 415 | Not PNG, JPEG, WebP, GIF, SVG or JSON, or the bytes do not match the type |
| 500 `Server misconfiguration: the Pinata key is not set.` | No `pinata_jwt` in the Vault and no `PINATA_JWT` |

### The Operations Vault panel says "Not configured"

`NEXT_PUBLIC_BLKFNDR_OPERATIONS_CONTRACT_ID` was not set at build time. Set it
in the stack environment and rebuild.

### A launch suddenly costs tens of XLM more

Shared contract storage has lapsed and the launch is paying to restore it. Check
that `keep-alive-cron` is running and that `OPS_FUNDING_SUBMITTER_SECRET` is set
and funded, then run a [dry run](#keep-alive-cron).

### AI listing review does nothing

Every press shows "The quality check didn't answer" and the server logs
`AI analysis failed:` with the reason.

- `UNSLOTH_BASE_URL is not set`: add it to the stack and redeploy.
- `fetch failed` / `ECONNREFUSED`: the container can't reach Unsloth. For
  Unsloth on the Docker host, the URL is `http://host.docker.internal:8888`
  and Unsloth has to listen beyond loopback (`unsloth run ... -H 0.0.0.0 -p 8888`).
- `Unsloth answered 401`: `UNSLOTH_API_KEY` is missing, wrong or revoked.
  Make a new key in Studio → Settings → API.
- `Unsloth has no model to serve`: load a model, or set `UNSLOTH_MODEL`.
- `Unsloth answered 400`: often a model that can't read pictures. Load a
  vision model (one with its mmproj), or check the message.
- `TimeoutError`: no answer within 90 seconds. A smaller quant or model
  answers faster.

### Contract calls fail

- The contract IDs are deployed on the network the RPC URL points at.
- No firewall blocks the Soroban RPC or Horizon endpoints.

## Reverse proxy

```nginx
server {
    listen 80;
    server_name blkfndr.com www.blkfndr.com testnetv2.blkfndr.com;
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name blkfndr.com www.blkfndr.com testnetv2.blkfndr.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        # Must match APP_PORT (default 8788).
        proxy_pass http://localhost:8788;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Keep `proxy_set_header Host $host`. nginx's default replaces `Host` with the
upstream address, and the app only uses the header to pick among configured
origins, so a rewritten host falls back to `NEXT_PUBLIC_APP_URL`.

## Volume

The app mounts `next-cache` at `/app/.next/cache`. Compose prefixes the volume
with the stack name.

```bash
docker volume ls | grep next-cache
docker run --rm -v <stack>_next-cache:/data -v $(pwd):/backup alpine tar czf /backup/next-cache-backup.tar.gz -C /data .
```

## Production checklist

- [ ] `portainer-env.txt` filled in and not committed (it is gitignored)
- [ ] `SUPABASE_SECRET_KEY` and `INDEXER_SECRET` set as runtime variables
- [ ] No secret carries a `NEXT_PUBLIC_` prefix
- [ ] `NEXT_PUBLIC_APP_URL` is `https://` and matches the Supabase Site URL
- [ ] Supabase Redirect URLs list `/auth/callback` and `/auth/confirm` on https
- [ ] Email templates use the `token_hash` link
- [ ] Bootstrap administrator address changed before the migrations ran
- [ ] Pinata JWT in the Vault or in `PINATA_JWT`
- [ ] `OPS_FUNDING_SUBMITTER_SECRET` set and funded
- [ ] TLS terminated at the reverse proxy
- [ ] All six crons running and printing replies
- [ ] Resend domain verified and its key in the Vault, if email is wanted

## Scaling

Run one of each cron. The indexer is safe to call twice, since each event is
recorded once by id, but extra copies only cost RPC calls.

The app publishes a fixed host port, so `docker compose up --scale
blkfndr-app=N` fails with a port conflict. To run several replicas, publish no
host port, and put a load balancer on the stack network in front of them.
