# SEP-1 and SEP-10: how it works and how to test it

Sprint 2 items 2.3 and 2.4. Stellar **Testnet** only.

## What is published

| Path | What | Code |
|---|---|---|
| `/.well-known/stellar.toml` | SEP-1 file: `NETWORK_PASSPHRASE` (Testnet), `WEB_AUTH_ENDPOINT`, `SIGNING_KEY` (public key only), `HORIZON_URL`, `[DOCUMENTATION]`. `text/plain`, `Access-Control-Allow-Origin: *`, cached 5 minutes. No `ACCOUNTS` entry. 503 when SEP-10 is not configured. | `src/app/.well-known/stellar.toml/route.ts`, `src/lib/sep10/toml.ts` |
| `GET /api/auth/sep10?account=G…` | SEP-10 challenge: `{ transaction, network_passphrase }`. Sequence 0, 15-minute time bounds, first op `ManageData "<home_domain> auth"`, a `web_auth_domain` op, signed by the server key. `memo`, `client_domain`, `M…` and `C…` addresses are refused with 400. | `src/app/api/auth/sep10/route.ts`, `src/lib/sep10/challenge.ts` |
| `POST /api/auth/sep10` | Verify a signed challenge (JSON or form). Checks server signature, time bounds (no grace), home and web-auth domain, network, single use, then the client signature: MEDIUM threshold with the account's own signers if it exists on Horizon, else its master key. From another origin: `{ token, account, expires_at }`. From this site: `{ account, expires_at }` plus the httpOnly session cookie; the token is not in the body. | same |
| `GET /api/auth/sep10/session` | `{ address }` of the wallet signed in in this browser, or `{ address: null }`. | `src/app/api/auth/sep10/session/route.ts` |
| `DELETE /api/auth/sep10/session` | Sign out (same origin only). `/api/auth/logout` also clears the cookie. | same |

The wallet address is the identity. SEP-10 proves control of the address; it creates no account and no password. Email or Google sign-in is unchanged. Server code that needs the wallet calls `requireWalletSession()` from `src/lib/sep10/server.ts` (KYC and risk reports, later tasks).

In the app the top bar has a **Wallet sign-in** button (`src/components/auth/WalletSignInButton.tsx`, flow in `src/lib/sep10/client.ts`). Signed in, it shows the short address and the **Testnet** badge; the popover shows the full address, the network and **Sign out**. Reading any page never needs it.

### Named errors

| Error | When | Fix shown |
|---|---|---|
| Wallet missing | No Freighter extension answers | Install Freighter (link to freighter.app), create or import an account, press Sign in again |
| Sign-in rejected | The person declines access or declines to sign | Nothing was signed or moved; press Sign in and approve it |
| Wrong network | Freighter is on Mainnet (checked before anything is signed; the server also rejects a challenge signed for another network) | Open Freighter, switch the network to Testnet, press Sign in again |
| Wallet locked | Wallet gives no account | Unlock Freighter, pick an account, try again |
| Request expired | Challenge older than 15 minutes | Press Sign in to get a fresh one |
| Couldn't sign you in | Our side failed | Try again in a moment; nothing was moved |

## Configuration

Server-only, set in the hosting secret store (Portainer stack env), **never** `NEXT_PUBLIC_` and never in the repo:

| Variable | What |
|---|---|
| `SEP10_SIGNING_SECRET` | Secret seed of a keypair made only for SEP-10. |
| `SEP10_JWT_SECRET` | At least 32 random characters. Signs the session cookie. Not the same value as anything else. |
| `SEP10_CLIENT_IP_HEADER` | Header the trusted proxy in front of the app always overwrites with the real client IP, for the per-client rate limit (30 a minute). `cf-connecting-ip` behind Cloudflare **only if** the origin accepts traffic from Cloudflare alone (baseline gap G-19); otherwise the header the reverse proxy sets, such as `x-real-ip`. `SEP10_TRUST_CF_IP=1` is shorthand for `cf-connecting-ip`. Unset: one shared bucket of 600 a minute. |

`NEXT_PUBLIC_APP_URL` (already set) gives the home domain, e.g. `blkfndr.com`. The `supabase/migrations/20261215100000_sep10_used_challenges.sql` migration must be applied first (single-use challenge store).

### Making the signing key

On a trusted machine, not in chat or CI logs:

```sh
stellar keys generate blkfndr-sep10 --network testnet --no-fund
stellar keys address blkfndr-sep10      # the G... public key, goes in the toml automatically
stellar keys show blkfndr-sep10         # the S... seed, paste straight into Portainer as SEP10_SIGNING_SECRET
```

Key isolation, check after every change of key:

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://horizon-testnet.stellar.org/accounts/<G...>   # must be 404: never funded
```

It must not be added as a signer, admin, attestor or funder on any vault, the factory or any funded account. Do not fund it with Friendbot.

## Automated tests

```sh
npm test                       # includes src/lib/sep10/*.test.ts
npm run build && npm run test:headers
npm run test:routes
npm run test:authz
```

- `challenge.test.ts`: checklist item 4 (a different signer, an expired challenge) and replay, wrong server key, wrong home or web-auth domain, wrong network, memo, muxed and contract addresses, multisig threshold.
- `client.test.ts`: the in-app flow and checklist item 5, each named error and its fix.
- `session.test.ts`, `rate-limit.test.ts`: session token and per-client limiting.
- `scripts/header-delivery.test.mjs`: against the production build, checklist item 6 (home, explore and project pages answer 200 with no cookie and no wallet) and the live `stellar.toml` headers and content.

## Manual test with a standard wallet (Testnet)

1. `curl -i https://blkfndr.com/.well-known/stellar.toml`: 200, `content-type: text/plain`, `access-control-allow-origin: *`, Testnet passphrase, `WEB_AUTH_ENDPOINT = "https://blkfndr.com/api/auth/sep10"`, a `SIGNING_KEY`.
2. Validate SEP-1: paste `blkfndr.com` into the Stellar Laboratory or another SEP-1 checker (for example the Anchor Validator's TOML test) and confirm no errors.
3. Stellar Laboratory SEP-10 tester (any wallet): Laboratory → SEP-10 / Web Authentication, home domain `blkfndr.com`, Testnet. It reads the toml, fetches a challenge, you sign with a Testnet secret of a throwaway account or with your wallet, and it should get a JWT back.
4. In the app with Freighter on Testnet: open a project page while signed out (it reads fine), press **Wallet sign-in** → **Sign in**, approve in Freighter. The top bar shows the short address with the Testnet badge; the popover shows the full address. Reload: still signed in. **Sign out**: back to the button.
5. Errors:
   - Disable the Freighter extension and press Sign in: **Wallet missing** with the install fix.
   - Press Sign in and reject in Freighter: **Sign-in rejected**.
   - Switch Freighter to Mainnet and press Sign in: **Wrong network** with the switch fix, and Freighter is never asked to sign.
6. Negative server checks with curl: POST the same signed challenge twice (second is 400 "already been used"); POST one older than 15 minutes (401, code `expired`).

Nothing in the SEP-10 flow is ever submitted to the network, so no XLM is spent and nothing moves.
