/**
 * Reading SEP-10 secrets from the environment.
 *
 * Pure (takes the env as an argument) so it can be tested without Next.
 *
 * Values pasted into a hosting UI (Portainer stack env, .env files) often
 * carry a trailing newline or space, or keep the quotes from a shell line like
 * SEP10_SIGNING_SECRET="S...". A Stellar seed with either is rejected by the
 * SDK, which turned SEP-10 off in production with only "not configured" in
 * the log. Strip both here; neither can be part of a real seed or JWT secret
 * we would generate (base32 seed, base64/hex random secret).
 */
export function readSecretEnv(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  let value = raw.trim();
  const first = value[0];
  if (value.length >= 2 && (first === '"' || first === "'") && value[value.length - 1] === first) {
    value = value.slice(1, -1).trim();
  }
  return value || undefined;
}
