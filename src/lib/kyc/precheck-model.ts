/**
 * The model's part of the KYC pre-check: two questions to the Unsloth vision
 * model (UNSLOTH_BASE_URL), each held to a JSON Schema and checked again here.
 *
 *   readDocument   the ID picture: what kind of document, is it readable, and
 *                  the four details printed on it
 *   compareSelfie  the selfie beside the ID picture: is a face visible, is it
 *                  a photo of a screen or print, is it the same person
 *
 * The model answers; src/lib/kyc/precheck.ts decides what the answers mean.
 * Nothing here is stored: the details it reads stay in memory for the
 * comparison and are dropped.
 *
 * Self-contained (zod only, relative imports) so node --test can load it.
 */

import { z } from "zod";
import { unslothBase, unslothChat, type ChatPart } from "../ai/unsloth.ts";
import type { DocumentReading, SelfieReading } from "./precheck.ts";

const TIMEOUT_MS = 90_000;

const ISO_DATE = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .describe("YYYY-MM-DD, or null if not printed or not readable");

export const DocumentReplySchema = z.object({
  isIdentityDocument: z.boolean().describe("true only for a government-issued photo ID"),
  documentType: z.enum(["passport", "drivers_license", "national_id", "other"]),
  readable: z.boolean().describe("false if blurred, cropped, glared or too small to read"),
  hasPortraitPhoto: z.boolean().describe("the document carries a photo of its holder"),
  signsOfEditing: z
    .boolean()
    .describe("visible tampering: text pasted over, mismatched fonts, a photo stuck on"),
  fullName: z.string().max(200).nullable().describe("the holder's full name as printed, or null"),
  dateOfBirth: ISO_DATE,
  idNumber: z.string().max(100).nullable().describe("the document number as printed, or null"),
  documentExpiresOn: ISO_DATE,
});

export const SelfieReplySchema = z.object({
  faceVisible: z.boolean().describe("the first picture shows one face clearly"),
  photoOfScreenOrPrint: z
    .boolean()
    .describe("the first picture looks like a photo of a screen or a printed photo, not a live capture"),
  samePerson: z
    .enum(["yes", "no", "unsure"])
    .describe("whether the face in the first picture is the person in the ID photo in the second"),
});

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema) as Record<string, unknown>;
  delete out.$schema;
  return out;
}
const DOCUMENT_JSON = jsonSchema(DocumentReplySchema);
const SELFIE_JSON = jsonSchema(SelfieReplySchema);

export function documentPrompt(): string {
  return `You help a reviewer check an identity document. Look at the picture and report what you see. Copy the holder's full name, date of birth, document number and expiry date exactly as printed; convert dates to YYYY-MM-DD. If something is not printed or you cannot read it, use null. Never guess a value. Do not describe the person.

Reply with JSON that matches this JSON Schema:
${JSON.stringify(DOCUMENT_JSON)}`;
}

export function selfiePrompt(): string {
  return `You help a reviewer compare a selfie with the photo on an identity document. The first picture is the selfie; the second is the identity document. Say whether the selfie shows one clear face, whether it looks like a photo of a screen or a printed photo rather than a live capture, and whether it is the same person as the photo on the document. If you are not confident, answer unsure. Do not describe the person.

Reply with JSON that matches this JSON Schema:
${JSON.stringify(SELFIE_JSON)}`;
}

export function parseDocumentReply(content: string): DocumentReading {
  return DocumentReplySchema.parse(JSON.parse(content));
}

export function parseSelfieReply(content: string): SelfieReading {
  return SelfieReplySchema.parse(JSON.parse(content));
}

/** A picture as the chat request carries it. */
export function imagePart(mime: string, bytes: Uint8Array): ChatPart {
  return { type: "image_url", image_url: { url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}` } };
}

export type Picture = { mime: string; bytes: Uint8Array };

/** Null when no model is configured. */
export async function readDocument(doc: Picture): Promise<{ model: string; reading: DocumentReading } | null> {
  const base = unslothBase();
  if (!base) return null;
  const { model, content } = await unslothChat(base, {
    content: [{ type: "text", text: documentPrompt() }, imagePart(doc.mime, doc.bytes)],
    schema: DOCUMENT_JSON,
    schemaName: "kyc_document",
    temperature: 0,
    timeoutMs: TIMEOUT_MS,
  });
  return { model, reading: parseDocumentReply(content) };
}

/** Null when no model is configured. */
export async function compareSelfie(
  selfie: Picture,
  doc: Picture,
): Promise<{ model: string; reading: SelfieReading } | null> {
  const base = unslothBase();
  if (!base) return null;
  const { model, content } = await unslothChat(base, {
    content: [
      { type: "text", text: selfiePrompt() },
      imagePart(selfie.mime, selfie.bytes),
      imagePart(doc.mime, doc.bytes),
    ],
    schema: SELFIE_JSON,
    schemaName: "kyc_selfie",
    temperature: 0,
    timeoutMs: TIMEOUT_MS,
  });
  return { model, reading: parseSelfieReply(content) };
}
