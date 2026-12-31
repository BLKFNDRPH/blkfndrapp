/**
 * What an open owner proposal would do, spelled out for the people voting on it.
 *
 * A vote is only worth something if the voter can see what it is for. Addresses
 * and hashes are never shortened here: two different addresses can share their
 * first and last characters. An action this file cannot read says so, instead
 * of showing a name alone.
 *
 * Covers both governed contracts, the treasury and the Operations Vault. The
 * two share the names SetOwners and SetVotingWindow for different things, so
 * the caller says which contract it is reading.
 */
export interface ProposalDetail {
  label: string;
  value: string;
  /** An address or a hash, shown in a fixed-width face that may wrap. */
  code?: boolean;
}

export interface ProposalDetails {
  title: string;
  details: ProposalDetail[];
  /** False when the action could not be read in full. */
  readable: boolean;
}

export type GovernedContract = "treasury" | "operations";

const UNIT = 10_000_000n;

function fail(what: string): never {
  throw new Error(`Unexpected ${what}`);
}

function whole(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  return fail("number");
}

function text(v: unknown): string {
  return typeof v === "string" && v !== "" ? v : fail("address");
}

function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : fail("list");
}

function record(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : fail("terms");
}

/** Base units to a decimal amount, exactly: no rounding through a float. */
export function formatUnits(units: bigint): string {
  const abs = units < 0n ? -units : units;
  const head = (abs / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const tail = (abs % UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return `${units < 0n ? "-" : ""}${head}${tail ? `.${tail}` : ""}`;
}

/** Basis points to a percentage, exactly. */
function percent(bps: bigint): string {
  const tail = (bps % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return `${bps / 100n}${tail ? `.${tail}` : ""}%`;
}

function duration(secs: bigint): string {
  const exact = `${secs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${secs === 1n ? "second" : "seconds"}`;
  if (secs === 0n || secs % 86_400n !== 0n) return exact;
  const days = secs / 86_400n;
  return `${days} ${days === 1n ? "day" : "days"} (${exact})`;
}

function hex(v: unknown): string {
  if (!(v instanceof Uint8Array) || v.length === 0) return fail("hash");
  return Array.from(v, (b) => b.toString(16).padStart(2, "0")).join("");
}

function read(
  contract: GovernedContract,
  tag: string,
  value: unknown,
  nativeToken: string,
): Omit<ProposalDetails, "readable"> {
  const address = (label: string): ProposalDetail[] => [{ label, value: text(value), code: true }];
  /** XLM by name, any other asset by its contract, so it cannot pass for XLM. */
  const paid = (amount: unknown, token: unknown) => {
    const asset = text(token);
    return `${formatUnits(whole(amount))} ${asset === nativeToken ? "XLM" : `of token ${asset}`}`;
  };

  if (tag === "SetOwners") {
    const owners = list(value);
    return {
      title: contract === "treasury" ? "Replace the treasury owners" : "Replace the Operations Vault owners",
      details: owners.map((o, i) => ({
        label: `Owner ${i + 1} of ${owners.length}`,
        value: text(o),
        code: true,
      })),
    };
  }

  if (contract === "operations") {
    switch (tag) {
      case "Release": {
        const t = record(value);
        return {
          title: "Pay from the Operations Vault",
          details: [
            { label: "Amount", value: paid(t.amount, t.token) },
            { label: "To", value: text(t.to), code: true },
          ],
        };
      }
      case "ReleaseMany": {
        const items = list(value).map(record);
        return {
          title: `Pay ${items.length} ${items.length === 1 ? "wallet" : "wallets"} from the Operations Vault`,
          details: [
            // A total means something only when it is all one asset.
            ...(items.length > 1 && items.every((t) => t.token === items[0].token)
              ? [{
                  label: "Total",
                  value: paid(items.reduce((sum, t) => sum + whole(t.amount), 0n), items[0].token),
                }]
              : []),
            ...items.map((t) => ({
              label: paid(t.amount, t.token),
              value: text(t.to),
              code: true,
            })),
          ],
        };
      }
      case "SetVotingWindow":
        return {
          title: "Operations Vault voting window",
          details: [{ label: "New value", value: duration(whole(value)) }],
        };
    }
    return fail("action");
  }

  switch (tag) {
    case "SetFee":
      return {
        title: "Listing fee",
        details: [{ label: "New value", value: `${formatUnits(whole(value))}, in the project's own token` }],
      };
    case "SetMinContribution":
      return {
        title: "Minimum contribution",
        details: [{ label: "New value", value: `${formatUnits(whole(value))}, in the project's own token` }],
      };
    case "SetBondBps":
      return {
        title: "Performance bond",
        details: [{ label: "New value", value: percent(whole(value)) }],
      };
    case "SetVotingWindow":
      return {
        title: "Milestone voting window",
        details: [{ label: "New value", value: duration(whole(value)) }],
      };
    case "SetOpsFunding": {
      const t = record(value);
      const asset = text(t.token);
      return {
        title: "Operations funding",
        details: [
          { label: "Monthly share", value: percent(whole(t.bps)) },
          asset === nativeToken
            ? { label: "Asset", value: "XLM" }
            : { label: "Asset", value: asset, code: true },
          { label: "Paid to", value: text(t.vault), code: true },
        ],
      };
    }
    case "TransferAdmin":
      return { title: "Hand factory control to another address", details: address("New admin") };
    case "SetFeeWallet":
      return { title: "Send listing fees to another address", details: address("New fee wallet") };
    case "SetIdentityRegistry":
      return { title: "Change the identity registry", details: address("New registry") };
    case "SetWasmHash":
      return {
        title: "Change the code new vaults run",
        details: [{ label: "New code hash", value: hex(value), code: true }],
      };
    case "SetShareholders":
      return {
        title: "Replace the treasury owners and their shares",
        details: list(value).map((s) => {
          const holder = record(s);
          return { label: percent(whole(holder.share_bps)), value: text(holder.address), code: true };
        }),
      };
  }
  return fail("action");
}

export function proposalDetails(
  contract: GovernedContract,
  action: unknown,
  nativeToken: string,
): ProposalDetails {
  const a = (action ?? {}) as { tag?: unknown; values?: unknown };
  const tag = typeof a.tag === "string" && a.tag ? a.tag : "Unknown action";
  try {
    return { ...read(contract, tag, list(a.values)[0], nativeToken), readable: true };
  } catch {
    return { title: tag, details: [], readable: false };
  }
}
