# BLKFNDR — Sprint 2 progress (Instawards SOW)

_Last updated: 2027-01-02 · sprint runs Mon 23 Nov to Fri 18 Dec 2026_

Progress against the [Sprint 2 plan](plan.md). Item numbers match the plan. The platform-wide status stays in the root [progress.md](../../progress.md).

> **Merged is not deployed.** An item is ✅ only when its expected output has been seen on testnet or on the live site, with the evidence linked. A merged PR alone is 🔶.

**Status key:** ⬜ not started · 🔧 in progress · 🔶 merged, not live · ✅ live with evidence · ⛔ blocked

---

## Summary

| Week | Dates | Items | Done | Expected output met? |
|---|---|---:|---:|---|
| 1 | 23–27 Nov | 7 | 6 | ✅ 5 of 5 met (closed 16 Dec) |
| 2 | 30 Nov–4 Dec | 7 | 5 | 🟡 3 of 4 met (read 29 Dec) |
| 3 | 7–11 Dec | 7 | 6 | 🟡 3 of 4 met; the onboarding session and builder outreach (3.7) are left (2 Jan) |
| 4 | 14–18 Dec | 5 | 0 | ⬜ |

**Deploying the rest of week 1:** [week-1-deploy.md](week-1-deploy.md).

**Week 1 in short (re-read 16 Dec):** The report-anchor registry is live on both testnet sets and 28 risk reports are anchored. All week 1 code is merged (#234, #235). The campaign is open: `/campaign` is live and the practice-USDC claim paid its first wallet on 15 Dec. Contract hashes match between this machine and the CI runner. Sponsored fees are live: D3 is decided, `SPONSOR_ENABLED=true` is set, and the first sponsored stake landed on 16 Dec at 07:35 UTC. Email works again: `EMAIL_FROM` was corrected in the stack on 16 Dec, and notification emails have sent since (last refusal 15 Dec 15:56 UTC).

**Week 2 in short (read 26 Dec):** All week 2 code is merged (#268 to #272) and deployed. Every publicly listed project (15 of 15) shows its risk report above the stake button, and all 15 reports are anchored, which makes 43 anchors in all. `stellar.toml` is online and one real wallet has signed in through SEP-10. The funnel view is live. Since then (29 Dec): the KYC pre-check has run on test submissions, three accounts have signed up, and the handover rehearsal (2.5) is done. Not met: no campaign user has staked, and the onboarding session (2.7) has no date.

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

| Measure | Baseline (24 Nov) | Latest (26 Dec) | Change |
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
| 2.1 | Risk report on the project page before the stake step; re-run on listing change | ✅ | #268, #270, #272 | Live 26 Dec on 15 of 15 publicly listed projects, for example https://blkfndr.com/projects/20. Written 22 Dec under rules version 2 with the Unsloth model: 12 medium, 3 high. Anchored 23 Dec 14:44:03–14:45:13 UTC for 0.87 XLM in total. The sha256 of all 15 served reports equals the published hash. A live re-run after a listing edit has not been observed; it is covered by `src/lib/risk/rerun-queue.test.ts` |
| 2.2 | KYC AI pre-check: document, consistency, selfie-match, duplicate | 🟡 running on test submissions; bad cases not all covered | #268, #269, #270 | 29 Dec: three runs on two test checks from new accounts. Run 1 found the wrong ID number; run 2, after the resubmission, matched name, number and birth date but still asked for attention because no expiry date was read; run 3 was a PDF, which the model does not read (`incomplete`). Migration `20261221120000_kyc_precheck` live since 21 Dec (recorded as `20261221125242`). `src/lib/kyc/precheck*.test.ts`, `fingerprint.test.ts`, `supabase/tests/policies.test.ts` (2.2 block). Still to do: unreadable, expired, wrong face and duplicate |
| 2.3 | SEP-1 `stellar.toml` | ✅ | #255, #257 | Live 2026-12-21: `https://blkfndr.com/.well-known/stellar.toml` answers 200, `text/plain`, `access-control-allow-origin: *`, Testnet passphrase, `WEB_AUTH_ENDPOINT`, `SIGNING_KEY` `GBZLEU…TIUG`; parsed by the Stellar SDK's `StellarToml.Resolver`; signing key unfunded on Testnet (Horizon 404). `scripts/header-delivery.test.mjs` |
| 2.4 | SEP-10 challenge/response for wallet linking | ✅ | #255, #257, #270 | First real wallet sign-in 16 Dec 02:46:16 UTC: `GCDNLT…ZVYQ`, linked to an account, in `sep10_used_challenges` (a challenge is recorded only after its signature is verified). Challenge checked 21 Dec with the SDK's `WebAuth.readChallengeTx`. `src/lib/sep10/*.test.ts` |
| 2.5 | Governance handover rehearsed on the reference deployment | ✅ | — | 29 Dec 09:31–09:32 UTC: handed over, a proposal carried 2 of 3 and executed, factory handed back by a second vote. Treasury `CDX4WMQODM64LIFQ3KXHHW2BYJRB4NKB477IPW7ZWP2F7NSOUVIK54N3` runs the live treasury's code. [handover-rehearsal.tsv](../../deployments/testnet-reference/handover-rehearsal.tsv) |
| 2.6 | Funnel view | ✅ | #271 | Live 26 Dec: Admin → **Funnel** (owners and platform admins): accounts made since the baseline through link wallet → claim practice USDC → stake, all or referred only, and the six baseline measures. No account has been made since the baseline, so the funnel itself is empty; the figures are in the [baseline table](#campaign-baseline). `src/lib/campaign/funnel.test.ts` |
| 2.7 | First live onboarding session | ⬜ | — | — |

| Expected output | Met? | Evidence |
|---|---|---|
| Risk Analysis visible to backers, hashes verifiable on Stellar Expert | ✅ | 15 of 15 listed projects. Project 20: report `f2b32859403dc3eebe422b882ff433e98111348eadd16719f9eebed304fa875e`, anchor tx `dff27aa0b5f338d8528f6c5e4ddb1dfa099419548f8a373a8968b012f1a055f3` |
| KYC pre-check running on test submissions | ✅ | Three runs on 29 Dec, 03:47–06:51 UTC (2.2) |
| `stellar.toml` online; SEP-10 working | ✅ | See 2.3 and 2.4 |
| First campaign users staking | ⬜ | Seven stakes since 15 Dec, all from three existing wallets, so none is counted as a campaign user |

## Week 3 — 7–11 Dec

| # | Planned work | Status | PR | Evidence |
|---|---|---|---|---|
| 3.1 | KYC reviewer screen with AI recommendation and reasons; review log | ✅ first decision logged 29 Dec 05:17 UTC: turned down, with the pre-check's advice; migration `20261222100000_kyc_review_log` applied to live 2026-12-21 (recorded as `20261221140034`) | #269, #270 | Seen live 26 Dec: the **Review log** opens and is empty. The pre-check's advice and reasons show on an opened case (from 2.2). New: a note for the review log on each case, required when approving a check the AI marked for attention or turning down one it found fine (checked on the server before the on-chain write); the case's earlier decisions; and a **Review log** section listing every decision, its reviewer, the AI advice then and whether it was followed. Decisions of 2026-12-21: reviewers and owners read it, a note when overruling, entries kept and unlinked on deletion. `src/lib/kyc/review-log.test.ts`, `supabase/tests/policies.test.ts` (3.1 block) |
| 3.2 | Attestation write for approved users | ✅ | — | 30 Dec 15:13:57 UTC, [`ad877fbe…`](https://stellar.expert/explorer/testnet/tx/ad877fbe7048f49466dbfcf39210ccefb567a686cfacc363dc54e05e66bc1ddc): check `e0ff77f1…` approved by a KYC attestor other than the applicant, with a note, against the pre-check's advice. Signed by managed attestor `GCLH73GF…BKDQ2`. `is_kyc_approved` is true for `GBKIFY…K6VB`, and the hash on Stellar equals the request's `details_hash`. The second check, `ee82c9d2…`, was approved at 15:14:07 with no wallet, so nothing is written for it until one is linked |
| 3.3 | Factory admin handed to the treasury on the live set | ✅ | — | 29 Dec 14:43:51 UTC, [`b8cf9318…`](https://stellar.expert/explorer/testnet/tx/b8cf931837e9507db9bfaedf4011a0ae183e1e3ddcf4c1ab6b68607d37835632), signed by the deployer key after the project owner confirmed the owners. `get_admin` returns `CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW`; the treasury's `get_factory` is this factory; fee, bond, voting window and fee wallet read back after it |
| 3.4 | Owner-voted proposal executed | ✅ | — | 2 Jan 2027, proposal 1: milestone voting window set to 7 days, the value it already had. Proposed by `GCU5OQ…KDZM` at 07:12:38 UTC ([`b1ed1e8c…`](https://stellar.expert/explorer/testnet/tx/b1ed1e8c4a40a1ed35d95e22bc1267f32bdeeefa5db65a5a2c77853717e5acd3)), approved by the same owner ([`8307d138…`](https://stellar.expert/explorer/testnet/tx/8307d138045f4c9839c84bece8210feb95ac165d6de57b311bc0dbea78b07089)) and by `GC64IP…U6MP` ([`1947a11e…`](https://stellar.expert/explorer/testnet/tx/1947a11e2c4d78f6704715f4d0d0851c06aac3bccecb84676d7275c4a0bc7e72)), executed at 07:24:58 ([`14686af9…`](https://stellar.expert/explorer/testnet/tx/14686af99b0b6148ced9b8e2c454d7526bda78d7bcc0920a65e251f942c8df44)). Read back after it: `get_voting_window` is 604800, `get_admin` is still the treasury, fee, bond and minimum stake unchanged, `get_proposal` is `null`. The indexer recorded the execution (`FACTORY/VOTEWIN`, ledger 6570207) 15 s after it closed; it doesn't watch the treasury, so proposals and approvals are read from Stellar |
| 3.5 | Public builder profile page | ✅ | #273 | Live 30 Dec: [a builder's profile](https://blkfndr.com/builders/GCAEK4A4UOTJ4ERREBOXZEWPCPGY3ADY3QKMDGDQEHYPUUM6EXTI7WY5) answers 200 signed out, with identity status, track record and listings. A wallet with no public listing and a malformed address answer 404. `src/lib/builder-profile.test.ts` |
| 3.6 | Indexer extended to report-anchor and KYC events | ✅ | #273 | KYC side proven 30 Dec: the `IDENTITY/ATTEST` event of 3.2 (ledger 6523995) was recorded and processed at 15:14:51 UTC, 54 s after it closed, first attempt. Anchor side proven 2 Jan 2027: the `ANCHOR/RECORDED` event for the new project 30 (ledger 6570752, [`12d1fe78…`](https://stellar.expert/explorer/testnet/tx/12d1fe78acf5c247fda45cb509605794c7bf9484d7247af2934f89c196b53c1c)) was recorded and processed at 08:10:29 UTC, 6 s after it closed, first attempt. Its hash equals the stored report's `report_hash`, recomputed from `report_json`, and the registry's `get_latest`. No migration. `src/lib/indexer-scan.test.ts`, `src/lib/registry-events.test.ts` |
| 3.7 | Second live onboarding session; builder outreach | 🔧 outreach started | — | 2 Jan 2027: first outside builder's project listed, project 30 (Farmalengke). The platform team opened it on the builder's behalf, so the vault's builder, deposit and payouts are tied to a treasury owner's wallet, not the builder's own. The sessions have no date yet |

| Expected output | Met? | Evidence |
|---|---|---|
| KYC AI Attestation live end to end | ✅ | attest tx: [`ad877fbe…`](https://stellar.expert/explorer/testnet/tx/ad877fbe7048f49466dbfcf39210ccefb567a686cfacc363dc54e05e66bc1ddc) |
| Factory governed by the treasury | ✅ | `get_admin` reading, 29 Dec: `CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW` |
| Builder profiles public | ✅ | `https://blkfndr.com/builders/<wallet>` (3.5) |
| Campaign users attested; new builder vaults opened | ⬜ | Two vaults opened since the 24 Nov baseline: project 29 (16 Dec), from wallet `GCVBWG…C25Q`, and project 30 (2 Jan 2027), opened for an outside builder from a treasury owner's wallet. One identity attested, on a test check (3.2); no campaign user yet |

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
| ~~Owner votes on the critical path~~ | ✅ Resolved 2 Jan 2027 | 2.5, 3.3, 3.4 | All three are done; the first live vote was carried on 2 Jan |
| ~~Email failing (Resend `422 Invalid from field`): 0 ever sent, 73 failed, latest 15 Dec~~ | ✅ Resolved 16 Dec | Campaign (1.4) | `EMAIL_FROM` fixed in the stack and redeployed with the sender fallback. `notifications.email_status = 'sent'` rows from 16 Dec (first live sends); no `422` since 15 Dec 15:56 UTC |
| Deployed wasm is not reproducible: every live contract was built on the host, whose hashes embed Windows paths and the user name | Open | 1.3, 1.7, audit readiness (4.3) | Deploy from the container build from now on; decide whether to redeploy the report-anchor registry from it before more anchors accumulate |
| ~~Week 2 hardening is not merged or deployed~~ | ✅ Resolved 22 Dec | 2.2, 3.1 | #270 merged and deployed 22 Dec; its migration `20261222120000_kyc_decide_logged` was already live (recorded as `20261222122748`). The first test check is tracked in the next row |
| ~~No identity check filed since the pre-check was deployed~~ | ✅ Resolved 29 Dec | 2.2, 3.1, 3.2 | Two test checks filed, one decision logged. Bad cases still to file are listed under 2.2 |
| An ID that prints no expiry date can never get "looks fine": the form requires a date and the pre-check reads its absence as "couldn't be read" | Open | 2.2, 3.1 | Decide whether such IDs are accepted, and what `verified_until` is for them |
| Onboarding sessions have no date (3 new accounts since the 24 Nov baseline, read 29 Dec) | Open | 2.7, 3.7, campaign target | Set the session date and invite users |
| Practice-USDC distributor holds 15 USDC, three claims (read 26 Dec) | Open | Campaign (1.4) | Top it up before inviting users |
| ~~Testnet rent spike held back the 15 new anchors~~ | ✅ Resolved 23 Dec | 2.1 | Fee limits added (#272); anchored on 23 Dec. The registry's storage now lasts about 57 days (read 26 Dec) |
| Week 2 audit: two low findings partly open, K-6 (ID number typed one character off) and R-5 (needs `SEP10_CLIENT_IP_HEADER` in Portainer) ([week-2-audit.md](week-2-audit.md)) | Open | 2.2, 2.4 | Set the header (not checked on 26 Dec whether it is set); K-6 rests on the model reading the document |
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
| 2026-12-18 09:49 | Second sponsored fee-bump: `contribute` of $100 on project 29 by `GCVBWG…C25Q`, fee 0.0045 XLM paid by the ops account | testnet-production | `5651c30efbcdc5ed33958b6388d364ac4484259cce64e3ec9e09dba9a974b7cf` |
| 2026-12-23 14:44–14:45 | 15 risk reports under rules version 2 anchored, one per listed project | testnet-production | First (project 29) `9e64e3bd03de8622bbf7efe9643dcf0750a567a9bd9ecc908f14a730c6804463`; last (project 9) `23c9a81a3dba2f4d469ce149011fcc63b21ef9f8fff15cb0deddf1efdc40d168`; all: `select anchor_tx from risk_reports` |
| 2026-12-29 09:31 | Handover rehearsal: reference factory to a test treasury | testnet-reference | `d2b6a7b76b14045102db78b2d7d3e6f559dbe0d3a56bb9f8afaaed5bb6d1c97f` |
| 2026-12-29 09:32 | Handover rehearsal: factory handed back by a carried proposal | testnet-reference | `6febe5d19eda6350ed494ac2c66b07824e6433b8a7f36e0bd1baaaaf1e6c413b` |
| 2026-12-29 14:43 | Live factory admin handed to the treasury (`transfer_admin`) | testnet-production | `b8cf931837e9507db9bfaedf4011a0ae183e1e3ddcf4c1ab6b68607d37835632` |
| 2026-12-30 15:13 | First attestation from a check that had an AI pre-check (3.2) | testnet-production | `ad877fbe7048f49466dbfcf39210ccefb567a686cfacc363dc54e05e66bc1ddc` |
| 2027-01-02 07:12 | First live owner vote (3.4): proposal 1 opened, `SetVotingWindow(604800)` | testnet-production | `b1ed1e8c4a40a1ed35d95e22bc1267f32bdeeefa5db65a5a2c77853717e5acd3` |
| 2027-01-02 07:12 | Proposal 1: first approval | testnet-production | `8307d138045f4c9839c84bece8210feb95ac165d6de57b311bc0dbea78b07089` |
| 2027-01-02 07:24 | Proposal 1: second approval, carried | testnet-production | `1947a11e2c4d78f6704715f4d0d0851c06aac3bccecb84676d7275c4a0bc7e72` |
| 2027-01-02 07:24 | Proposal 1 executed | testnet-production | `14686af99b0b6148ced9b8e2c454d7526bda78d7bcc0920a65e251f942c8df44` |
| 2027-01-02 08:09 | Project 30 (Farmalengke) vault opened, deposit posted | testnet-production | `b2ae62b9505bd685966a93901776d9e3edc8ccac22ddb50891a8b5062d5ad94b` |
| 2027-01-02 08:10 | Project 30's risk report anchored (medium, 65; hash `2dfc9d92…3fb4`): the first anchor the indexer recorded (3.6) | testnet-production | `12d1fe78acf5c247fda45cb509605794c7bf9484d7247af2934f89c196b53c1c` |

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
| 2026-12-26 | Week 2 re-read against the live site, the database and Stellar. 2.1, 2.4 and 2.6 ✅, joining 2.3: 4 of 7 items done, 2 of 4 outputs met. 2.2 and 3.1 are deployed but unused. 2.5 and 2.7 not started. The 15 held-back reports were anchored on 23 Dec. 338 unit tests pass. |
| 2026-12-29 | Week 3 code: public builder profile (3.5) and the indexer reading report-anchor and identity events (3.6), on `sprint-2/week-3`, not merged. Live state re-read: two test checks pending, three pre-check runs, first review-log entry, factory admin still the deployer key. The steps that need a person are in [week-3-close.md](week-3-close.md). |
| 2026-12-29 | Governance handover rehearsed on the reference set (2.5 ✅): over to a test treasury and back by owner votes. The live factory was not touched. |
| 2026-12-29 | Live factory handed to the treasury (3.3 ✅). From here the factory changes only by owner vote; no live proposal has been carried yet (3.4). |
| 2026-12-30 | Dependency audit cleared: `overrides` raise `axios` to 1.23.0 ([GHSA-6746-99mh-37fc](https://github.com/advisories/GHSA-6746-99mh-37fc)) and `es-toolkit` to 1.54.0 ([GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877)). Both arrive through the Stellar and wallet packages. |
| 2026-12-30 | #273 merged and deployed. 3.2 and 3.5 ✅; 3.6 live and recording identity events. Left in week 3: the owner vote (3.4), the onboarding session (3.7), and seeing one report anchor indexed (3.6). |
| 2027-01-01 | #275 and #276 merged and deployed. The governance cards show the full value, address or hash of an open proposal, and recheck that it is still the same proposal before the wallet opens and again before sending. `ws` raised to 8.23.4 and 7.5.16 to clear four high advisories. |
| 2027-01-01 | The vote was run again on the reference set with the test treasury and test owners, through the page's own contract code: carried and executed, the reference factory handed over and back, and an approval for a replaced proposal stopped. A later test left one carried, unexecuted proposal on the test treasury, which controls nothing. |
| 2027-01-02 | #277 merged and deployed. The governance cards and the Platform Vault card report an action as done only when its transaction succeeds; before, one that failed on Stellar was shown as a success. The governance cards also link to the transaction. |
| 2027-01-02 | First live owner vote carried and executed (3.4 ✅). |
| 2027-01-02 | Project 30 was listed; its risk report was written, anchored and indexed within 40 s of the vault opening (3.6 ✅). The project belongs to an outside builder; the platform team opened the vault for them from a treasury owner's wallet. Left in week 3: the onboarding session and builder outreach (3.7). |
