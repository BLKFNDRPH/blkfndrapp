-- KYC review log (Sprint 2, item 3.1).
--
-- One row per reviewer decision on an identity check: who decided, when, what,
-- what the AI pre-check advised at that moment, and whether the decision went
-- with it. A decision against the advice carries the reviewer's note (the
-- server refuses one without it, src/lib/kyc/review-log.ts).
--
-- Decisions of 2026-12-21, by the project owner:
--   * Read by KYC reviewers and owners, through the server only. Server-only
--     like kyc_requests' review columns (20261007134955_kyc_review_server_only):
--     RLS on, no policy, nothing granted to anon or authenticated. Applicants
--     never see it.
--   * Kept as the audit record. When the applicant's account or check goes,
--     the entry stays and is unlinked (on delete set null); so is a removed
--     reviewer's id, with their email kept as it was at the decision.
--
-- No identity details: the AI's advice is stored as its recommendation and
-- reason codes, never the name, number or dates it compared. The note and the
-- rejection reason are the reviewer's own words; the panel asks them not to
-- type identity details there.
--
-- Written only by the service role after requireKycReviewer, and never
-- updated or deleted by the app: an append-only record.

create table public.kyc_review_log (
  id                 bigint generated always as identity primary key,
  kyc_request_id     uuid references public.kyc_requests (id) on delete set null,
  applicant_id       uuid references auth.users (id) on delete set null,
  reviewer_id        uuid references auth.users (id) on delete set null,
  reviewer_email     text not null default '',
  action             text not null check (action in (
                       'approved',
                       'approved-awaiting-wallet',
                       'recorded-on-chain',
                       'rejected',
                       'revoked'
                     )),
  precheck_id        bigint references public.kyc_prechecks (id) on delete set null,
  ai_recommendation  text check (ai_recommendation in ('looks-fine', 'needs-attention', 'incomplete')),
  ai_reasons         text[] not null default '{}' check (cardinality(ai_reasons) <= 64),
  -- true: went with the advice; false: against it; null: no advice to go by.
  ai_agrees          boolean,
  note               text not null default '' check (char_length(note) <= 500),
  rejection_reason   text not null default '' check (char_length(rejection_reason) <= 500),
  created_at         timestamptz not null default now(),
  constraint kyc_review_log_note_when_overruled check (ai_agrees is distinct from false or char_length(btrim(note)) > 0)
);

create index kyc_review_log_created_idx on public.kyc_review_log (created_at desc, id desc);
create index kyc_review_log_request_idx on public.kyc_review_log (kyc_request_id, created_at desc);

alter table public.kyc_review_log enable row level security;
revoke all on public.kyc_review_log from anon, authenticated;
