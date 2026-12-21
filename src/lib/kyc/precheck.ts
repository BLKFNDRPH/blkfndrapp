/**
 * The KYC AI pre-check (Sprint 2, item 2.2): four checks run on a submission
 * before a reviewer opens it, given to the reviewer as advice. It never
 * approves, rejects or blocks anything.
 *
 *   document     the upload is an identity document of the type chosen, readable, unexpired
 *   consistency  what the document says matches what the applicant typed
 *   selfie       the selfie shows the person in the document photo
 *   duplicate    the same ID is not on another account
 *
 * The model reads pictures and answers questions; this module decides. The
 * comparison of typed and read details is done here, in code, so a model
 * cannot talk a mismatch into a match.
 *
 * What is stored is codes and statuses, never values. A check's personal data
 * is deleted once a reviewer decides (20261007134943), and this result
 * outlives that, so it must not hold the name, number or dates it compared.
 *
 * Self-contained (zod only) so node --test can load it.
 */

import { z } from "zod";

export const KYC_PRECHECK_SCHEMA = "blkfndr.kyc-precheck/1";
/** Bumped when a prompt or a rule here changes. */
export const KYC_PRECHECK_RULES = 1;

export type CheckStatus = "pass" | "attention" | "unable";
export type FieldMatch = "match" | "mismatch" | "unreadable";

export const CONSISTENCY_FIELDS = ["fullName", "dateOfBirth", "idNumber", "documentExpiresOn"] as const;
export type ConsistencyField = (typeof CONSISTENCY_FIELDS)[number];

/**
 * Every reason a check can give, as a code. The reviewer's screen turns each
 * into a sentence (precheck-view.ts); nothing the model wrote is stored.
 */
export const REASON_CODES = [
  // document
  "not-an-id-document",
  "type-differs",
  "unreadable",
  "no-photo-on-document",
  "signs-of-editing",
  "document-expired",
  "pdf-not-read",
  // consistency
  "field-mismatch",
  "field-unreadable",
  // selfie
  "no-selfie",
  "no-face-in-selfie",
  "selfie-of-screen-or-print",
  "faces-differ",
  "faces-unsure",
  "face-compare-is-a-hint",
  // duplicate
  "id-on-another-account",
  "no-fingerprint-secret",
  // any
  "model-unavailable",
  "model-reply-invalid",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

const Reason = z.enum(REASON_CODES);
const Status = z.enum(["pass", "attention", "unable"]);
const Match = z.enum(["match", "mismatch", "unreadable"]);

export const PrecheckResultSchema = z.strictObject({
  schema: z.literal(KYC_PRECHECK_SCHEMA),
  rules: z.number().int().min(1),
  /** The model that read the pictures, or null when none answered. */
  model: z.string().max(100).nullable(),
  checks: z.strictObject({
    document: z.strictObject({ status: Status, reasons: z.array(Reason).max(REASON_CODES.length) }),
    consistency: z.strictObject({
      status: Status,
      fields: z.strictObject({
        fullName: Match,
        dateOfBirth: Match,
        idNumber: Match,
        documentExpiresOn: Match,
      }),
      reasons: z.array(Reason).max(REASON_CODES.length),
    }),
    selfie: z.strictObject({ status: Status, reasons: z.array(Reason).max(REASON_CODES.length) }),
    duplicate: z.strictObject({
      status: Status,
      /** Other accounts whose check carries the same ID fingerprint. */
      otherAccounts: z.number().int().min(0),
      reasons: z.array(Reason).max(REASON_CODES.length),
    }),
  }),
  recommendation: z.enum(["looks-fine", "needs-attention", "incomplete"]),
  /** Epoch seconds. */
  ranAt: z.number().int().positive(),
});
export type PrecheckResult = z.infer<typeof PrecheckResultSchema>;

// ── What the model reads ──────────────────────────────────────────────────

/** The model's reading of the document picture. Values stay in memory. */
export interface DocumentReading {
  isIdentityDocument: boolean;
  /** passport, drivers_license, national_id or other. */
  documentType: "passport" | "drivers_license" | "national_id" | "other";
  readable: boolean;
  hasPortraitPhoto: boolean;
  signsOfEditing: boolean;
  fullName: string | null;
  /** YYYY-MM-DD or null. */
  dateOfBirth: string | null;
  idNumber: string | null;
  /** YYYY-MM-DD or null. */
  documentExpiresOn: string | null;
}

/** The model's comparison of the selfie with the document photo. */
export interface SelfieReading {
  faceVisible: boolean;
  photoOfScreenOrPrint: boolean;
  samePerson: "yes" | "no" | "unsure";
}

/** What the applicant typed. Values stay in memory. */
export interface TypedDetails {
  fullName: string;
  dateOfBirth: string;
  idNumber: string;
  documentExpiresOn: string;
  documentType: string;
}

// ── Comparisons ───────────────────────────────────────────────────────────

/** Lower case, no accents, letters and digits only, as a sorted set of words. */
export function nameTokens(name: string): string[] {
  return [
    ...new Set(
      name
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    ),
  ].sort();
}

/**
 * Whether two names are the same person's. Word order and case don't count,
 * nor do accents or punctuation. A missing middle name doesn't either: one
 * name's words all appearing in the other, with at least two of them, is a
 * match ("Maria Santos" and "Santos, Maria Clara"). One word alone is not.
 */
export function namesMatch(a: string, b: string): boolean {
  const x = nameTokens(a);
  const y = nameTokens(b);
  if (x.length === 0 || y.length === 0) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2 && long.length >= 2) return false;
  return short.every((t) => long.includes(t));
}

/** Document numbers vary in case, spaces and dashes as people type them. */
export function normaliseIdNumber(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function compareField(field: ConsistencyField, typed: string, read: string | null): FieldMatch {
  if (read === null || read.trim() === "") return "unreadable";
  switch (field) {
    case "fullName":
      return namesMatch(typed, read) ? "match" : "mismatch";
    case "idNumber":
      return normaliseIdNumber(typed) === normaliseIdNumber(read) ? "match" : "mismatch";
    default:
      if (!/^\d{4}-\d{2}-\d{2}$/.test(read.trim())) return "unreadable";
      return typed.trim() === read.trim() ? "match" : "mismatch";
  }
}

// ── The four checks ───────────────────────────────────────────────────────

type Check = { status: CheckStatus; reasons: ReasonCode[] };

const statusOf = (reasons: ReasonCode[]): CheckStatus => (reasons.length ? "attention" : "pass");

export function documentCheck(
  reading: DocumentReading | null,
  typed: Pick<TypedDetails, "documentType">,
  today: string,
  unable?: ReasonCode,
): Check {
  if (!reading) return { status: "unable", reasons: [unable ?? "model-unavailable"] };
  const reasons: ReasonCode[] = [];
  if (!reading.isIdentityDocument) reasons.push("not-an-id-document");
  else if (reading.documentType !== typed.documentType) reasons.push("type-differs");
  if (!reading.readable) reasons.push("unreadable");
  if (reading.isIdentityDocument && !reading.hasPortraitPhoto) reasons.push("no-photo-on-document");
  if (reading.signsOfEditing) reasons.push("signs-of-editing");
  const expiry = reading.documentExpiresOn?.trim();
  if (expiry && /^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry < today) reasons.push("document-expired");
  return { status: statusOf(reasons), reasons };
}

export function consistencyCheck(
  reading: DocumentReading | null,
  typed: TypedDetails,
  unable?: ReasonCode,
): PrecheckResult["checks"]["consistency"] {
  if (!reading) {
    return {
      status: "unable",
      fields: { fullName: "unreadable", dateOfBirth: "unreadable", idNumber: "unreadable", documentExpiresOn: "unreadable" },
      reasons: [unable ?? "model-unavailable"],
    };
  }
  const fields = {
    fullName: compareField("fullName", typed.fullName, reading.fullName),
    dateOfBirth: compareField("dateOfBirth", typed.dateOfBirth, reading.dateOfBirth),
    idNumber: compareField("idNumber", typed.idNumber, reading.idNumber),
    documentExpiresOn: compareField("documentExpiresOn", typed.documentExpiresOn, reading.documentExpiresOn),
  };
  const values = Object.values(fields);
  const reasons: ReasonCode[] = [];
  if (values.includes("mismatch")) reasons.push("field-mismatch");
  if (values.includes("unreadable")) reasons.push("field-unreadable");
  return { status: statusOf(reasons), fields, reasons };
}

/**
 * A general vision model is a weak face matcher (plan risk for 2.2), so a
 * "yes" is never a pass on its own word: the best this check gives is a pass
 * flagged as a hint, and a reviewer still compares the faces.
 */
export function selfieCheck(reading: SelfieReading | null, hasSelfie: boolean, unable?: ReasonCode): Check {
  if (!hasSelfie) return { status: "unable", reasons: ["no-selfie"] };
  if (!reading) return { status: "unable", reasons: [unable ?? "model-unavailable"] };
  const reasons: ReasonCode[] = [];
  if (!reading.faceVisible) reasons.push("no-face-in-selfie");
  if (reading.photoOfScreenOrPrint) reasons.push("selfie-of-screen-or-print");
  if (reading.faceVisible) {
    if (reading.samePerson === "no") reasons.push("faces-differ");
    if (reading.samePerson === "unsure") reasons.push("faces-unsure");
  }
  if (reasons.length) return { status: "attention", reasons };
  return { status: "pass", reasons: ["face-compare-is-a-hint"] };
}

export function duplicateCheck(otherAccounts: number | null): PrecheckResult["checks"]["duplicate"] {
  if (otherAccounts === null) return { status: "unable", otherAccounts: 0, reasons: ["no-fingerprint-secret"] };
  return otherAccounts > 0
    ? { status: "attention", otherAccounts, reasons: ["id-on-another-account"] }
    : { status: "pass", otherAccounts: 0, reasons: [] };
}

/** Attention anywhere wins; otherwise any check that could not run makes it incomplete. */
export function recommend(checks: PrecheckResult["checks"]): PrecheckResult["recommendation"] {
  const statuses = Object.values(checks).map((c) => c.status);
  if (statuses.includes("attention")) return "needs-attention";
  if (statuses.includes("unable")) return "incomplete";
  return "looks-fine";
}

export interface PrecheckInputs {
  typed: TypedDetails;
  document: DocumentReading | null;
  /** Why the document was not read, when it was not. */
  documentUnable?: ReasonCode;
  hasSelfie: boolean;
  selfie: SelfieReading | null;
  selfieUnable?: ReasonCode;
  /** Other accounts with this ID's fingerprint, or null when no fingerprint could be made. */
  otherAccounts: number | null;
  model: string | null;
  /** YYYY-MM-DD, the server's today. */
  today: string;
  ranAt: number;
}

export function buildPrecheck(input: PrecheckInputs): PrecheckResult {
  const checks = {
    document: documentCheck(input.document, input.typed, input.today, input.documentUnable),
    consistency: consistencyCheck(input.document, input.typed, input.documentUnable),
    selfie: selfieCheck(input.selfie, input.hasSelfie, input.selfieUnable),
    duplicate: duplicateCheck(input.otherAccounts),
  };
  return PrecheckResultSchema.parse({
    schema: KYC_PRECHECK_SCHEMA,
    rules: KYC_PRECHECK_RULES,
    model: input.model,
    checks,
    recommendation: recommend(checks),
    ranAt: input.ranAt,
  });
}
