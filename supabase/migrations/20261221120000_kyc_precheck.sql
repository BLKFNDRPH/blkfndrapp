-- KYC AI pre-check (Sprint 2, item 2.2).
--
-- Two things:
--
-- 1. A selfie, filed with the ID. Decision D2 (2026-12-21): the selfie is kept
--    in the private kyc-documents bucket beside the ID and deleted with it
--    once a reviewer decides, so a reviewer can look at it but it never
--    outlives the review. selfie_path is an identity column like
--    document_path: the applicant may write it, no browser role may read it,
--    and drop_identity_after_decision clears it on any decision. Optional, so
--    a form loaded before this change still submits.
--
-- 2. kyc_prechecks, one row per pre-check run, server-only. A separate table,
--    not columns on kyc_requests: the applicant's role holds a table-wide
--    INSERT grant there, so a new column would be one they could fill in.
--
--    result holds codes and statuses only (src/lib/kyc/precheck.ts), never
--    the name, number or dates it compared, so it can outlive the decision.
--    id_fingerprint is an HMAC of the document type and ID number under a
--    server secret (src/lib/kyc/fingerprint.ts), kept after the decision so
--    the same ID on a second account is caught later too. Rows go with the
--    account (on delete cascade).

alter table public.kyc_requests add column selfie_path text;

grant update (selfie_path) on public.kyc_requests to authenticated;

create or replace function public.drop_identity_after_decision()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.status in ('approved', 'rejected') then
    new.document_path := null;
    new.selfie_path := null;
    if new.status = 'rejected' or new.stellar_address is not null then
      new.email := null;
      new.id_number := null;
      new.date_of_birth := null;
      new.residential_address := null;
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.drop_identity_after_decision()
  from public, anon, authenticated;

-- As before, and a selfie a check still points at is kept too.
create or replace function public.kyc_documents_to_delete(for_user uuid)
returns text[]
language sql
stable
set search_path to ''
as $$
  select coalesce(array_agg(o.name order by o.name), '{}')
  from storage.objects o
  where o.bucket_id = 'kyc-documents'
    and not exists (
      select 1 from public.kyc_requests r
      where r.document_path = o.name or r.selfie_path = o.name
    )
    and (
      (storage.foldername(o.name))[1] = for_user::text
      or o.created_at < now() - interval '1 hour'
    );
$$;

revoke execute on function public.kyc_documents_to_delete(uuid)
  from public, anon, authenticated;
grant execute on function public.kyc_documents_to_delete(uuid) to service_role;

create table public.kyc_prechecks (
  id              bigint generated always as identity primary key,
  kyc_request_id  uuid not null references public.kyc_requests (id) on delete cascade,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  id_fingerprint  text check (id_fingerprint ~ '^[0-9a-f]{64}$'),
  rules_version   integer not null check (rules_version > 0),
  model           text,
  recommendation  text not null check (recommendation in ('looks-fine', 'needs-attention', 'incomplete')),
  result          jsonb not null,
  created_at      timestamptz not null default now()
);

create index kyc_prechecks_request_idx on public.kyc_prechecks (kyc_request_id, created_at desc);
create index kyc_prechecks_fingerprint_idx on public.kyc_prechecks (id_fingerprint) where id_fingerprint is not null;

alter table public.kyc_prechecks enable row level security;
revoke all on public.kyc_prechecks from anon, authenticated;
