# Gaps between the live contracts and the documented rules

_Sprint 2 task 1 (baseline), 2026-12-15. Nothing here was changed: this task
records gaps and leaves live behaviour as it is._

**Compared against.** The deployed code, not just `main`. The live vault
(`e9009410…`) and factory (`eb20ce0f…`) are the Windows host builds of the
contract source last changed on 2026-10-06 (vault `5df0bb7`, factory
`ebc2c1e`), deployed in the registry redeploy that day
(`docs/smart-contracts.md`). The contract source on `main` at `4d34493` is the
same, so reading `main` describes what runs on Testnet. The only way to prove
this from source today is a Windows host build (G-01).

**Documents.** Business Logic, Backend and Database Schema, rules 1 to 21 and
the state tables. The TRD was not available to this task.

**Severity.** *High*: the documented guarantee does not hold, or cannot be
verified. *Medium*: it holds differently, and a later task or the documents
must decide. *Low*: naming or bookkeeping.

## Issue list

Each gap is also filed as a GitHub issue (#236 to #254), linked from its ID.

| ID | Rule | Severity | Documented | Live | Evidence |
|---|---|---|---|---|---|
| G-01 ([#236](https://github.com/BLKFNDRPH/blkfndrapp/issues/236)) | Verifiability (TRD); schema `vault.code_hash` | High | Anyone can match a deployed vault's and the factory's code hash with the source build | The live factory and every live vault run Windows host builds. Their hashes embed a Windows cargo path and user name, so no other machine reproduces them. The container build of the same source gives other hashes | [verify-code.md](verify-code.md), live table; `docs/reproducible-build.md` |
| G-02 ([#237](https://github.com/BLKFNDRPH/blkfndrapp/issues/237)) | 3 | High | No vault or factory function accepts authority from a platform or admin address | Vaults: none, and they hold no admin. **Factory**: `get_admin` is the deployer key `GDR4TPUF…KS6F`. It can call `update_wasm_hash` (what code the *next* vaults run), `update_fee_wallet`, `update_platform_fee`, `update_bond_percentage`, `update_identity_registry`, `update_voting_window`, `update_min_contribution` and `transfer_admin`. None reaches an existing vault or its funds. Every factory setting is read at `create_vault` and copied into the vault, so existing vaults keep their terms. Identity, attestation, admin, report-anchor and treasury contracts also have admin or owner roles | `contracts/blkfndr-factory/src/lib.rs` 331–440; live `get_admin` read 2026-12-15. The handover to the treasury is a later task |
| G-03 ([#238](https://github.com/BLKFNDRPH/blkfndrapp/issues/238)) | 2, 13 | Medium | The voting window is fixed per vault at creation | Holds per vault (the vault copies `voting_window_secs` at `initialize`). The value comes from the factory, and the factory admin can change it for future vaults (G-02). The builder cannot choose it | factory `update_voting_window`; vault `initialize` |
| G-04 ([#239](https://github.com/BLKFNDRPH/blkfndrapp/issues/239)) | 2, 13 | Medium | Quorum and approval threshold are per-vault parameters, measured against *participating* weight; approve and reject votes | No quorum or threshold parameter. The rule is fixed in code: approve weight > 50 % of the **total** capped weight (abstaining counts against), each wallet capped at 20 % of the raise, ≥ 3 approving wallets (or every contributor if fewer), and approvers holding > 50 % of the money. There is no reject vote: silence and rejection are the same | vault `carried`, `threshold_met`, `required_wallets`, `stake_majority`; tests `a_majority_contributor_cannot_release_alone` … |
| G-05 ([#240](https://github.com/BLKFNDRPH/blkfndrapp/issues/240)) | 11 | Medium | Voting weight equals recorded stake | Weight is the stake capped at 20 % of the raise (`effective_weight`). The money-majority check uses the uncapped stake | `lifecycle_…` asserts the capped weights |
| G-06 ([#241](https://github.com/BLKFNDRPH/blkfndrapp/issues/241)) | 13, 15 | Medium | Anyone finalizes after the window ends; Approved pays in the finalize call | Approval: `release_milestone` can be called by anyone **as soon as** the vote has carried, before the window ends, and pays the tranche in that call. Failure: `settle_lapsed_milestone` only after the window. If nobody calls `release_milestone`, a carried vote stays releasable indefinitely (and blocks `settle_stalled`) | tests `release_is_permissionless_once_contributors_have_voted`, `a_window_that_met_threshold_cannot_be_declared_failed`, `a_carried_vote_cannot_be_stalled_out` |
| G-07 ([#242](https://github.com/BLKFNDRPH/blkfndrapp/issues/242)) | 7 | Medium | The builder cannot stake in their own vault | Accepted. The builder's stake also carries a vote | test `gap_rule_7_the_builder_can_stake_in_their_own_vault` |
| G-08 ([#243](https://github.com/BLKFNDRPH/blkfndrapp/issues/243)) | 9 | Medium | The builder opens a vote for the next Pending milestone only; strictly in order | Any unreleased, unfailed milestone can be opened, in any order. A later milestone can be released before an earlier one | test `gap_rule_9_a_later_milestone_can_be_opened_first` |
| G-09 ([#244](https://github.com/BLKFNDRPH/blkfndrapp/issues/244)) | 10 | Medium | Only one vote open per vault at a time | Several milestone votes can be open at once | test `gap_rule_10_two_votes_can_be_open_at_once` |
| G-10 ([#245](https://github.com/BLKFNDRPH/blkfndrapp/issues/245)) | 8 | Low | Tranches are basis-point shares of total stake summing to 10,000; amounts round down; last tranche pays the remainder | Tranches are absolute amounts fixed at creation that must sum exactly to the goal. Funding cannot exceed the goal, so a Funded vault holds exactly the goal and no rounding arises | vault `initialize`, `contribute` (`GoalAlreadyReached`) |
| G-11 ([#246](https://github.com/BLKFNDRPH/blkfndrapp/issues/246)) | States table; 5, 6 | Low | Created → Funding (bond locked) → Active (builder ends funding, stake > 0) | No Created state: the bond is locked inside `create_vault`, so a vault starts in Raising. Funding ends automatically: Funded when a stake reaches the goal, or at the deadline (Funded if the goal is met, Failed otherwise). The builder has no `end_funding`, and a raise below the goal never becomes Active | test `staking_is_refused_before_the_bond_is_locked`, `reaching_the_goal_closes_the_raise` |
| G-12 ([#247](https://github.com/BLKFNDRPH/blkfndrapp/issues/247)) | 16, 17; states table | Low | A failed milestone moves the vault to Failed, then claims | It moves to **Refunding**. Failed means a raise that missed its goal (principal back, bond returned to the builder with `return_bond`). Live also has `settle_stalled`: after 90 days without builder progress anyone can fail the vault and forfeit the bond. Neither the Refunding state nor the stall rule is in the documents | vault `VaultState`, `settle_stalled` |
| G-13 ([#248](https://github.com/BLKFNDRPH/blkfndrapp/issues/248)) | 18, 19 | Low | `close` by anyone writes the completion record; Closed state | No `close` entrypoint and no Closed state. The record is written by the finalize call (last `release_milestone` → Completed; `settle_lapsed_milestone` / `settle_stalled` → FailedWithForfeiture; `settle` / `return_bond` → FailedToFund). After a failure, the last claimant sweeps the rounding dust and the vault ends at 0 | test `lifecycle_…` (close section) |
| G-14 ([#249](https://github.com/BLKFNDRPH/blkfndrapp/issues/249)) | 18 | Low | On the last approval, someone calls close and the bond returns | The bond returns to the builder inside the last `release_milestone` | `releasing_every_milestone_completes_the_project_and_returns_the_bond` |
| G-15 ([#250](https://github.com/BLKFNDRPH/blkfndrapp/issues/250)) | 21; schema `completion_record` | Low | Fields: outcome Completed/Failed, milestones approved, total released, bond outcome, closed ledger | The attestation record has: builder, project id, outcome (Completed, FailedWithForfeiture, FailedToFund), total raised, bond posted, milestones total and approved, `closed_at` (a timestamp). No total-released or bond-outcome field (derivable from the outcome). Written once; later calls are no-ops | `contracts/blkfndr-attestation/src/lib.rs`; test `a_projects_record_is_written_once_and_never_amended` |
| G-16 ([#251](https://github.com/BLKFNDRPH/blkfndrapp/issues/251)) | 6 | Low | Stakes can be added only in Funding | Holds, plus: a minimum contribution (5 units, from the factory) and no stake that would overshoot the goal | `enforces_the_five_dollar_minimum`, `rejects_a_deposit_that_overshoots_the_goal` |
| G-17 ([#252](https://github.com/BLKFNDRPH/blkfndrapp/issues/252)) | Fees (PRD) | Low | Not in the rules | A flat platform fee (1 unit) goes from the builder to the fee wallet inside `create_vault`. Stakes are never charged | `bond_is_locked_at_creation_and_fee_is_flat` |
| G-18 ([#253](https://github.com/BLKFNDRPH/blkfndrapp/issues/253)) | Background work | Low | "No scheduled jobs touch funds" | `settle-stalled-cron` calls `settle_stalled` daily (fails abandoned vaults; moves no funds itself, claims are pulled). `ops-funding-cron` calls the treasury's monthly `fund_operations`, which moves a set share of the treasury's unreserved balance (fee income) to the Operations Vault, never vault funds | `docker-compose.yml` |
| G-19 ([#254](https://github.com/BLKFNDRPH/blkfndrapp/issues/254)) | Hosting | Low | — | Unverified: the running Portainer stack was not read (no access). The compose file pins the cron image by tag (`curlimages/curl:8.11.1`), not by digest; the app image is built in the stack | `docker-compose.yml` |

## Rules that hold

| Rule | Live | Evidence |
|---|---|---|
| 1 | One vault per project, deployed by the factory; it holds the stakes and the bond | `factory::each_vault_gets_its_own_address_and_project_id`, `bond_is_locked_at_creation_and_fee_is_flat` |
| 4 | Every state-changing call needs the caller's own authorization; release, lapse, stall, settle and bond return are permissionless | the signature tests in [test-map.md](test-map.md), `finalize_and_release_calls_need_no_signature` |
| 5 | No stake without the bond | `staking_is_refused_before_the_bond_is_locked` |
| 6 | No withdrawal while Funded or Active | `refunds_are_unavailable_while_a_project_is_still_live` |
| 12 | One vote per stakeholder per milestone; it cannot be changed | `a_contributor_votes_once_per_milestone`, `lifecycle_…` |
| 14 | Running totals, no loop over stakeholders (the 4 largest balances are tracked for the cap) | vault `approve_milestone`, `track_largest` |
| 16 | A failed milestone forfeits the whole bond in the finalize call | `lifecycle_…`, `forfeited_bond_is_distributed_pro_rata_with_the_remaining_balance` |
| 17 | Pull-based claims, once each, pro-rata share of unreleased stakes plus the bond | `lifecycle_…` (uneven stakes, exact shares, dust to the last claimant, vault ends at 0) |
| 20 | Funds leave only as a tranche, a bond return, a forfeiture share or a refund, and each emits an event (`MILESTN RELEASE`, `BOND RETURNED`, `DEPOSIT REFUND`; `BOND SLASHED` when forfeited) | `lifecycle_…` asserts each event |
| 21 | The completion record is written once | `a_projects_record_is_written_once_and_never_amended` |
| — | Release profile has `overflow-checks = true`; arithmetic uses `checked_*` | `Cargo.toml` |
