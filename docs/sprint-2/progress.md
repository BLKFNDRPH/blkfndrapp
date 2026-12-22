# BLKFNDR — Sprint 2 progress (Instawards SOW)

_Last updated: 2026-12-21 · sprint runs Mon 23 Nov to Fri 18 Dec 2026_

Progress against the [Sprint 2 plan](plan.md). Item numbers match the plan. The platform-wide status stays in the root [progress.md](../../progress.md).

> **Merged is not deployed.** An item is ✅ only when its expected output has been seen on testnet or on the live site, with the evidence linked. A merged PR alone is 🔶.

**Status key:** ⬜ not started · 🔧 in progress · 🔶 merged, not live · ✅ live with evidence · ⛔ blocked

---

## Summary

| Week | Dates | Items | Done | Expected output met? |
|---|---|---:|---:|---|
| 1 | 23–27 Nov | 7 | 6 | ✅ 5 of 5 met (closed 16 Dec) |
| 2 | 30 Nov–4 Dec | 7 | 0 | ⬜ |
| 3 | 7–11 Dec | 7 | 0 | ⬜ |
| 4 | 14–18 Dec | 5 | 0 | ⬜ |

**Deploying the rest of week 1:** [week-1-deploy.md](week-1-deploy.md).

**Week 1 in short (re-read 16 Dec):** The report-anchor registry is live on both testnet sets and 28 risk reports are anchored. All week 1 code is merged (#234, #235). The campaign is open: `/campaign` is live and the practice-USDC claim paid its first wallet on 15 Dec. Contract hashes match between this machine and the CI runner. Sponsored fees are live: D3 is decided, `SPONSOR_ENABLED=true` is set, and the first sponsored stake landed on 16 Dec at 07:35 UTC. Email works again: `EMAIL_FROM` was corrected in the stack on 16 Dec, and notification emails have sent since (last refusal 15 Dec 15:56 UTC).

---

## Snapshot at sprint start

Read on 24 Nov 2026 (about 15:55 UTC), read-only, not inferred from merges. The "21 Oct" column is the last verified reading, from the root progress.md.

| Area | 21 Oct reading | Day 1 reading |
|---|---|---|
| `main` | `d1496c6` (#220) then; `8ca2f65` (#230) on 28 Oct | `d54f61e` (#231, 20 Nov). CI green on that commit. No open PRs |
| App | Live at https://blkfndr.com | Answers 200. `/.well-known/stellar.toml` is 404, as expected before 2.3 |
| Factory admin | Deployer key, not the treasury | Unchanged: `get_admin` returns the deployer key `GDR4TPUF…`. The treasury has no open proposal |
| Operations Vault cutover | Unfinished; `get_ops_funding` returned `null` | Unchanged: `get_ops_funding` still returns `null` |
| Email | Resend refused every send (`422 Invalid from field`) | Unchanged and still failing: 0 ever sent, 47 failed, 62 skipped, 20 with no status. Latest failure 20 Nov, same `422` |
| Stellar SDK / protocol | SDK 16.3.1; RPC reported protocol 29 | RPC now reports **protocol 30** (stellar-rpc 30.0.1). App still on JS SDK 16.3.1 (17.4.0 is newest on npm); contracts on `soroban-sdk` 22.0.0. Reads through the CLI work; a deploy on protocol 30 is untested |
| Indexer | Current, nothing skipped | Current: last processed ledger 5902409 against a tip of 5902418. 189 events, none unprocessed, none in error |
| Projects | 28 on the factory | 28 (`get_project_count`), 28 in the listings table |

## Campaign baseline

Recorded once, before the campaign opens (plan item 1.5). Every campaign result is measured against this. Read from the live database on 24 Nov 2026, 15:55 UTC; no account had been created since 19 Nov, so the account figures are what they were on 23 Nov.

| Measure | Baseline (24 Nov) | Latest (21 Dec) | Change |
|---|---:|---:|---:|
| Accounts | 30 | 30 | 0 |
| Accounts with a linked wallet | 18 | 18 | 0 |
| KYC-approved accounts | 16 | 17 | +1 |
| Distinct stakers | 15 wallets (10 of them linked to an account) | 16 wallets | +1 |
| Builder vaults opened | 28, by 15 builders | 29 | +1 |
| Referred sign-ups | 0 | 0 | 0 |

How each was counted: accounts from `auth.users`; linked wallets from profiles with a wallet address; KYC-approved from distinct users with an approved request (2 more were rejected); stakers from distinct wallets in indexed `DEPOSIT/CONTRIB` events, across 16 vaults; vaults from the factory's `get_project_count`.

---

## Week 1 — 23–27 Nov

| # | Planned work | Status | PR | Evidence |
|---|---|---|---|---|
| 1.1 | Unified builder-record reader | ✅ | #234 | Read by the risk pipeline; run against the live attestation registry for all 15 builders on 27 Nov. Each report names the record it used by hash (`inputs.builderRecord`) |
| 1.2 | Risk analysis pipeline (three inputs, band and factors) | ✅ | #234 | `src/lib/risk/` (inputs, rules, model, build, pipeline), `POST /api/risk-run`, public reads at `/api/risk-reports?vault=` and `/api/risk-reports/<hash>`. `risk_reports` table applied to the live database on 27 Nov. 28 reports written on 27 Nov, rules only: 1 low, 23 medium, 4 high. The three inputs are still assumed, see blockers |
| 1.3 | Report-anchor registry written, tested, deployed on testnet | ✅ | #234 | Deployed on the reference set (`CD64QR4B…JHYC`) then on production testnet (`CAQ3KAVM…UQHF`), wasm sha256 `c4ff0e4b…`, admin the deployer key, attestor `GBT3SV7N…N6PP` (D1). Protocol 30 deploy works with `soroban-sdk` 22. `scripts/deploy-report-anchor.sh` |
| 1.4 | Campaign landing page, Freighter guide, testnet USDC claim, referral tracking | ✅ | #234 | https://blkfndr.com/campaign and `/campaign/freighter` answer 200. Migration `20261127100000_campaign_referrals.sql` applied to production on 15 Dec. First claim paid 15 Dec 15:52 UTC: 5 USDC to `GCU5OQLX…KDZM`, tx `8f17aec02c1725c0250f91d2187ce0c9475288be8cf405130db31ee0bd79ca54`. The claim before it failed `op_underfunded` (100 USDC asked, distributor short). 1 referral code, 0 referred sign-ups so far |
| 1.5 | User baseline recorded | ✅ | — | [Campaign baseline](#campaign-baseline) above |
| 1.6 | Fee-bump sponsorship with caps, allowlist, kill switch | ✅ | #234 | `POST /api/sponsor` on the ops key, wired into `use-stellar-contract.ts` with a self-pay fallback; migration `20261127110000_sponsor_usage.sql`. Off by default (`SPONSOR_ENABLED`); caps are the defaults, confirmed by D3 on 16 Dec. Migration applied to production 15 Dec; `sponsor_paused` false. `sponsor_usage` had 0 rows until sponsorship was switched on 16 Dec. First sponsored stake 16 Dec 07:35 UTC: fee-bump `b6b9ea1d5cddf37b0894a52d736bd5e20631f82ec095d7b51aa2b1fd8fb1f3c7`, fee paid by the ops account `GDOCUSX…FITV` |
| 1.7 | Reproducible build set up | ✅ | #235 | `Dockerfile.contracts` (rust 1.81.0 pinned by digest), `scripts/reproducible-build.sh --compare`, used by CI and `ci:local`; [docs/reproducible-build.md](../reproducible-build.md). The second machine is the GitHub Actions runner: CI rebuilds in the container and fails if any hash differs from `contracts/wasm-hashes.txt` (vault `279f6d77…`); both hash sets in [baseline/build-hashes.md](baseline/build-hashes.md). On 2026-12-15 a test factory and vault deployed on Testnet from this build matched on chain ([baseline/testnet-run.md](baseline/testnet-run.md)). The deployed contracts, including the report-anchor registry (`c4ff0e4b…`) and the vault (`e9009410…`), are host builds; those hashes can only be rebuilt on Windows as user `admin` |

| Expected output | Met? | Evidence |
|---|---|---|
| Report-anchor registry live on testnet | ✅ | `CAQ3KAVM2MOWVAMEZIODYUIZFLTHYLZTPFDE45JZFXEF5X7RE3EFUQHF` (production testnet); `CD64QR4B743HQX4COLPKBGO7DSQDR5QPODQ7NREEMKZ4JOZLWNJNJHYC` (reference) |
| First risk reports generated on existing listings | ✅ | 28 of 28 anchored. First: project 20, report `ab63f45d…437c`, anchor tx `f069133c73492d6763505885ec5ebca59a9d468b93ebaf83dcd333e6d224a170`; `sha256sum` of `/api/risk-reports/ab63f45d…` equals the hash, and `find` on the registry returns it |
| Onboarding path live with sponsored fees | ✅ | A top-up stake (`contribute`, vault `CDDUSOR6…AR6S`) was sponsored on 16 Dec. fee-bump tx: `b6b9ea1d5cddf37b0894a52d736bd5e20631f82ec095d7b51aa2b1fd8fb1f3c7` |
| Campaign opens | ✅ | https://blkfndr.com/campaign; first USDC claim tx `8f17aec0…ca54` (15 Dec) |
| Same wasm hashes from two machines | ✅ | Windows 11 + Docker and the GitHub Actions runner (run 49481108698) give identical hashes for all 8 contracts: [baseline/build-hashes.md](baseline/build-hashes.md) |

## Week 2 — 30 Nov–4 Dec

| # | Planned work | Status | PR | Evidence |
|---|---|---|---|---|
| 2.1 | Risk report on the project page before the stake step; re-run on listing change | 🟡 merged, not deployed | #268 | `src/components/project/RiskReport.tsx`; `src/lib/risk/view.test.ts`, `src/lib/risk/rerun-queue.test.ts`; checked locally against the 15 live listings (14 anchored reports, served bytes hash to the shown hash) |
| 2.2 | KYC AI pre-check: document, consistency, selfie-match, duplicate | 🟡 merged, not deployed; migration `20261221120000_kyc_precheck` applied to live 2026-12-21 (recorded as `20261221125242`) | #268 | `src/lib/kyc/precheck*.test.ts`, `fingerprint.test.ts`, `supabase/tests/policies.test.ts` (2.2 block); not yet run against a real model or on a test submission |
| 2.3 | SEP-1 `stellar.toml` | ✅ | #255, #257 | Live 2026-12-21: `https://blkfndr.com/.well-known/stellar.toml` answers 200, `text/plain`, `access-control-allow-origin: *`, Testnet passphrase, `WEB_AUTH_ENDPOINT`, `SIGNING_KEY` `GBZLEU…TIUG`; parsed by the Stellar SDK's `StellarToml.Resolver`; signing key unfunded on Testnet (Horizon 404). `scripts/header-delivery.test.mjs` |
| 2.4 | SEP-10 challenge/response for wallet linking | 🟡 deployed; challenge verified, wallet sign-in pending | #255, #257 | Live 2026-12-21: `GET /api/auth/sep10?account=G…` returns a challenge that the SDK's `WebAuth.readChallengeTx` accepts against the toml's `SIGNING_KEY`, Testnet passphrase and home domain `blkfndr.com`. `src/lib/sep10/*.test.ts`. Still to do: sign in with a real wallet (manual steps 3–5 in [sep10-testing.md](../sep10-testing.md)) |
| 2.5 | Governance handover rehearsed on the reference deployment | ⬜ | — | — |
| 2.6 | Funnel view | 🟡 built, not merged | — | Admin → **Funnel** (owners and platform admins): accounts made since the baseline through link wallet → claim practice USDC → stake, all or referred only, and the six baseline measures now. `src/lib/campaign/funnel.test.ts`. No migration. On 21 Dec live had no account made since the baseline, so the funnel itself is empty; the baseline table reads 30 accounts, 18 linked, 17 KYC-approved, 16 staker wallets, 29 vaults, 0 referred |
| 2.7 | First live onboarding session | ⬜ | — | — |

| Expected output | Met? | Evidence |
|---|---|---|
| Risk Analysis visible to backers, hashes verifiable on Stellar Expert | ⬜ | — |
| KYC pre-check running on test submissions | ⬜ | — |
| `stellar.toml` online; SEP-10 working | 🟡 toml online; SEP-10 challenge verified, wallet sign-in not yet | See 2.3 and 2.4 |
| First campaign users staking | ⬜ | stake tx: — |

## Week 3 — 7–11 Dec

| # | Planned work | Status | PR | Evidence |
|---|---|---|---|---|
| 3.1 | KYC reviewer screen with AI recommendation and reasons; review log | 🟡 merged (#269), not deployed; migration `20261222100000_kyc_review_log` applied to live 2026-12-21 (recorded as `20261221140034`) | — | The pre-check's advice and reasons show on an opened case (from 2.2). New: a note for the review log on each case, required when approving a check the AI marked for attention or turning down one it found fine (checked on the server before the on-chain write); the case's earlier decisions; and a **Review log** section listing every decision, its reviewer, the AI advice then and whether it was followed. Decisions of 2026-12-21: reviewers and owners read it, a note when overruling, entries kept and unlinked on deletion. `src/lib/kyc/review-log.test.ts`, `supabase/tests/policies.test.ts` (3.1 block) |
| 3.2 | Attestation write for approved users | ⬜ | — | — |
| 3.3 | Factory admin handed to the treasury on the live set | ⬜ | — | — |
| 3.4 | Owner-voted proposal executed | ⬜ | — | — |
| 3.5 | Public builder profile page | ⬜ | — | — |
| 3.6 | Indexer extended to report-anchor and KYC events | ⬜ | — | — |
| 3.7 | Second live onboarding session; builder outreach | ⬜ | — | — |

| Expected output | Met? | Evidence |
|---|---|---|
| KYC AI Attestation live end to end | ⬜ | attest tx: — |
| Factory governed by the treasury | ⬜ | `get_admin` reading: — |
| Builder profiles public | ⬜ | URL: — |
| Campaign users attested; new builder vaults opened | ⬜ | — |

## Week 4 — 14–18 Dec

| # | Planned work | Status | PR | Evidence |
|---|---|---|---|---|
| 4.1 | Negative-path testing across all deliverables | ⬜ | — | — |
| 4.2 | Security QA gate and dependency scans; fixes | ⬜ | — | — |
| 4.3 | Audit-Readiness Pack | ⬜ | — | — |
| 4.4 | Campaign close-out: evidence sheet, funnel report, user survey | ⬜ | — | — |
| 4.5 | Documentation, architecture diagram, public demo video, final evidence index | ⬜ | — | — |

| Expected output | Met? | Evidence |
|---|---|---|
| All acceptance criteria demonstrated | ⬜ | — |
| Audit-Readiness Pack and campaign results report published | ⬜ | — |
| Documentation and demo complete | ⬜ | — |

---

## Decisions

Open decisions from the plan. Record the answer, who gave it and the date.

| # | Decision | Needed by | Answer | Decided |
|---|---|---|---|---|
| D1 | Which key signs report anchors: managed attestor key or ops key | Day 1 | A dedicated attestor key, not the ops key | 2026-11-25, project owner |
| D2 | Selfie-match engine; selfies stored or discarded | End of week 1 | The Unsloth vision model already used for listings, as a hint only (a reviewer still compares faces). Selfies are stored in the private `kyc-documents` bucket and deleted with the ID once a reviewer decides. Duplicates use a keyed HMAC fingerprint of the ID number, kept after the decision. The pre-check runs on Testnet and is shown to reviewers only | 2026-12-21, project owner |
| D3 | Fee sponsorship: daily cap per account, total budget | Before 1.6 ships | 20 sponsored transactions per account per UTC day and 10 XLM total fees per UTC day (the defaults), and at most 1 XLM per fee-bump (`SPONSOR_MAX_FEE_STROOPS=10000000`; the 0.1 XLM default refused real stakes, which bid 0.13–0.82 XLM) | 2026-12-16, project owner; per-fee-bump limit raised the same day |
| D4 | Owner signing dates in weeks 2 and 3 | End of week 1 | _open_ | — |
| D5 | Risk band on-chain, or only the report hash | Day 1 | The report hash only; the band stays in the off-chain report | 2026-11-25, project owner |

## Blockers and risks

| Item | State | Affects | Next step |
|---|---|---|---|
| Week 1 scope read from a partial copy of the SOW | Open | Week 1 | Check against the full SOW page 8. The risk pipeline's "three inputs" are not named in the repo; the schema assumes listing, builder record and vault terms |
| Local checkout 335 commits behind `origin/main` (20 Nov) | Closed 24 Nov | Day 1 | Local `main` fast-forwarded to `d54f61e`; dependencies reinstalled from the lockfile (zod 3 was installed against a zod 4 lockfile) |
| Day 1 ran a day late | Closed 16 Dec | Week 1 | All seven items done; 1.6 closed 16 Dec with the first sponsored stake |
| Owner votes on the critical path | Open | 2.5, 3.3, 3.4 | Book dates (D4) |
| ~~Email failing (Resend `422 Invalid from field`): 0 ever sent, 73 failed, latest 15 Dec~~ | ✅ Resolved 16 Dec | Campaign (1.4) | `EMAIL_FROM` fixed in the stack and redeployed with the sender fallback. `notifications.email_status = 'sent'` rows from 16 Dec (first live sends); no `422` since 15 Dec 15:56 UTC |
| Deployed wasm is not reproducible: every live contract was built on the host, whose hashes embed Windows paths and the user name | Open | 1.3, 1.7, audit readiness (4.3) | Deploy from the container build from now on; decide whether to redeploy the report-anchor registry from it before more anchors accumulate |
| Week 2 hardening is not merged or deployed; its migration `20261222120000_kyc_decide_logged` is on the live database (22 Dec, recorded as `20261222122748`) | Open | 2.2, 3.1 | Merge `sprint-2/week-2-hardening`, set the Portainer variables, deploy, file one test check from a new account |
| Week 2 audit: two low findings partly open, K-6 (ID number typed one character off) and R-5 (needs `SEP10_CLIENT_IP_HEADER` in Portainer) ([week-2-audit.md](week-2-audit.md)) | Open | 2.2, 2.4 | Set the header; K-6 rests on the model reading the document |
| Testnet moved to protocol 30; app on JS SDK 16.3.1, contracts on `soroban-sdk` 22 | Open | 1.3 and any deploy | Test a deploy on the reference set first; decide whether to move to JS SDK 17 |

## On-chain log

One row per transaction that counts as evidence: deploys, anchors, sponsored fee-bumps, attestations, governance votes.

| Date (UTC) | What | Network / deployment | Transaction or address |
|---|---|---|---|
| 2026-11-26 | Report-anchor registry deployed, attestor added | testnet-reference | `CD64QR4B743HQX4COLPKBGO7DSQDR5QPODQ7NREEMKZ4JOZLWNJNJHYC`; add_attestor tx `19b425d8…1e31` |
| 2026-11-26 | Report-anchor registry deployed, attestor added | testnet-production | `CAQ3KAVM2MOWVAMEZIODYUIZFLTHYLZTPFDE45JZFXEF5X7RE3EFUQHF`; txs `4cde64a3…c63d`, `c2a3c5ea…82a3` |
| 2026-11-26 17:56 | First risk report anchored (project 20, seq 0) | testnet-production | `f069133c73492d6763505885ec5ebca59a9d468b93ebaf83dcd333e6d224a170` |
| 2026-11-26 17:56–17:59 | 27 more risk reports anchored | testnet-production | `select anchor_tx from risk_reports` |
| 2026-12-16 07:35 | First sponsored fee-bump: a top-up stake (`contribute`) whose fee the ops account paid (bid 0.244 XLM, charged 0.071 XLM) | testnet-production | `b6b9ea1d5cddf37b0894a52d736bd5e20631f82ec095d7b51aa2b1fd8fb1f3c7` (inner `4952458d…1244`) |

## Update log

| Date | Update |
|---|---|
| 2026-11-20 | Document prepared. Nothing started. |
| 2026-11-25 | D1 (dedicated attestor key) and D5 (hash only) decided. Report-anchor contract written with 16 tests, added to the workspace and `build-contracts.sh`; not deployed. |
| 2026-11-27 | Week 1 close: risk pipeline built, report-anchor registry deployed on both testnet sets, 28 reports stored and anchored. Campaign (1.4) and fee sponsorship (1.6) built and tested locally, not live. `risk_reports` migration applied to the live database through the Supabase connector, so its recorded version is the apply time, not `20261127120000`. |
| 2026-12-16 | Week 1 re-read against live state. 1.4 ✅ (campaign open, first USDC claim paid 15 Dec). Two-machine hashes ✅. 1.6 🔶: live but off until D3. Email sender fallback added. |
| 2026-12-16 | Email blocker resolved: `EMAIL_FROM` fixed in the stack, notification emails sending (4 sent by 02:46 UTC, no failures since 15 Dec). |
| 2026-12-16 | D3 decided: sponsorship uses the built-in defaults (20 per account per day, 10 XLM daily budget, 0.1 XLM max per fee-bump). 1.6 waits only on `SPONSOR_ENABLED=true` and a recorded fee-bump. |
| 2026-12-16 | Sponsorship switched on; the first test stake was not sponsored (`sponsor_usage` empty). Recent stakes cost 0.13–0.82 XLM, above the 0.1 XLM per-fee-bump default, so D3 now allows up to 1 XLM per fee-bump (`SPONSOR_MAX_FEE_STROOPS=10000000`). The 10 XLM daily budget is unchanged, so it covers fewer stakes per day. |
| 2026-12-16 | Week 1 closed: a top-up stake was sponsored at 07:35 UTC (fee-bump `b6b9ea1d…f3c7`, ops account paid). 1.6 ✅, all five week 1 outputs met. |
| 2026-12-16 | AI moved from Ollama to Unsloth (project owner). The listing review and the risk model findings now call an Unsloth server through its OpenAI-compatible `/v1/chat/completions` (`src/lib/ai/unsloth.ts`). The stack variables are now `UNSLOTH_BASE_URL`, `UNSLOTH_API_KEY` and `UNSLOTH_MODEL`; the `OLLAMA_*` ones are no longer read. Not yet run against a live Unsloth server. |
| 2026-11-24 | Day 1 checklist run. Checkout synced, CI green. Live state re-read and campaign baseline recorded (1.5). Builder-record reader and risk report schema written with tests, and the report-anchor interface drafted, on local branch `sprint-2/day-1` (uncommitted). |
| 2026-12-22 | Week 2 security audit ([week-2-audit.md](week-2-audit.md)): nothing critical. One release blocker found and fixed: a first identity check could not be filed (missing insert grant on `selfie_path`). Also fixed: re-deciding a decided check, AI advice not tied to the documents it read, a check pointing at another account's file, direct uploads to the identity bucket, the dead link on a recovered anchor, unclamped listing category. Migration `20261222110000_kyc_audit_fixes` applied to live the same day (recorded as `20261222020605`) and checked: applicants can insert `selfie_path` and still cannot read it, both path constraints valid, `kyc_prechecks.subject` present, no policy left on the identity bucket. Local CI passes, database tests 77/77. |
| 2026-12-22 | Week 2 hardening on `sprint-2/week-2-hardening`: the audit's remaining findings. Risk pipeline scores only public listings, asks the model only on a change, caps reports per day, and model findings can no longer lower a score (`RULES_VERSION` 2). Decision and review-log entry are one database step, the log is append-only in the database, and a decision is tied to the version the reviewer saw. Resubmissions and pre-checks are limited. SEP-10 needs a weighted signer. `risk-run-cron` added to the stack. Migration `20261222120000_kyc_decide_logged` applied to live the same day (recorded as `20261222122748`). |
| 2026-12-22 | Testnet storage rent rose to about 274 times its target price, and one report anchor was quoted at about 20,500 XLM, so the 15 reports written under rules version 2 are not anchored. Fee limits added on `sprint-2/fee-limits`: `RISK_MAX_ANCHOR_FEE_XLM` (1 an anchor) and `KEEP_ALIVE_MAX_FEE_XLM` (50 a keep-alive run). The keeper now covers the report-anchor registry, whose storage had 4 days left. |
