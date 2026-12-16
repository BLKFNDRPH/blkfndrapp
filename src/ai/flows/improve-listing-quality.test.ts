// The listing review against a stand-in for Unsloth's OpenAI-compatible API:
// fetch is replaced, so nothing here needs an Unsloth server.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { improveListingQuality, type ImproveListingQualityInput } from "./improve-listing-quality.ts";
import { forgetUnslothModel } from "../../lib/ai/unsloth.ts";

const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const draft: ImproveListingQualityInput = {
  title: "Solar kiosk for the market",
  description: "A solar-powered charging kiosk for the stallholders of the town market.",
  category: "Energy",
  fundingGoal: 500,
  imageUrl: `data:image/png;base64,${PICTURE}`,
};
const goodReply = {
  suggestions: ["Say how many stalls the kiosk serves."],
  flags: [],
  overallQualityScore: 72,
};

type Sent = { url: string; method?: string; headers: Headers; body: Record<string, any> | null };
let sent: Sent[];
const realFetch = globalThis.fetch;
const ENV = ["UNSLOTH_BASE_URL", "UNSLOTH_MODEL", "UNSLOTH_API_KEY"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const MODELS = [
  { id: "qwen3-vl-8b-GGUF", loaded: false },
  { id: "gemma-4-12b-it-GGUF", loaded: true },
];

/**
 * Unsloth lists MODELS at /v1/models and answers every chat with `content` as
 * the model's reply, or with `status` and an error.
 */
function unslothReplies(content: string, { status = 200, finishReason = "stop" } = {}) {
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, method: init?.method, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.endsWith("/v1/models")) return Response.json({ object: "list", data: MODELS });
    if (status !== 200) return Response.json({ error: { message: content } }, { status });
    return Response.json({
      object: "chat.completion",
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
    });
  };
}
const chats = () => sent.filter((s) => s.url.endsWith("/v1/chat/completions"));

beforeEach(() => {
  sent = [];
  forgetUnslothModel();
  for (const k of ENV) delete process.env[k];
  process.env.UNSLOTH_BASE_URL = "http://unsloth.test:8888/";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("one chat request to Unsloth with the draft, the picture and the reply schema, and the reply comes back", async () => {
  unslothReplies(JSON.stringify(goodReply));

  assert.deepEqual(await improveListingQuality(draft), goodReply);
  assert.deepEqual(sent.map((s) => s.url), ["http://unsloth.test:8888/v1/models", "http://unsloth.test:8888/v1/chat/completions"]);
  const [{ method, headers, body }] = chats();
  assert.equal(method, "POST");
  assert.equal(headers.get("authorization"), null, "no key unless UNSLOTH_API_KEY is set");

  assert.ok(body);
  assert.equal(body.model, "gemma-4-12b-it-GGUF", "unset UNSLOTH_MODEL means the loaded model");
  assert.equal(body.stream, false);
  assert.equal(body.enable_tools, false);
  assert.equal(body.messages.length, 1);
  const [message] = body.messages;
  assert.equal(message.role, "user");
  const [text, picture] = message.content;
  assert.equal(text.type, "text");
  assert.deepEqual(picture, { type: "image_url", image_url: { url: draft.imageUrl } }, "the picture goes as its data: URL");
  assert.match(text.text, /Title: Solar kiosk for the market\n/);
  assert.match(text.text, /Funding Goal: 500\n/);

  const { type, json_schema } = body.response_format;
  assert.equal(type, "json_schema");
  assert.equal(json_schema.name, "listing_review");
  assert.equal(json_schema.strict, true);
  const schema = json_schema.schema;
  assert.ok(text.text.includes(JSON.stringify(schema)), "the prompt carries the schema the output is held to");
  assert.equal(schema.$schema, undefined);
  assert.deepEqual(schema.required, ["suggestions", "flags", "overallQualityScore"]);
  assert.equal(schema.properties.suggestions.maxItems, 10);
  assert.deepEqual([schema.properties.overallQualityScore.minimum, schema.properties.overallQualityScore.maximum], [0, 100]);
});

test("the discovered model is asked for once, not on every review", async () => {
  unslothReplies(JSON.stringify(goodReply));
  await improveListingQuality(draft);
  await improveListingQuality(draft);
  assert.equal(sent.filter((s) => s.url.endsWith("/v1/models")).length, 1);
  assert.equal(chats().length, 2);
});

test("UNSLOTH_MODEL picks the model, UNSLOTH_API_KEY goes as a bearer token, and a /v1 base works", async () => {
  process.env.UNSLOTH_BASE_URL = "https://ai.example.test/v1/";
  process.env.UNSLOTH_MODEL = "qwen3-vl-8b-GGUF";
  process.env.UNSLOTH_API_KEY = "sk-unsloth-test";
  unslothReplies(JSON.stringify(goodReply));

  await improveListingQuality(draft);
  assert.deepEqual(sent.map((s) => s.url), ["https://ai.example.test/v1/chat/completions"], "no model lookup when UNSLOTH_MODEL is set");
  assert.equal(sent[0].body?.model, "qwen3-vl-8b-GGUF");
  assert.equal(sent[0].headers.get("authorization"), "Bearer sk-unsloth-test");
});

test("a reply that isn't JSON in the reply schema throws instead of reaching the dialog", async () => {
  const replies = {
    "not JSON": "Here is my review: looks good!",
    "score over 100": JSON.stringify({ ...goodReply, overallQualityScore: 150 }),
    "fractional score": JSON.stringify({ ...goodReply, overallQualityScore: 72.5 }),
    "no flags": JSON.stringify({ suggestions: [], overallQualityScore: 50 }),
    "a suggestion that isn't text": JSON.stringify({ ...goodReply, suggestions: [{ text: "x" }] }),
    "eleven suggestions": JSON.stringify({ ...goodReply, suggestions: Array(11).fill("More detail.") }),
  };
  for (const [what, content] of Object.entries(replies)) {
    unslothReplies(content);
    await assert.rejects(improveListingQuality(draft), Error, what);
  }
});

test("an empty reply throws with the finish reason, and an Unsloth error with its status and message", async () => {
  unslothReplies("", { finishReason: "length" });
  await assert.rejects(improveListingQuality(draft), /no text \(finish reason length\)/);

  unslothReplies("Invalid API key", { status: 401 });
  await assert.rejects(improveListingQuality(draft), /Unsloth answered 401: .*Invalid API key/);
});

test("without UNSLOTH_BASE_URL nothing is sent", async () => {
  delete process.env.UNSLOTH_BASE_URL;
  unslothReplies(JSON.stringify(goodReply));
  await assert.rejects(improveListingQuality(draft), /UNSLOTH_BASE_URL is not set/);
  assert.equal(sent.length, 0);
});

test("a picture in another format, or text past the cap, is refused before anything is sent", async () => {
  process.env.UNSLOTH_MODEL = "gemma-4-12b-it-GGUF";
  unslothReplies(JSON.stringify(goodReply));
  const bad: Record<string, Partial<ImproveListingQualityInput>> = {
    "no picture": { imageUrl: "" },
    "a web address": { imageUrl: "https://example.com/kiosk.png" },
    "AVIF": { imageUrl: `data:image/avif;base64,${PICTURE}` },
    "HEIC": { imageUrl: `data:image/heic;base64,${PICTURE}` },
    "not an image": { imageUrl: `data:application/pdf;base64,${PICTURE}` },
    "not Base64": { imageUrl: "data:image/png,rawbytes" },
    "a description of 10,001 characters": { description: "x".repeat(10_001) },
  };
  for (const [what, change] of Object.entries(bad)) {
    await assert.rejects(improveListingQuality({ ...draft, ...change }), Error, what);
  }
  for (const type of ["png", "jpeg", "webp", "gif"]) {
    await improveListingQuality({ ...draft, imageUrl: `data:image/${type};base64,${PICTURE}` });
  }
  assert.equal(sent.length, 4, "only the four accepted formats were sent");
});
