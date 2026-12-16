/**
 * The one way the app talks to a model: an Unsloth server's OpenAI-compatible
 * chat endpoint (`unsloth run`, or Unsloth Studio with its external API on).
 *
 *   UNSLOTH_BASE_URL  e.g. http://host.docker.internal:8888 (a trailing /v1 is fine)
 *   UNSLOTH_API_KEY   an sk-unsloth-… key from Studio → Settings → API, sent as a bearer token
 *   UNSLOTH_MODEL     the model id from GET /v1/models; unset means the loaded one
 *
 * Every reply is asked for as JSON held to a schema (response_format
 * json_schema, which llama-server under Unsloth turns into a grammar), and the
 * caller checks it again with zod, so the bounds hold even where the grammar
 * does not enforce them.
 *
 * Self-contained (zod only, relative imports) so node --test can load it.
 */

import { z } from "zod";

export type ChatPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export type ChatRequest = {
  /** The user message: plain text, or text and pictures as data: URLs. */
  content: string | ChatPart[];
  /** The reply's JSON Schema, without $schema. */
  schema: Record<string, unknown>;
  /** A short name for the schema, [a-z0-9_-]. */
  schemaName: string;
  temperature?: number;
  timeoutMs: number;
};

const ChatReply = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable().optional() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1)
    .max(16),
});

const ModelList = z.object({
  data: z.array(z.object({ id: z.string(), loaded: z.boolean().optional() })).max(500),
});

/** The server's root, without a trailing slash or /v1. Null when unset. */
export function unslothBase(): string | null {
  const raw = process.env.UNSLOTH_BASE_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "").replace(/\/v1$/, "");
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const key = process.env.UNSLOTH_API_KEY?.trim();
  if (key) h.authorization = `Bearer ${key}`;
  return h;
}

async function errorText(res: Response): Promise<string> {
  return (await res.text()).slice(0, 500);
}

let discovered: { base: string; id: string } | null = null;

/**
 * UNSLOTH_MODEL, or else the model the server has loaded (the first one listed
 * when none says so), asked once per server and kept.
 */
export async function unslothModel(base: string, timeoutMs: number): Promise<string> {
  const set = process.env.UNSLOTH_MODEL?.trim();
  if (set) return set;
  if (discovered?.base === base) return discovered.id;

  const res = await fetch(`${base}/v1/models`, { headers: headers(), signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Unsloth answered ${res.status} to /v1/models: ${await errorText(res)}`);
  const { data } = ModelList.parse(await res.json());
  const model = data.find((m) => m.loaded) ?? data[0];
  if (!model) throw new Error("Unsloth has no model to serve: load one, or set UNSLOTH_MODEL");
  discovered = { base, id: model.id };
  return model.id;
}

/** Forget the discovered model (tests, or after the server swaps models). */
export function forgetUnslothModel(): void {
  discovered = null;
}

/**
 * One chat request, not streamed. Returns the model id used and the reply's
 * text, which the caller parses. Throws on any server error or an empty reply.
 */
export async function unslothChat(base: string, req: ChatRequest): Promise<{ model: string; content: string }> {
  const model = await unslothModel(base, req.timeoutMs);
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: headers(),
    signal: AbortSignal.timeout(req.timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
      // Unsloth turns tools on by default; a review never needs them.
      enable_tools: false,
      response_format: {
        type: "json_schema",
        json_schema: { name: req.schemaName, strict: true, schema: req.schema },
      },
      messages: [{ role: "user", content: req.content }],
    }),
  });
  if (!res.ok) throw new Error(`Unsloth answered ${res.status}: ${await errorText(res)}`);

  const [choice] = ChatReply.parse(await res.json()).choices;
  const content = choice.message.content ?? "";
  if (!content) throw new Error(`Unsloth returned no text (finish reason ${choice.finish_reason ?? "none"})`);
  return { model, content };
}
