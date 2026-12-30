import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BadgeCheck, ExternalLink } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { StatusPill } from "@/components/project/ProjectCard";
import { readBuilderProfile } from "@/lib/data/builder-profile";
import {
  builderHref,
  closedNewestFirst,
  outcomeCopy,
  recordCounts,
  shortAddress,
} from "@/lib/builder-profile";
import { describeStatus } from "@/lib/project-status";
import { formatToken, rawToUnits } from "@/lib/money";
import { projectHref } from "@/lib/project-href";
import { EXPLORER_BASE, EXPLORER_EXPLAINER } from "@/lib/network";
import { ATTESTATION_ID, IDENTITY_ID } from "@/lib/stellar-clients";

/**
 * A builder's public profile (Sprint 2, item 3.5): who they list as, whether
 * their identity is attested, how every vault they closed ended, and what they
 * list now. No sign-in needed, and the same for everyone who opens it.
 */

type Props = { params: Promise<{ address: string }> };

const read = cache(readBuilderProfile);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { address } = await params;
  const profile = await read(address);
  if (!profile) return { title: "Builder · BLKFNDR" };
  const name = profile.name ?? "Unnamed builder";
  return {
    title: `${name} · Builder on BLKFNDR`,
    description: `The track record and projects of ${name}, read from the Stellar ledger.`,
    alternates: { canonical: builderHref(address) },
  };
}

const day = (value: string | number) =>
  new Date(value).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

function LedgerLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={EXPLORER_EXPLAINER}
      className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
    >
      {children}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

export default async function BuilderPage({ params }: Props) {
  const { address } = await params;
  const profile = await read(address);
  if (!profile) notFound();

  const { identity, listings, record } = profile;
  const name = profile.name ?? "Unnamed builder";
  const listed = new Map(listings.map((p) => [p.vaultAddress, p]));

  return (
    <main className="mx-auto w-full max-w-3xl space-y-10 px-4 py-10 sm:py-14">
      <header className="flex items-start gap-4">
        <Avatar className="h-14 w-14 shrink-0">
          <AvatarImage src={profile.avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{name.charAt(0)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 space-y-1.5">
          <h1 className="break-words font-headline text-2xl font-bold tracking-tight sm:text-3xl">{name}</h1>
          <p className="text-sm text-muted-foreground">
            <LedgerLink href={`${EXPLORER_BASE}/account/${address}`}>
              <span className="font-mono">{shortAddress(address)}</span>
            </LedgerLink>
          </p>
          {identity.status === "attested" ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                Identity verified
              </span>
              {identity.since && <span className="text-muted-foreground">since {day(identity.since)}</span>}
              {IDENTITY_ID && (
                <span className="text-muted-foreground">
                  <LedgerLink href={`${EXPLORER_BASE}/contract/${IDENTITY_ID}`}>Identity registry</LedgerLink>
                </span>
              )}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {identity.status === "none"
                ? "Identity not currently verified."
                : "We couldn't read this builder's identity check just now."}
            </p>
          )}
        </div>
      </header>

      <section aria-labelledby="record-title" className="space-y-4">
        <h2 id="record-title" className="text-xl font-semibold">
          Track record
        </h2>
        {!record ? (
          <p role="status" className="text-sm text-muted-foreground">
            We couldn&apos;t read this builder&apos;s record from the ledger just now. Refresh the page to try again.
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {recordCounts(record).map(({ label, value }) => (
                <div key={label} className="flex flex-col-reverse justify-end rounded-lg border p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {record.closed.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                None of this builder&apos;s vaults has closed yet, so there is no result to show.
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  {record.summary.milestonesApproved} of {record.summary.milestonesTotal} stages approved by
                  stakeholders across closed vaults.
                </p>
                <ul className="divide-y rounded-lg border">
                  {closedNewestFirst(record).map((v) => {
                    const project = listed.get(v.vault);
                    const copy = outcomeCopy(v.outcome);
                    return (
                      <li key={v.vault} className="space-y-1 px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          {project ? (
                            <Link href={projectHref(project.id)} className="min-w-0 break-words font-medium hover:underline">
                              {project.title}
                            </Link>
                          ) : (
                            <span className="font-medium text-muted-foreground">Unlisted project</span>
                          )}
                          <Badge variant="outline">{copy.label}</Badge>
                        </div>
                        <p className="text-sm text-muted-foreground">{copy.sentence}</p>
                        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>Closed {day(v.closedAt * 1000)}</span>
                          {/* Without the listing there is no saying which token the figure counts. */}
                          {v.listing?.currency && (
                            <span>
                              {formatToken(rawToUnits(BigInt(v.totalRaisedRaw)), v.listing.currency)} staked
                            </span>
                          )}
                          <span>
                            {v.milestonesApproved} of {v.milestonesTotal} stages approved
                          </span>
                          <LedgerLink href={`${EXPLORER_BASE}/contract/${v.vault}`}>Vault</LedgerLink>
                        </p>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {ATTESTATION_ID && (
              <p className="text-xs text-muted-foreground">
                Each vault writes its own result to a public registry when it closes. BLKFNDR can&apos;t edit or
                remove an entry.{" "}
                <LedgerLink href={`${EXPLORER_BASE}/contract/${ATTESTATION_ID}`}>See the registry</LedgerLink>
              </p>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="listings-title" className="space-y-4">
        <h2 id="listings-title" className="text-xl font-semibold">
          Projects
        </h2>
        <ul className="space-y-2">
          {listings.map((p) => (
            <li key={p.id}>
              <Link
                href={projectHref(p.id)}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3 hover:bg-muted/40"
              >
                <span className="min-w-0 break-words font-medium">{p.title}</span>
                <StatusPill status={describeStatus(p)} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
