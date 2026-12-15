# Testnet lifecycle run

_Sprint 2 task 1 (baseline)._

**Status: not run yet.** The run needs the Commander's go-ahead for Testnet
transactions. This page is filled from `deployments/testnet-baseline/` when it
has run.

## What the run does

`scripts/baseline-lifecycle.sh` (after `bash scripts/reproducible-build.sh`):

1. Checks that the wasm about to be deployed equals `contracts/wasm-hashes.txt`.
2. Creates Testnet-only Stellar CLI identities `bl-deployer`, `bl-issuer`,
   `bl-builder`, `bl-s1` … `bl-s4` and `bl-anyone`, funded by Friendbot. Their
   keys stay in the CLI's config folder on the machine that ran it
   (`~/.config/stellar`), outside the repository. Only public addresses are
   recorded. CI holds no key and makes no network calls.
3. Issues a test asset `BLUSD` from `bl-issuer` and wraps it as a Stellar Asset
   Contract (not a custom token), with trustlines for each account.
4. Deploys a separate test set from the container build: identity registry,
   attestation registry and factory. The factory's constructor takes a 300 s
   voting window (`voting_window_secs`, an existing parameter); no contract
   function is added and no test-only wasm is built. The set is used from the
   CLI only; blkfndr.com's contract ids and environment are untouched.
5. Runs one vault (goal 300, three tranches of 100, bond 15, four uneven
   stakes of 97, 61, 59 and 83):

| # | Step | Documented operation |
|---|---|---|
| 1 | `create_vault`: the vault is deployed, the bond locked and the fee paid in one transaction | create + lock_bond |
| 2–5 | four `contribute` calls; the fourth reaches the goal | stake |
| — | state check: Funded | end_funding |
| 6 | `open_milestone_vote` 1, by the builder | open_vote |
| 7–9 | three `approve_milestone` 1 | vote |
| 10 | `release_milestone` 1 by `bl-anyone`; 100 to the builder | finalize Approved |
| 11 | `open_milestone_vote` 2 | open_vote |
| 12 | one `approve_milestone` 2 (short of the bar) | vote |
| 13 | after the window, `settle_lapsed_milestone` 2 by `bl-anyone`; bond forfeited; completion record FailedWithForfeiture | finalize Failed, forfeiture, completion record |
| 14–17 | four `claim_refund`; the last one empties the vault | claim, close |

6. Fetches the test factory's code, the vault wasm it stores and the vault
   instance's code, and compares each with `contracts/wasm-hashes.txt`
   (`verify.txt`).

Each row of `transactions.tsv` keeps the UTC time, step, transaction hash,
ledger and result, so the run stays readable after a Testnet reset removes the
explorer pages.
