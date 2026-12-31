import { AlertTriangle } from "lucide-react";
import type { ProposalDetails } from "@/lib/proposal-details";

/** What an open proposal would change, shown above its Approve button. */
export function ProposalDetailsList({ proposal }: { proposal: ProposalDetails }) {
  if (!proposal.readable) {
    return (
      <p className="flex items-start gap-2 text-sm text-amber-500">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        This page can&apos;t read what this proposal changes. Check it on Stellar
        before you approve.
      </p>
    );
  }
  return (
    <dl className="space-y-2 text-sm">
      {proposal.details.map((d, i) => (
        <div key={i}>
          <dt className="text-xs text-muted-foreground">{d.label}</dt>
          <dd className={d.code ? "break-all font-mono text-xs" : "font-medium"}>{d.value}</dd>
        </div>
      ))}
    </dl>
  );
}
