# Sprint 2, week 2: security audit

**Date:** 22 Dec 2026. **Scope:** everything week 2 added, plus item 3.1 built on top of it: the risk report on the project page and its re-runs (2.1), the KYC AI pre-check (2.2), `stellar.toml` and the SEP-10 wallet sign-in (2.3, 2.4), the funnel view (2.6), and the KYC review log (3.1).

**How:** the dependency gate, a secrets search over the week's diffs, the Supabase security advisors and grants on the live database, and two independent code reviews (one of the KYC work, one of the rest). Each finding below was then checked against the code, and the fixed ones have a test.

## Result

Nothing critical. No way around an access check, no script injection, no leaked secret.

One finding blocks release: **K-1**. With the week 2 code deployed, nobody could file a first identity check. It is fixed in `20261222110000_kyc_audit_fixes.sql`, which has to be on the live database before the week 2 code is deployed.

| | Found | Fixed | Open |
|---|---|---|---|
| High | 1 | 1 | 0 |
| Medium | 6 | 6 | 0 |
| Low | 11 | 9 | 2 (both partly fixed: K-6, R-5) |

The first pass (PR #269) fixed K-1, K-2, K-3, K-5, K-9, R-6 and R-8. The rest were fixed the same day on `sprint-2/week-2-hardening`. The first version of this table counted 12 low findings; there are 11.

## KYC pre-check and review log

| # | Severity | Finding | State |
|---|---|---|---|
| K-1 | High | A first identity check is refused. The check is inserted with `selfie_path`, but the column was granted for update only. Resubmissions worked, and only those were tested. | **Fixed.** Insert grant added; `policies.test.ts` now files a first check with a selfie as an applicant. |
| K-2 | Medium | A reviewer could avoid the note required to overrule the AI: turn the check down (which agrees with "needs attention"), then approve it, by which time there is no advice to overrule. Decisions were accepted on checks already decided. | **Fixed.** A decision on the documents is accepted only on a check under review (`DECIDABLE_FROM` in `src/lib/kyc/review-log.ts`), enforced in the update itself. Recording on-chain needs an approval; a revoke needs a decided check. |
| K-3 | Medium | The applicant could make the AI's advice disappear (any change to their row, even attaching a wallet, made it look out of date), or change documents while the model was working so that advice about the first set was shown on the second. | **Fixed.** A pre-check stores a hash of the paths and details it read (`kyc_prechecks.subject`). It is re-read before the result is stored, and advice is shown only while the check still matches. The reviewer is told when the newest pre-check is of something else. |
| K-4 | Medium | A decision is not tied to the version the reviewer looked at. If the applicant resubmits between the reviewer opening the case and clicking, the newer version is decided. | **Fixed.** The reviewer's screen sends the version it showed. A decision or an attestation on any other version is refused before anything is written or signed. Tested. |
| K-5 | Medium-low | A check could point at another account's file. The server checked only a prefix, which `<me>/../<them>/…` passed, and an applicant can write the path columns directly through the API. The file would go to the model, be shown to a reviewer, and be kept from deletion. The attacker had to know the exact file name and never saw the file. | **Fixed.** Table constraints hold both paths to the names the upload route gives, under the applicant's own id. Same rule in the server (`ownKycPath`). Nine refused cases tested. |
| K-6 | Low | The duplicate check uses the ID number as typed, from any filing. Someone who knows a person's ID number can file it first, so the real holder is later flagged as a duplicate. Typing one character differently avoids the check. | **Partly fixed.** Only accounts whose check is approved or under review count, so a junk filing that was turned down no longer marks the real holder. A number typed one character off is still caught only when the model reads the document and sees the mismatch. |
| K-7 | Low | The review log fails open: a failed log write is only logged on the server and the decision stands. A failed read of the advice counted as "no advice". | **Fixed.** The decision and its log entry are written by one database function, `kyc_decide_logged`: both or neither. A failed read of the advice stops the decision. A revoke while a renewal is under review changes no status, so its entry is still written separately. Tested. |
| K-8 | Low | No limit on resubmitting. Each one costs two model calls and emails every reviewer. | **Fixed.** One submission a minute, and five pre-checks per account an hour. |
| K-9 | Low | Two old Storage policies let a signed-in browser upload to the identity bucket directly, without the route's check of the file's bytes. | **Fixed.** Both dropped; the app never used them. Tested. |
| K-10 | Info | "Record on-chain" on an approved check with no wallet logged a recording that had not happened and notified the applicant again. | **Fixed.** Refused with an explanation. |
| K-10 | Info | The review log was append-only by convention: the service role could change rows. A model reply that did not parse was logged with its first characters. Notes are free text kept for good. | **Fixed**, except the notes: a trigger refuses edits and deletes (unlinking on account deletion still works), and such a reply is no longer quoted in the log. |

## Risk report, indexer, funnel, wallet sign-in

| # | Severity | Finding | State |
|---|---|---|---|
| R-1 | Medium | The builder's listing text goes into the risk model's prompt as written. Up to three model findings of 5 points each can move a score across a band, so a builder can write text that argues its own score down. Model findings were labelled "(Listing)", like a rule's. | **Fixed.** Model findings can raise a score but no longer lower it. The listing goes into the prompt as one quoted JSON value, marked as the builder's words and not instructions. Findings are labelled as the AI's reading. `RULES_VERSION` is now 2. Tested. |
| R-2 | Medium | Anyone can deploy a vault, and each new or changed listing starts a re-run: a model call and an anchor transaction paid by the attestor key. Reports are written before a listing is approved. No cap per pass. | **Fixed.** Only publicly visible listings are scored. An indexer pass queues at most 10 re-runs, and at most `RISK_MAX_REPORTS_PER_DAY` (200) reports are stored in 24 hours. |
| R-3 | Low | The stack has no schedule calling `/api/risk-run`, and passes neither `RISK_ATTESTOR_SECRET` nor the report-anchor contract id to the container. A failed re-run is not retried and reports written in the container are not anchored. | **Fixed in the stack file.** `risk-run-cron` calls `/api/risk-run` hourly, and the container receives `BLKFNDR_REPORT_ANCHOR_CONTRACT_ID` and `RISK_ATTESTOR_SECRET`. Both values still have to be set in Portainer. |
| R-4 | Low | SEP-10 accepts a zero-weight signer when the account's medium threshold is 0. No effect today: nothing is authorised by the wallet session yet. | **Fixed.** Only signers with weight count, and at least 1 is always needed. Tested. |
| R-5 | Low | SEP-10 rate limiting is weak by default: one shared bucket, a header that can be spoofed if the app's port is reachable directly, and the table is cleared at 10,000 keys. | **Partly fixed.** A full table drops expired and oldest entries instead of clearing everyone's. Per-client limits still need `SEP10_CLIENT_IP_HEADER` set in Portainer, and the app's port closed to the internet. |
| R-6 | Low | A listing's `category` and `imageUrl` were not length-limited when read from the chain; `category` goes into the model's prompt. | **Fixed.** Clamped to 60 and 2,000 characters. |
| R-7 | Low | The pipeline calls the model before checking whether anything changed. A model outage rewrites every report as rules-only. | **Fixed.** The model is asked only when something changed, and an outage no longer replaces an unchanged report (`src/lib/risk/run-plan.ts`). Tested. |
| R-8 | Low | An anchor recovered after a failed write is stored with transaction id "recovered", so the page linked to a dead Stellar Expert address. | **Fixed.** Such an anchor links to the registry contract. Tested. |
| R-9 | Low | `/api/risk-run` and the re-run queue can work on the same vault at once. | **Fixed.** One pipeline run at a time in the app. |

Also noted: signing out does not revoke the wallet session token before it expires; `triggerIndexerSync` is open to every admin role; the funnel's paged reads can shift by a row if accounts are created mid-read.

## Checked and found sound

- **Access.** Every KYC read and decision checks the reviewer role, read fresh. `kyc_prechecks` and `kyc_review_log` have row-level security on, no policies, and nothing granted to browser roles (confirmed on the live database). No browser role can read `selfie_path`. The funnel is gated on the server and returns only counts.
- **The applicant sees nothing of the pre-check**, so it cannot be used to find out whether an ID is already registered.
- **Model output.** Validated against a strict schema, compared in code, stored as codes only. Nothing the model writes is shown as HTML. A doctored image can at most produce "looks fine" advice; nothing is decided automatically.
- **Uploads.** File type from the bytes, name from the server, 10 MB cap, folder from the session.
- **Fingerprint.** Keyed hash with a domain tag; a short secret turns the check off instead of weakening it.
- **Deletion.** ID and selfie paths are cleared on every decision by a trigger, and the files deleted.
- **Self-review** is refused before the chain write and excluded in the update itself.
- **Risk report page.** No HTML from report content, encoded links, strict report schema, visibility by row-level security.
- **Indexer.** Constant-time bearer check on both methods.
- **SEP-10.** Challenge construction, replay protection, token and cookie handling. `stellar.toml` content.
- **Secrets.** None in the week's diffs, in build arguments or in image layers. No new `NEXT_PUBLIC_` variable.
- **Dependencies.** 0 critical, 0 high (10 moderate, 12 low, none new).
- **Supabase advisors.** Nothing new from week 2. Leaked-password protection is still off in Auth settings, as before.

## Before deploying week 2

1. ~~Apply `20261222110000_kyc_audit_fixes.sql` to the live database.~~ Done 22 Dec (recorded as `20261222020605`) and checked: insert grant present, both constraints valid, `subject` column present, no policy left on the identity bucket.
2. ~~Merge the first fixes (`sprint-2/kyc-review-log`).~~ Done 22 Dec, PR #269.
3. ~~Apply `20261222120000_kyc_decide_logged.sql` to the live database.~~ Done 22 Dec (recorded as `20261222122748`) and checked: only the server can call the function, and the append-only trigger is on.
4. Merge `sprint-2/week-2-hardening`.
5. In Portainer, set `KYC_FINGERPRINT_SECRET`, `BLKFNDR_REPORT_ANCHOR_CONTRACT_ID`, `RISK_ATTESTOR_SECRET` and `SEP10_CLIENT_IP_HEADER`.
6. Deploy, and file one test identity check from a new account. The first risk run after the deploy rewrites every listed vault's report under rules version 2 (29 listings on 22 Dec) and anchors each one, a transaction apiece paid by the attestor key.
