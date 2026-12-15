# Contract test map: documented operations to live entrypoints to tests

_Sprint 2 task 1 (baseline), 2026-12-15._

The Business Logic, Backend and Database Schema document names the vault
operations `lock_bond`, `stake`, `end_funding`, `open_vote`, `vote`,
`finalize_vote`, `claim` and `close`. The live contracts use other names, and
some operations happen inside another call. This table maps each one to the
entrypoint that does it and to the tests that cover it.

All tests are in `contracts/blkfndr-vault/src/test.rs` unless the test name
starts with `factory::` (`contracts/blkfndr-factory/src/test.rs`). They run in
CI on every push and pull request (`cargo test --workspace`, all 8 crates). The
end-to-end test `lifecycle_bond_stake_vote_release_forfeit_claim_close` runs
every row below in order on one vault with four uneven stakes. After each call
it checks who signed (`env.auths()`), the event the vault emitted (rule 20),
and the token balances.

| Documented operation | Live entrypoint | Who signs | Tests |
|---|---|---|---|
| `factory.create_vault` + `lock_bond` | `factory.create_vault` → `vault.initialize`. The bond and the flat fee move in the same call; no vault exists without its bond | builder (and the factory for `initialize`) | `lifecycle_…` (BOND POSTED event, vault balance), `bond_is_locked_at_creation_and_fee_is_flat`, `a_builder_who_cannot_fund_the_bond_gets_no_vault`, `initialize_requires_the_factorys_signature`, `initialize_signed_by_the_factory_and_the_builder_succeeds`, `cannot_be_initialized_twice`, `factory::deploys_a_vault_with_the_bond_already_locked`, `factory::rejects_a_bond_below_the_platform_minimum` |
| `stake` | `vault.contribute(contributor, amount)` | contributor | `lifecycle_…` (DEPOSIT CONTRIB event per stake), `contributions_are_recorded_whole_with_no_fee_deducted`, `enforces_the_five_dollar_minimum`, `rejects_contributions_after_the_deadline`, `rejects_a_deposit_that_overshoots_the_goal`, `a_deposit_needs_the_contributors_own_signature` (wrong signer refused) |
| Staking before the bond (rule 5) | refused: a vault has state only after `initialize` took the bond | — | `staking_is_refused_before_the_bond_is_locked` |
| `end_funding` | no call: the stake that reaches the goal moves the vault to Funded in the same transaction; otherwise `settle()` after the deadline (Funded if goal met, Failed if not) | anyone (`settle`) | `lifecycle_…` (VAULT FUNDED event, further stake refused), `reaching_the_goal_closes_the_raise`, `settle_before_the_deadline_reports_raising_and_changes_nothing`, `failing_to_fund_is_recorded_without_blaming_the_builder` |
| `open_vote` | `vault.open_milestone_vote(milestone_id)` | builder | `lifecycle_…` (VOTEOPEN event with the window end), `only_the_builder_opens_a_window_and_only_once`, `only_the_builders_signature_opens_a_vote` (wrong signer refused) |
| `vote` | `vault.approve_milestone(contributor, milestone_id)`; approve only, there is no reject vote | contributor | `lifecycle_…` (APPROVE event with weight and running total), `a_contributor_votes_once_per_milestone` (double vote refused), `non_contributors_have_no_vote`, `votes_are_rejected_before_the_window_opens_and_after_it_closes`, `a_milestone_that_was_not_opened_cannot_be_voted_or_finalized`, `a_vote_needs_the_contributors_own_signature` (wrong signer refused), and the weighting tests from `voting_weight_is_one_unit_per_unit_contributed` to `a_minority_of_the_money_no_longer_carries_over_capped_backers` |
| `finalize_vote` → Approved | `vault.release_milestone(milestone_id)`; pays the tranche in the same call. Callable as soon as the vote has carried, before the window ends | anyone | `lifecycle_…` (RELEASE event, builder balance), `release_is_permissionless_once_contributors_have_voted`, `finalize_and_release_calls_need_no_signature`, `a_milestone_cannot_be_released_twice`, `release_requires_at_least_three_distinct_wallets` |
| `finalize_vote` → Failed, with forfeiture | `vault.settle_lapsed_milestone(milestone_id)` after the window, if the vote did not carry. Vault → Refunding, bond forfeited to stakeholders, completion record written | anyone | `lifecycle_…` (MILESTN FAILED and BOND SLASHED events), `a_window_that_closes_below_threshold_fails_the_milestone`, `silence_never_releases_funds`, `a_lapsed_window_cannot_be_settled_early`, `a_window_that_met_threshold_cannot_be_declared_failed`, `finalize_and_release_calls_need_no_signature` |
| Abandonment (no rule in the documents) | `vault.settle_stalled()` after 90 days without builder progress; forfeits like a failed milestone | anyone | `an_abandoned_funded_vault_can_be_reclaimed_for_contributors`, `releasing_a_milestone_resets_the_stall_clock`, `an_open_vote_is_not_abandonment`, `a_carried_vote_cannot_be_stalled_out` |
| `claim` | `vault.claim_refund(contributor)`. In Refunding: stake × (unreleased + bond) / raised, rounded down, last claimant takes the dust. In Failed (unfunded): the stake back, whole | contributor | `lifecycle_…` (DEPOSIT REFUND event, exact shares with uneven stakes, claims + dust = vault balance, second claim refused), `forfeited_bond_is_distributed_pro_rata_with_the_remaining_balance`, `a_backer_claims_once`, `an_unfunded_project_returns_principal_and_the_builders_bond`, `refunds_are_unavailable_while_a_project_is_still_live`, `a_refund_needs_the_contributors_own_signature` (wrong signer refused) |
| Bond return after an unfunded raise | `vault.return_bond()` | anyone | `an_unfunded_project_returns_principal_and_the_builders_bond`, `return_bond_is_refused_once_the_bond_has_gone_back`, `return_bond_is_refused_once_the_bond_is_forfeited`, the two re-entrancy tests |
| `close` | no entrypoint. Completed: the last `release_milestone` returns the bond and writes the record. Refunding: the last `claim_refund` empties the vault. The state stays Completed or Refunding; there is no Closed state | — | `lifecycle_…` (vault balance 0, record unchanged after), `releasing_every_milestone_completes_the_project_and_returns_the_bond` |
| Completion record (rule 21) | written by the attestation registry from inside the finalize call: `release_milestone` (last one, Completed), `settle_lapsed_milestone` / `settle_stalled` (FailedWithForfeiture), `settle` / `return_bond` (FailedToFund) | — | `lifecycle_…`, `completion_writes_a_permanent_builder_record`, `forfeiture_writes_a_record_against_the_builder`, `failing_to_fund_is_recorded_without_blaming_the_builder`, `a_projects_record_is_written_once_and_never_amended`, `factory::a_deployed_vault_can_write_its_attestation` |

## Signatures

`env.mock_all_auths()` approves any signature, so the suite does not rely on it
for authorization. Each entrypoint that needs a signature has a test that
supplies exactly one wrong signer with `mock_auths` and shows the call refused,
then the right signer and shows it accepted: `contribute`, `open_milestone_vote`,
`approve_milestone`, `claim_refund`, `initialize`. The lifecycle test checks the
recorded signers of every call it makes. `release_milestone` and
`settle_lapsed_milestone` are shown to need no signature at all.

## Live behaviour that differs from the documents

These tests assert what the live contract does today, where it differs from a
documented rule. They are listed in [gaps.md](gaps.md):

- `gap_rule_7_the_builder_can_stake_in_their_own_vault`
- `gap_rule_9_a_later_milestone_can_be_opened_first`
- `gap_rule_10_two_votes_can_be_open_at_once`

## Counts

`cargo test --workspace` on 2026-12-15, in the pinned build image: vault 76,
treasury 50, operations 33, factory 20 (the deployment tests included, since
the vault wasm was built first), identity 20, attestation 16, report-anchor 16,
admin 9. All pass. Clippy with `-D warnings` is clean.

`bash scripts/contract-test-map.sh` prints, per crate, how many tests call each
public entrypoint.
