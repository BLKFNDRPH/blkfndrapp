# The live stack, as built

_Recorded 2026-12-15 from `main` at `4d34493` and from read-only checks of the
live app and Testnet. Sprint 2 task 1 (baseline)._

The project documents describe the stack as recommended, not decided. This is
what the repository and the running system actually use.

## Summary

| Layer | In use | Where it is set |
|---|---|---|
| Contract platform | Stellar Soroban, on **Testnet** (RPC reports protocol 30) | `deployments/testnet-production/contracts.env` |
| Contract language | Rust 1.81.0, `wasm32-unknown-unknown`, `soroban-sdk` 22.0.0, `Cargo.lock` committed | `rust-toolchain.toml`, `Cargo.toml` |
| Contracts | 8 crates: vault, factory, attestation, identity, admin, treasury, operations, report-anchor | `Cargo.toml` workspace |
| Frontend | Next.js 16.4.1 (App Router, standalone output), React 19.2.1, TypeScript, Tailwind CSS, shadcn/ui on Radix | `package.json` |
| Chain client | `@stellar/stellar-sdk` 16.3.1, generated contract bindings in `src/packages/` | `src/lib/stellar-clients.ts` |
| Wallet | Freighter only (`@stellar/freighter-api` 6), used for wallet linking and signing. No Stellar Wallets Kit, no other wallet. The platform also holds managed signing keys for KYC attestors (secrets in Supabase Vault) | `src/lib/freighter-*.ts`, `src/lib/managed-wallet.ts` |
| RPC | `https://soroban-testnet.stellar.org` (SDF), Horizon `https://horizon-testnet.stellar.org`; both overridable with `NEXT_PUBLIC_SOROBAN_RPC_URL` / `NEXT_PUBLIC_HORIZON_URL`. Passphrase `Test SDF Network ; September 2015` | `src/lib/network.ts`, `src/lib/stellar-clients.ts` |
| Indexer | Custom, in the app: `POST /api/indexer` polls Soroban RPC `getEvents` for factory and vault events and mirrors them into Postgres with a ledger cursor. Called every 60 s by the `indexer-cron` service. Not a third-party indexer | `src/lib/event-indexer.ts`, `src/lib/indexer-scan.ts`, `docker-compose.yml` |
| Database and auth | Supabase: Postgres with RLS, Auth (email and Google), Storage for identity documents, Vault for managed keys. Migrations in `supabase/migrations/` | `src/lib/supabase/` |
| Off-chain files | Pinata IPFS (listing metadata, milestone proof photos) | `src/lib/pinata-client.ts` |
| Email | Resend (failing since October with `422 Invalid from field`, per `docs/sprint-2/progress.md`) | `src/lib/email/` |
| AI | Ollama with a vision model, listing review only (optional; off when `OLLAMA_BASE_URL` is unset) | `src/ai/flows/improve-listing-quality.ts` |
| Hosting | Docker Compose stack on Portainer: the app (built from `Dockerfile`, Node 24) and 6 cron services (`curlimages/curl:8.11.1`): indexer, ops funding, settle-stalled keeper, storage keep-alive, governance keeper, notification emails. Cloudflare in front of blkfndr.com (`Server: cloudflare`), a reverse proxy terminating TLS in front of the app port (`docs/deployment.md`) | `docker-compose.yml`, `docs/deployment.md` |
| CI | GitHub Actions: web job (typecheck, lint, tests, authz, routes, build, headers, DB policy, audit, SBOM) and contracts job (build, clippy, tests, reproducible container build, hash check) | `.github/workflows/ci.yml` |

## Live contract set (Testnet)

Read on 2026-12-15 with the Stellar CLI (simulation only, nothing submitted).

| What | Value |
|---|---|
| Factory | `CBRUIRJXRU6NGHOSF5KMPUOFIXIANCPI43QC6JX2PKNOKD3QSAHPLINO`, code `eb20ce0f…cab77` |
| Vault wasm the factory deploys | `e9009410b9cbb4c5bfb7cca747812dcad6a044d09c648a1e392a84fe7e182d95` (also returned by `https://blkfndr.com/api/vault-wasm-hash`) |
| Sampled vaults | project 14 `CBMTNG2F…PYYY` and project 28 `CCGTKQV5…C5DZ`, both code `e9009410…` |
| Factory admin | `GDR4TPUF4I3IHZ7TLVCHBJGBEAXY2G7THMLSAPLTTOHSG3QG2LVDKS6F` (the deployer key) |
| Factory settings | voting window 604800 s (7 days), platform fee 1 unit, minimum contribution 5 units, minimum bond 5 % |
| Projects | 28 (`get_project_count`) |
| Fee wallet | treasury `CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW` |

The live factory and vault code are Windows host builds of the current contract
source (see `docs/reproducible-build.md`, the host-build table). They do not
match the reproducible container build. This is gap G-01 in [gaps.md](gaps.md).

## Differences from the project documents

The TRD text was not available to this task (it was too long to attach). The
comparison below is against what the PRD and the Business Logic, Backend and
Database Schema document say. Where the TRD names something different, add it
here.

| Topic | Documents | Live | Difference |
|---|---|---|---|
| Contract platform | Soroban, "recommended, not decided" | Soroban, Rust | Same; now decided in practice |
| Contract model | One vault per project with explicit `lock_bond`, `stake`, `end_funding`, `open_vote`, `vote`, `finalize_vote`, `claim`, `close` | Bond locked inside `create_vault`; `contribute`; funding ends automatically at the goal or the deadline; `open_milestone_vote`; `approve_milestone` (approve only); `release_milestone` / `settle_lapsed_milestone`; `claim_refund`; no `close` | Different entrypoints and states; see [test-map.md](test-map.md) and [gaps.md](gaps.md) |
| Vote rule | Quorum and threshold per vault, fixed at creation | Fixed in code: > 50 % of capped weight, 20 % per-wallet cap, ≥ 3 approving wallets, > 50 % of money | Gap G-04 |
| Vault states | Created, Funding, Active, Completed, Failed, Closed | Raising, Funded, Active, Failed (unfunded), Refunding (milestone failed or stalled), Completed | Gap G-09 |
| Platform authority | None over factory or vaults (rule 3) | Vault: none. Factory: an admin (deployer key) can change the vault code for new vaults, fee wallet, fee, bond minimum, identity registry, voting window, minimum contribution, and transfer admin | Gap G-02 |
| Wallets | "Any standard Stellar wallet" (SEP-10 in a later task) | Freighter only, custom signed-message wallet link | Out of scope here (task 2) |
| Indexer | Recommended, rebuildable mirror of events | Custom cron-driven indexer into Supabase Postgres, cursor based | Matches the intent; tables differ from the documented schema (Supabase migrations, not the `vault/stake/milestone/vote/transfer/completion_record` tables) |
| Hosting | Not specified in the PRD | Docker Compose on Portainer behind Cloudflare | Recorded |
| Off-chain data | Hash of off-chain milestone description, if used | Pinata IPFS CID per project (`metadata_cid`), proof photos on IPFS | Recorded |
| Scheduled jobs | "No scheduled jobs touch funds" | `settle-stalled-cron` calls permissionless `settle_stalled` (fails abandoned vaults); `ops-funding-cron` calls the treasury's monthly `fund_operations` | Gap G-12 |

## Not checked

- The running Portainer stack (image tags, env, how Cloudflare reaches the
  host) was not read: there was no access to it. The table above is from
  `docker-compose.yml` and `docs/deployment.md`. Drift between the compose file
  and the running stack is unverified.
