-- Fixes from the week 2 security audit (2026-12-22, docs/sprint-2/week-2-audit.md).
--
-- 1. K-1: a first identity check is filed with an INSERT that names
--    selfie_path (src/lib/data/kyc.ts), but 20261221120000 granted the column
--    for UPDATE only, and the INSERT grant is per column since 20261015141432.
--    Every first submission was refused with 42501. Resubmissions worked.
--
-- 2. K-5: what a check points at is sent to the pre-check model, shown to the
--    reviewer and kept from deletion while it is pointed at. Only the server
--    action checked that the path was the applicant's own, with a prefix test
--    that "<me>/../<someone else>/…" passed, and an applicant can also write
--    these columns straight through the API. Now the table itself holds a
--    path to the exact names the upload route gives
--    (src/app/api/kyc-document/route.ts): <own id>/document-<ms>.<ext> and
--    <own id>/selfie-<ms>.<ext>. No "..", no other folder, no other bucket.
--
-- 3. K-3: a pre-check said which check it was of, not which documents and
--    details. Whether it still applied was judged by time, so a change made
--    straight through the API could hide the advice or leave advice about
--    earlier documents on new ones. subject is a hash of the paths and details
--    the pre-check read (src/lib/kyc/precheck-subject.ts); advice is shown
--    only while the check still has that subject.

grant insert (selfie_path) on public.kyc_requests to authenticated;

alter table public.kyc_requests
  add constraint kyc_requests_document_path_own check (
    document_path is null
    or document_path ~ ('^' || user_id::text || '/document-[0-9]{1,20}\.(png|jpg|webp|pdf)$')
  ),
  add constraint kyc_requests_selfie_path_own check (
    selfie_path is null
    or selfie_path ~ ('^' || user_id::text || '/selfie-[0-9]{1,20}\.(png|jpg|webp)$')
  );

alter table public.kyc_prechecks
  add column subject text check (subject ~ '^[0-9a-f]{64}$');

-- 4. K-9: uploads go through POST /api/kyc-document, which names the file,
--    checks its bytes and stores it with the service role. The two policies
--    from 20260806190809 still let a signed-in browser write to the bucket
--    directly, under its own folder, with any bytes it declared as an image.
--    Nothing in the app uses them. Without them no browser role can write to
--    the bucket at all.
drop policy if exists "an applicant uploads only under their own prefix" on storage.objects;
drop policy if exists "an applicant may replace their own pending document" on storage.objects;
