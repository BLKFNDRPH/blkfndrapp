/**
 * The sender address for notification emails, from EMAIL_FROM.
 *
 * Pure (takes the raw env value) so it can be tested without Next.
 *
 * Production had every send refused by Resend with `422 Invalid "from" field`
 * from 27 Nov to 15 Dec while the built-in default is well formed, so the
 * value set in the stack was malformed: typically pasted with its quotes
 * (EMAIL_FROM="BLKFNDR <notifications@blkfndr.com>") or without the angle
 * brackets. Strip whitespace and one pair of outer quotes, and if what is
 * left is still not `email@example.com` or `Name <email@example.com>`, use
 * the default instead of failing every email, and say why.
 */
export const DEFAULT_FROM = "BLKFNDR <notifications@blkfndr.com>";

const ADDRESS = String.raw`[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+`;
const BARE = new RegExp(`^${ADDRESS}$`);
const NAMED = new RegExp(`^[^<>"@]+ <${ADDRESS}>$`);

export function emailSender(raw: string | undefined): { from: string; problem?: string } {
  if (raw === undefined) return { from: DEFAULT_FROM };
  let value = raw.trim();
  const first = value[0];
  if (value.length >= 2 && (first === '"' || first === "'") && value[value.length - 1] === first) {
    value = value.slice(1, -1).trim();
  }
  if (!value) return { from: DEFAULT_FROM };
  if (BARE.test(value) || NAMED.test(value)) return { from: value };
  return {
    from: DEFAULT_FROM,
    problem: `EMAIL_FROM is not "email@example.com" or "Name <email@example.com>"; sending from ${DEFAULT_FROM} instead.`,
  };
}
