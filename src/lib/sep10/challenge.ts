/**
 * SEP-10 Stellar Web Authentication: build and verify challenges.
 *
 * Thin wrapper around the audited WebAuth helpers in @stellar/stellar-sdk, so
 * nothing here hand-rolls transaction parsing or signature checks. The SDK
 * enforces the SEP-10 shape: sequence number 0, time bounds, first operation a
 * ManageData "<home_domain> auth" sourced by the client account, a
 * web_auth_domain operation sourced by the server, and the server signature.
 *
 * Pure: no env, no network, no database. The caller passes the account lookup
 * (Horizon) and does replay protection with `challengeHash`.
 *
 * Policy choices (documented in docs/sep10-testing.md):
 * - Only G... accounts. Muxed (M...) accounts and memos are rejected: the
 *   wallet address is the identity, and a sub-account would make two
 *   identities share one key.
 * - Client domain (SEP-10 client attribution) is not supported yet.
 * - Existing accounts must meet their MEDIUM threshold with their own signers.
 *   Accounts that do not exist yet must be signed by their master key.
 */
import { Keypair, StrKey, TransactionBuilder, WebAuth, type Horizon } from "@stellar/stellar-sdk";

/** Challenge validity. SEP-10 recommends 15 minutes. */
export const CHALLENGE_TIMEOUT_SECONDS = 15 * 60;

export type Sep10Failure =
  | "invalid_account"
  | "invalid_challenge"
  | "expired"
  | "not_signed_by_client"
  | "threshold_not_met"
  | "memo_not_supported";

export class Sep10Error extends Error {
  readonly code: Sep10Failure;
  constructor(code: Sep10Failure, message: string) {
    super(message);
    this.name = "Sep10Error";
    this.code = code;
  }
}

export interface Sep10Config {
  /** The server's SEP-10 signing keypair. Sessions only: no authority anywhere else. */
  serverKeypair: Keypair;
  /** Network passphrase (Testnet for this deployment). */
  networkPassphrase: string;
  /** The domain whose stellar.toml lists this endpoint, e.g. "blkfndr.com". */
  homeDomain: string;
  /** Host of the auth endpoint itself; same as homeDomain here. */
  webAuthDomain: string;
}

/** Signer summary of an existing account, as Horizon returns it. */
export interface AccountSigners {
  thresholds: { med_threshold: number };
  signers: Horizon.ServerApi.AccountRecordSigners[];
}

/** Returns the account's signers, or null when the account does not exist. */
export type LoadAccount = (accountId: string) => Promise<AccountSigners | null>;

export function isClientAccount(value: unknown): value is string {
  return typeof value === "string" && StrKey.isValidEd25519PublicKey(value);
}

/** Build a server-signed challenge (base64 XDR) for `account`. */
export function buildChallenge(cfg: Sep10Config, account: unknown): string {
  if (!isClientAccount(account)) {
    // Covers muxed M... addresses and contract C... addresses too.
    throw new Sep10Error("invalid_account", "account must be a Stellar G... address");
  }
  return WebAuth.buildChallengeTx(
    cfg.serverKeypair,
    account,
    cfg.homeDomain,
    CHALLENGE_TIMEOUT_SECONDS,
    cfg.networkPassphrase,
    cfg.webAuthDomain,
  );
}

export interface VerifiedChallenge {
  /** The G... address that proved control. This is the identity. */
  account: string;
  /** Hex SHA-256 of the challenge transaction, for single-use enforcement. */
  challengeHash: string;
  /** Unix seconds after which the challenge is invalid anyway (its maxTime). */
  expiresAt: number;
}

/**
 * Verify a challenge the client signed. Throws Sep10Error on any failure.
 *
 * Checks, in order: the SEP-10 structure and server signature, the time
 * bounds (readChallengeTx rejects expired ones), no memo, then the client's
 * signatures: MEDIUM threshold if the account exists, the master key if not.
 */
export async function verifyChallenge(
  cfg: Sep10Config,
  challengeXdr: unknown,
  loadAccount: LoadAccount,
): Promise<VerifiedChallenge> {
  if (typeof challengeXdr !== "string" || !challengeXdr || challengeXdr.length > 20_000) {
    throw new Sep10Error("invalid_challenge", "transaction is required");
  }
  const serverId = cfg.serverKeypair.publicKey();

  let read: ReturnType<typeof WebAuth.readChallengeTx>;
  try {
    read = WebAuth.readChallengeTx(
      challengeXdr,
      serverId,
      cfg.networkPassphrase,
      cfg.homeDomain,
      cfg.webAuthDomain,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/expired/i.test(message)) throw new Sep10Error("expired", "challenge has expired");
    throw new Sep10Error("invalid_challenge", message);
  }

  const account = read.clientAccountID;
  if (!isClientAccount(account)) {
    throw new Sep10Error("invalid_account", "muxed or non-G accounts are not supported");
  }
  if (read.memo) {
    throw new Sep10Error("memo_not_supported", "memos are not supported");
  }

  // The SDK allows 5 minutes of clock grace either side of the time bounds.
  // Our own clock issued the challenge, so hold it to its window exactly.
  const tx = read.tx;
  const minTime = Number(tx.timeBounds?.minTime ?? 0);
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  const now = Math.floor(Date.now() / 1000);
  if (!maxTime || now > maxTime) throw new Sep10Error("expired", "challenge has expired");
  if (now < minTime) throw new Sep10Error("invalid_challenge", "challenge is not valid yet");

  const existing = await loadAccount(account);
  try {
    if (existing) {
      // A signer of weight 0 can sign nothing on the ledger, and a medium
      // threshold of 0 would let it through here. Only signers with weight
      // count, and at least 1 is always needed (week 2 audit, R-4).
      const signers = existing.signers.filter((s) => s.weight > 0);
      if (signers.length === 0) throw new Error("threshold not met: the account has no signer with weight");
      WebAuth.verifyChallengeTxThreshold(
        challengeXdr,
        serverId,
        cfg.networkPassphrase,
        Math.max(1, existing.thresholds.med_threshold),
        signers,
        cfg.homeDomain,
        cfg.webAuthDomain,
      );
    } else {
      WebAuth.verifyChallengeTxSigners(
        challengeXdr,
        serverId,
        cfg.networkPassphrase,
        [account],
        cfg.homeDomain,
        cfg.webAuthDomain,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/threshold/i.test(message)) throw new Sep10Error("threshold_not_met", message);
    throw new Sep10Error("not_signed_by_client", message);
  }

  const challengeHash = TransactionBuilder.fromXDR(challengeXdr, cfg.networkPassphrase)
    .hash()
    .toString("hex");
  return { account, challengeHash, expiresAt: maxTime };
}
