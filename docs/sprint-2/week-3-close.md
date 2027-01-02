# Sprint 2 week 3: deploying and closing it out

_Written 2026-12-29. What is left after the code for 3.5 and 3.6, in the order to do it. Each step says who can do it and what to record in [progress.md](progress.md)._

## 1. Deploy 3.5 and 3.6 first: done 2026-12-30

Who: whoever deploys the stack. No migration and no new variable: `BLKFNDR_REPORT_ANCHOR_CONTRACT_ID` and the identity registry's id are already set.

Deploy before step 2. The indexer reads registry events from its cursor on, so an attestation written before the deploy is never indexed, and the builder's profile then shows "Identity verified" without a date.

Check:

- `https://blkfndr.com/builders/GCAEK4A4UOTJ4ERREBOXZEWPCPGY3ADY3QKMDGDQEHYPUUM6EXTI7WY5` answers 200 without signing in.
- Admin → Health: the indexer's last pass is under two minutes old and nothing is unprocessed.

## 2. Approve a test check (3.2): done 2026-12-30

Attested in [`ad877fbe…`](https://stellar.expert/explorer/testnet/tx/ad877fbe7048f49466dbfcf39210ccefb567a686cfacc363dc54e05e66bc1ddc), indexed 54 seconds later. The steps below are kept for the next check.

Who: a KYC attestor (a `kyc_manager`), from an account that did not file the check. Owners hold no managed attestor key, so they can't write the attestation this way.

Two checks are pending. Use `e0ff77f1…`: it has a wallet linked (`GBKIFY…K6VB`). The other, `ee82c9d2…`, has no wallet, so approving it writes nothing on-chain until the applicant attaches one.

1. Admin → identity panel, open the case. The pre-check says "needs attention": the expiry date couldn't be read. Compare the faces and the expiry by eye.
2. If it holds up, write a note (required, because approving goes against the advice) and approve.
3. Record: the attest transaction, from the identity registry `CAILTHEY…DHQ3` on Stellar Expert, and the review-log entry.
4. Confirm the read side:

```sql
select topic2, ledger_closed_at, payload->>0 as wallet, processed_at
from contract_events where topic1 = 'IDENTITY' order by ledger desc limit 5;
```

One `ATTEST` row for the wallet, with `processed_at` set, closes 3.2 and shows 3.6 working.

## 3. Rehearse the handover (2.5): done 2026-12-29

Run on the reference set with a test treasury, `CDX4WMQO…K54N3`, deployed from the live treasury's exact code (wasm `3dc2b67d…8886`), with three test owners. Every step and transaction: [handover-rehearsal.tsv](../../deployments/testnet-reference/handover-rehearsal.tsv).

- The reference factory was handed over, and the old admin could no longer change it.
- One approval of three was not enough to execute (`ThresholdNotMet`); two were.
- A `TransferAdmin` proposal with two approvals handed the factory back.

Worth knowing for the live run: a simulated call by the old admin still *looks* successful, because simulation doesn't check signatures. Only `get_admin`, or a call actually sent, shows who is in charge.

## 4. Hand over the live factory (3.3): done 2026-12-29

Signed with the deployer key at 14:43:51 UTC, after the project owner confirmed the owners: [`b8cf9318…`](https://stellar.expert/explorer/testnet/tx/b8cf931837e9507db9bfaedf4011a0ae183e1e3ddcf4c1ab6b68607d37835632). `get_admin` returns the treasury `CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW`.

The fee, bond, minimum stake, voting window, vault code, fee wallet and identity registry can now be changed only by an owner vote. The only way back is a `TransferAdmin` proposal carried by 2 of the 3 owners.

It covers the factory only. The identity, attestation and report-anchor registries keep the deployer key as admin: the treasury contract can only call the factory.

## 5. Carry one owner proposal (3.4): done 2027-01-02

Proposal 1 set the milestone voting window to 7 days, the value it already had: proposed in [`b1ed1e8c…`](https://stellar.expert/explorer/testnet/tx/b1ed1e8c4a40a1ed35d95e22bc1267f32bdeeefa5db65a5a2c77853717e5acd3), approved by two of the three owners ([`8307d138…`](https://stellar.expert/explorer/testnet/tx/8307d138045f4c9839c84bece8210feb95ac165d6de57b311bc0dbea78b07089), [`1947a11e…`](https://stellar.expert/explorer/testnet/tx/1947a11e2c4d78f6704715f4d0d0851c06aac3bccecb84676d7275c4a0bc7e72)) and executed in [`14686af9…`](https://stellar.expert/explorer/testnet/tx/14686af99b0b6148ced9b8e2c454d7526bda78d7bcc0920a65e251f942c8df44). The steps below are kept for the next vote.

Who: two of the three owners, in Admin → governance, each from their own wallet.

1. One owner proposes a change that is safe to make, for example setting the milestone voting window to the value it already has: enter `7` days.
2. Check the value the **Proposals** card shows, then two owners approve before the vote closes. Proposing is not an approval: the owner who proposed still has to approve.
3. Anyone executes it.

Record: the propose, approve and execute transactions. The card links to each one on Stellar Expert once it succeeds.

## 6. Onboarding session and builder outreach (3.7)

Who: the project owner. Set a date, and top up the practice-USDC distributor first: it held three claims' worth on 26 Dec. Record: new accounts, attested users and vaults opened since 24 Nov.
