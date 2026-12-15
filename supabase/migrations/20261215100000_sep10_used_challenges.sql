-- SEP-10 wallet sign-in: single-use challenges (sprint 2, task 2.4).
--
-- A SEP-10 challenge is valid for 15 minutes. Without this table, one signed
-- challenge could be replayed for a fresh session until it expires. The server
-- records the SHA-256 hash of every challenge it accepts; a second use of the
-- same hash is refused.
--
-- Nothing here is an account: the wallet address is the identity and no row
-- is kept per user. Expired rows are deleted on every call, so the table holds
-- at most 15 minutes of sign-ins.
--
-- Server-only, like wallet_link_challenges and sponsor_usage: RLS on with no
-- policy, no table grants to anon or authenticated, and the function
-- executable by the service role alone.

create table public.sep10_used_challenges (
  challenge_hash text primary key check (challenge_hash ~ '^[0-9a-f]{64}$'),
  account        text not null,
  expires_at     timestamptz not null,
  used_at        timestamptz not null default now()
);

create index sep10_used_challenges_expires_idx on public.sep10_used_challenges (expires_at);

alter table public.sep10_used_challenges enable row level security;
revoke all on table public.sep10_used_challenges from anon, authenticated, public;

-- Returns true the first time a challenge hash is consumed, false on replay.
create or replace function public.consume_sep10_challenge(
  p_hash text,
  p_account text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted integer;
begin
  delete from public.sep10_used_challenges where expires_at < now() - interval '5 minutes';

  insert into public.sep10_used_challenges (challenge_hash, account, expires_at)
  values (p_hash, p_account, p_expires_at)
  on conflict (challenge_hash) do nothing;

  get diagnostics inserted = row_count;
  return inserted = 1;
end;
$$;

revoke all on function public.consume_sep10_challenge(text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_sep10_challenge(text, text, timestamptz) to service_role;
