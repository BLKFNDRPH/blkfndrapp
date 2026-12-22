-- Week 2 hardening (docs/sprint-2/week-2-audit.md, K-7 and K-10).
--
-- 1. A decision and its review-log entry are one statement's worth of work.
--    Before, the app updated the check and then inserted the log row; if the
--    insert failed the decision stood with nothing on the log. Now both
--    happen in this function, so either both are there or neither is.
--
--    The conditions are the ones the app's update had: not the reviewer's own
--    check, in a status this action may act on, and, when given, unchanged
--    since the moment the reviewer's screen read it (p_seen, audit K-4).
--    Returns no row when nothing matched.
--
-- 2. The review log is append-only in the database, not only by habit: no
--    delete, and no update except the unlinking that deleting an account, a
--    check or a pre-check does through the foreign keys.

create function public.kyc_decide_logged(
  p_request uuid,
  p_reviewer uuid,
  p_reviewer_email text,
  p_status text,
  p_reason text,
  p_from text[],
  p_seen timestamptz,
  p_action text,
  p_precheck bigint,
  p_ai_recommendation text,
  p_ai_reasons text[],
  p_ai_agrees boolean,
  p_note text
)
returns table (applicant uuid, approved_until date)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  decided record;
begin
  update public.kyc_requests k
     set status = p_status,
         rejection_reason = p_reason
   where k.id = p_request
     and k.user_id <> p_reviewer
     and k.status = any (p_from)
     and (p_seen is null or k.updated_at = p_seen)
  returning k.user_id, k.verified_until into decided;

  if not found then
    return;
  end if;

  insert into public.kyc_review_log (
    kyc_request_id, applicant_id, reviewer_id, reviewer_email, action,
    precheck_id, ai_recommendation, ai_reasons, ai_agrees, note, rejection_reason
  ) values (
    p_request, decided.user_id, p_reviewer, lower(coalesce(p_reviewer_email, '')), p_action,
    p_precheck, p_ai_recommendation, coalesce(p_ai_reasons, '{}'), p_ai_agrees,
    coalesce(p_note, ''), left(coalesce(p_reason, ''), 500)
  );

  applicant := decided.user_id;
  approved_until := decided.verified_until;
  return next;
end;
$$;

revoke execute on function public.kyc_decide_logged(uuid, uuid, text, text, text, text[], timestamptz, text, bigint, text, text[], boolean, text)
  from public, anon, authenticated;
grant execute on function public.kyc_decide_logged(uuid, uuid, text, text, text, text[], timestamptz, text, bigint, text, text[], boolean, text)
  to service_role;

create function public.kyc_review_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'kyc_review_log is append-only: entries are not deleted';
  end if;
  -- Unlinking only: a link may go to null, nothing else may change.
  if (new.kyc_request_id is not null and new.kyc_request_id is distinct from old.kyc_request_id)
     or (new.applicant_id is not null and new.applicant_id is distinct from old.applicant_id)
     or (new.reviewer_id is not null and new.reviewer_id is distinct from old.reviewer_id)
     or (new.precheck_id is not null and new.precheck_id is distinct from old.precheck_id)
     or new.id is distinct from old.id
     or new.reviewer_email is distinct from old.reviewer_email
     or new.action is distinct from old.action
     or new.ai_recommendation is distinct from old.ai_recommendation
     or new.ai_reasons is distinct from old.ai_reasons
     or new.ai_agrees is distinct from old.ai_agrees
     or new.note is distinct from old.note
     or new.rejection_reason is distinct from old.rejection_reason
     or new.created_at is distinct from old.created_at
  then
    raise exception 'kyc_review_log is append-only: entries are not changed';
  end if;
  return new;
end;
$$;

revoke execute on function public.kyc_review_log_append_only() from public, anon, authenticated;

create trigger kyc_review_log_append_only
  before update or delete on public.kyc_review_log
  for each row execute function public.kyc_review_log_append_only();
