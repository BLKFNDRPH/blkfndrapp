// The pre-check's requests to Unsloth, against a stand-in for its API.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { compareSelfie, parseDocumentReply, readDocument } from "./precheck-model.ts";
import { forgetUnslothModel } from "../ai/unsloth.ts";

/** Run with `npm test`. */

const ENV = ["UNSLOTH_BASE_URL", "UNSLOTH_MODEL", "UNSLOTH_API_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
let sent: { url: string; body: Record<string, any> | null }[];
let reply: unknown;

const docReply = {
  isIdentityDocument: true,
  documentType: "passport",
  readable: true,
  hasPortraitPhoto: true,
  signsOfEditing: false,
  fullName: "MARIA SANTOS",
  dateOfBirth: "1990-04-12",
  idNumber: "P1234567A",
  documentExpiresOn: "2030-01-31",
};
const png = { mime: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };

beforeEach(() => {
  sent = [];
  reply = docReply;
  forgetUnslothModel();
  for (const k of ENV) delete process.env[k];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "gemma-4-12b-it" }] });
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("with no model configured, nothing is sent and the answer is null", async () => {
  assert.equal(await readDocument(png), null);
  assert.equal(await compareSelfie(png, png), null);
  assert.equal(sent.length, 0);
});

test("the document goes as one picture, held to the reply schema", async () => {
  process.env.UNSLOTH_BASE_URL = "http://unsloth.test";
  const result = await readDocument(png);
  assert.equal(result?.model, "gemma-4-12b-it");
  assert.equal(result?.reading.idNumber, "P1234567A");
  const chat = sent.find((s) => s.url.endsWith("/v1/chat/completions"))!.body!;
  assert.equal(chat.temperature, 0);
  assert.equal(chat.response_format.json_schema.name, "kyc_document");
  const parts = chat.messages[0].content;
  assert.equal(parts[0].type, "text");
  assert.equal(parts.filter((p: any) => p.type === "image_url").length, 1);
  assert.match(parts[1].image_url.url, /^data:image\/png;base64,/);
});

test("the selfie comparison sends the selfie first, then the document", async () => {
  process.env.UNSLOTH_BASE_URL = "http://unsloth.test";
  reply = { faceVisible: true, photoOfScreenOrPrint: false, samePerson: "unsure" };
  const selfie = { mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) };
  const result = await compareSelfie(selfie, png);
  assert.equal(result?.reading.samePerson, "unsure");
  const parts = sent.find((s) => s.url.endsWith("/v1/chat/completions"))!.body!.messages[0].content;
  assert.match(parts[1].image_url.url, /^data:image\/jpeg;/);
  assert.match(parts[2].image_url.url, /^data:image\/png;/);
});

test("an off-schema reply throws rather than being used", () => {
  assert.throws(() => parseDocumentReply(JSON.stringify({ ...docReply, dateOfBirth: "12 April 1990" })));
  assert.throws(() => parseDocumentReply("not json"));
});
