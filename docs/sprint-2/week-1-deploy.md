# Sprint 2 week 1: deploying and closing it out

_Written 2026-12-16. For the operator with access to the Portainer stack and the
Supabase project. General deployment is in [docs/deployment.md](../deployment.md);
this page covers only what week 1 still needs on the live site._

## Where things stand

| Target | Live? | What is left |
|---|---|---|
| Report-anchor registry on testnet | Yes | Nothing |
| First risk reports on existing listings | Yes, 28 anchored | Nothing |
| Campaign opens | Yes. `/campaign` live, first USDC claim paid 15 Dec | Keep the distributor funded (step 4) |
| Same wasm hashes from two machines | Yes. This PC and the CI runner match | Nothing |
| Onboarding path with sponsored fees | **No.** Code and table are live, but sponsorship is off | D3 decided (defaults). Turn it on, record one fee-bump (step 5) |
| Email (needed by the campaign) | **No.** Every send refused with `422 Invalid from` | Redeploy with the sender fix, fix `EMAIL_FROM` (step 3) |

No new database migration comes with this release. The week 1 migrations
(`campaign_referrals`, `sponsor_usage`, `risk_reports`) were applied to
production by hand on 27 Nov and 15 Dec. Merging or redeploying never applies a
migration. Check them in step 2 anyway.

## 1. Rebuild the app from `main`

New code needs a **rebuild**, not just a restart.

- **Portainer (Git repository stack):** Stacks → the BLKFNDR stack → **Pull and redeploy**.
  Make sure the stack's reference is `refs/heads/main`.
- **Portainer (Web editor stack):** Stacks → the stack → **Update the stack**, with
  "Re-pull image and redeploy" ticked off (the app image is built in the stack).
- **CLI on the host:** `git pull && docker compose up -d --build`

Check that it took:

```bash
curl -s https://blkfndr.com/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://blkfndr.com/campaign
```

The first should say `"status":"ok"` and the second `200`. In Portainer, all
containers should be running and `blkfndr-app` should be marked healthy.

## 2. Confirm the week 1 tables exist in production

In the Supabase SQL editor (project `eqnheftmstapthlblpbx`):

```sql
select to_regclass('public.risk_reports')         as risk_reports,
       to_regclass('public.referral_codes')       as referral_codes,
       to_regclass('public.campaign_referrals')   as campaign_referrals,
       to_regclass('public.campaign_usdc_claims') as campaign_usdc_claims,
       to_regclass('public.sponsor_usage')        as sponsor_usage,
       (select sponsor_paused from public.platform_settings limit 1) as sponsor_paused;
```

Every column should name its table, and `sponsor_paused` should be `false`. If a
table shows `null`, apply that file from `supabase/migrations/` before going on.

## 3. Fix email

Every notification email since October has been refused by Resend:
`422 Invalid "from" field`. The built-in sender is well formed, so the
`EMAIL_FROM` value in the stack is malformed. This release strips stray quotes
from it, and if it is still malformed it sends from the default instead of
failing every email.

1. In the stack's environment, set `EMAIL_FROM` with **no quotes**:
   `BLKFNDR <notifications@blkfndr.com>`. Or leave it empty to use exactly that.
2. In Resend → Domains, `blkfndr.com` (or whichever domain `EMAIL_FROM` uses) must
   show **Verified**. If it does not, Resend refuses the send with a different
   error (domain not verified); add the DNS records Resend lists.
3. Admin console → Settings → Resend API key is set (or `RESEND_API_KEY` in the stack).
4. Update the stack (recreates the container; no rebuild needed for this step alone).

Check within a few minutes of the next notification:

```sql
select email_status, count(*), max(email_sent_at) as last_sent, max(email_error) as sample_error
from public.notifications
where created_at > now() - interval '1 day'
group by email_status;
```

You want rows with `email_status = 'sent'`. If the app log for `blkfndr-app` shows
`[notification-emails] EMAIL_FROM is not …`, step 1 is still wrong. Emails still
go out from the default sender meanwhile.

## 4. Keep the campaign claim funded

The claim is on and paying. On 15 Dec one claim failed with `op_underfunded`,
because the distributor held less than the amount asked for. Before announcing
the campaign:

- Check the distributor's USDC balance on Stellar Expert (testnet). It needs at
  least `CAMPAIGN_USDC_CLAIM_AMOUNT × CAMPAIGN_USDC_DAILY_CAP` for a full day.
  For example, 5 × 50 = 250 USDC.
- Top it up from the testnet USDC issuer's account, never by putting the issuer key in the stack.
- Kill switch: set `CAMPAIGN_USDC_CLAIM_ENABLED=` (empty) and update the stack.

Failures show here:

```sql
select status, count(*), max(created_at), max(error) from public.campaign_usdc_claims group by status;
```

## 5. Turn on fee sponsorship (the last week 1 target)

**D3 is decided** (16 Dec, project owner): the defaults below except the fee limit: 20 sponsored
transactions per account per UTC day and a 10 XLM daily budget, plus
`SPONSOR_MAX_FEE_STROOPS=10000000` (1 XLM per fee-bump). Leave the other
`SPONSOR_*` limits unset. See [progress.md](progress.md) under Decisions.

1. Make sure `OPS_FUNDING_SUBMITTER_SECRET` is set in the stack and that account
   holds enough testnet XLM for the daily budget. It is the same key the crons use.
2. Set in the stack environment:

   | Variable | Default if unset | Meaning |
   |---|---|---|
   | `SPONSOR_ENABLED` | off | `true` turns it on |
   | `SPONSOR_PER_ACCOUNT_DAILY` | `20` | Sponsored transactions per account per UTC day |
   | `SPONSOR_DAILY_BUDGET_STROOPS` | `100000000` (10 XLM) | Total fees per UTC day |
   | `SPONSOR_MAX_FEE_STROOPS` | `1000000` (0.1 XLM) | Most one fee-bump may bid. **Set `10000000` (1 XLM)**: stakes bid more than 0.1 XLM and are refused at the default |

3. Update the stack (runtime variables: no rebuild).
4. Sign in on https://blkfndr.com with a test account that has a linked wallet,
   and do one contract action, such as a small stake or a vote. The wallet still signs it.
5. Check that it was sponsored:

   ```sql
   select created_at, account, function_name, fee_stroops, status, tx_hash
   from public.sponsor_usage order by id desc limit 5;
   ```

   You want `status = 'submitted'` with a `tx_hash`. Open
   `https://stellar.expert/explorer/testnet/tx/<tx_hash>`: it should be a fee-bump
   whose fee source is the ops account, wrapping the user's own transaction.

**Pause without a redeploy:** `update public.platform_settings set sponsor_paused = true;`
Users then pay their own fee, as before. Nothing is blocked.

## 6. Record the evidence

In [progress.md](progress.md), Week 1:

- 1.6 → ✅, with the fee-bump `tx_hash` in Evidence and in the On-chain log.
- "Onboarding path live with sponsored fees" → ✅ with the same hash.
- The email blocker → Closed, with the date of the first `sent` row.
- D3 → the caps you chose, who decided, the date.

At that point all five week 1 expected outputs are met.
