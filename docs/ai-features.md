# AI Features

## Overview

blkfndr uses one model server, an [Unsloth](https://unsloth.ai/docs/basics/api) server, through its OpenAI-compatible chat endpoint. All calls go through one client, [src/lib/ai/unsloth.ts](../src/lib/ai/unsloth.ts). Two features use it:

- **The listing review.** On the create-listing form, the **AI Suggestions** button sends the draft and its picture to a vision model in one `/v1/chat/completions` request. The builder gets back a quality score, suggestions, and any potential issues. The review is advice for the builder and nothing more. The result is not stored, admins never see it, and it does not gate launch, admin approval, or anything on-chain.
- **The risk reports' model findings.** The risk pipeline ([src/lib/risk/model.ts](../src/lib/risk/model.ts)) asks the same server, text only, for at most 5 findings about a listing. The model never sets the score: [src/lib/risk/rules.ts](../src/lib/risk/rules.ts) turns each finding into a fixed, small move. Without a server, reports are rules-only.

The project moved from Ollama to Unsloth on 16 Dec 2026.

Query analysis and sentiment tracking appear at the end of this page as design specs. Neither is implemented.

| Capability | State |
|---|---|
| Listing quality review (`improveListingQuality`) | Implemented |
| Risk-report model findings (`askModel`) | Implemented; off until `UNSLOTH_BASE_URL` is set |
| Query analysis | Not implemented — design spec |
| Sentiment tracking | Not implemented — design spec |

## What is implemented

| Piece | File | Role |
|---|---|---|
| Client | [src/lib/ai/unsloth.ts](../src/lib/ai/unsloth.ts) | `unslothChat()`: one chat request held to a JSON Schema. Picks the model, sends the key, and throws on a server error or an empty reply |
| Review | [src/ai/flows/improve-listing-quality.ts](../src/ai/flows/improve-listing-quality.ts) | The input and output schemas, the prompt, and `improveListingQuality()`, which calls the client and checks the reply |
| Risk findings | [src/lib/risk/model.ts](../src/lib/risk/model.ts) | `askModel()`: the risk prompt, text only, temperature 0 |
| Tests | [improve-listing-quality.test.ts](../src/ai/flows/improve-listing-quality.test.ts), [model.test.ts](../src/lib/risk/model.test.ts) | The requests and the reply checks against a stand-in for Unsloth's API, part of `npm test`. No server needed |
| Server Action | [src/app/actions.ts](../src/app/actions.ts) | `runImproveListingQuality()`, the only caller of the review |
| Form | [src/components/create/ListingForm.tsx](../src/components/create/ListingForm.tsx) | The **AI Suggestions** button on `/create-listing` |
| Result dialog | [src/components/create/AiAnalysisDialog.tsx](../src/components/create/AiAnalysisDialog.tsx) | Shows the score, suggestions and issues |

### Request path

```mermaid
flowchart LR
    A[ListingForm<br/>AI Suggestions] -->|title, description, category,<br/>fundingGoal, image data URI| B[runImproveListingQuality<br/>Server Action]
    B -->|requireCaller| C[improveListingQuality]
    C -->|prompt + picture,<br/>response_format: reply JSON Schema| D[Unsloth /v1/chat/completions<br/>vision model]
    D -->|JSON reply| C
    C -->|checked against the output schema| B
    B -->|result or null| E[AiAnalysisDialog<br/>or failure toast]
```

1. The builder picks a project image. The browser reads it into a base64 data URI. Without an image, the button shows "Add a picture first" and sends nothing.
2. The form sends the title, description, category, funding goal and image data URI to `runImproveListingQuality`.
3. The action calls `requireCaller()`, because every review costs GPU time. A signed-out caller gets `null`.
4. `improveListingQuality()` checks the input against the input schema. When `UNSLOTH_MODEL` is unset, the client first asks `GET /v1/models` for the loaded model, once per server. It then sends one `POST {UNSLOTH_BASE_URL}/v1/chat/completions` with:
   - one user message: a text part (the prompt, with the listing details and the reply's JSON Schema) and an `image_url` part carrying the picture's data URI;
   - `response_format: { type: "json_schema", json_schema: { name: "listing_review", strict: true, schema } }`;
   - `stream: false` and `enable_tools: false`.
5. It parses the model's reply as JSON and checks it against the output schema with zod before returning it. A reply that is not JSON, or does not fit, throws.
6. Any error is logged on the server as `AI analysis failed:` and returned as `null`. That covers a missing `UNSLOTH_BASE_URL`, input that does not fit, an Unsloth error, a timeout, and a reply that does not fit the schema. The form then shows "The quality check didn't answer".
7. On success, the dialog shows the score as a progress bar and `N/100`, then the suggestions. It shows a "Potential Issues" list only when `flags` is non-empty.

## Schemas

Copied from [src/ai/flows/improve-listing-quality.ts](../src/ai/flows/improve-listing-quality.ts). `z` is zod 4.

### Input

```typescript
/**
 * A picture as FileReader.readAsDataURL writes it, in one of the four common
 * web formats. AVIF and HEIC are refused here, before a request is made: the
 * model servers this has run on did not read them.
 */
const IMAGE_DATA_URI = /^data:image\/(?:png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/;

const TEXT_MAX = 10_000;

const ImproveListingQualityInputSchema = z.object({
  title: z.string().max(TEXT_MAX).describe('The title of the project listing.'),
  description: z.string().max(TEXT_MAX).describe('The detailed description of the project.'),
  category: z.string().max(200).describe('The category the project belongs to (e.g., Technology, Art, Charity).'),
  fundingGoal: z.number().describe('The total funding amount being sought for the project.'),
  imageUrl: z
    .string()
    .regex(IMAGE_DATA_URI, 'Expected a PNG, JPEG, WebP or GIF picture as a Base64 data URI')
    .describe("An image representing the project, as a data URI that must include a MIME type and use Base64 encoding. Expected format: 'data:<mimetype>;base64,<encoded_data>'."),
});
```

`TEXT_MAX` is well past every listing limit, so a draft that is over one still gets reviewed. It bounds what one press can send to the model.

The form accepts any `image/*`, but only PNG, JPEG, WebP and GIF reach the model. AVIF and HEIC get the failure toast, and no request is made. All four formats were read by the earlier Ollama setup; on Unsloth they have not been tried yet. Unsloth serves models through llama.cpp, whose image loader may not read WebP. If WebP fails, the reply is an error and the builder sees the toast.

What the form actually sends:

| Field | Source |
|---|---|
| `title`, `description` | The form fields as typed |
| `category` | The category picked from the form's list |
| `fundingGoal` | The form's goal, which is the sum of the milestone amounts. Whole token units, not stroops |
| `imageUrl` | A `data:` URI read from the selected file. Never an IPFS URL — the image is pinned to IPFS only at launch |

### Output

```typescript
const ImproveListingQualityOutputSchema = z.object({
  suggestions: z
    .array(z.string().describe('Specific suggestions for improving the listing.'))
    .max(10)
    .describe('A list of AI-powered suggestions to enhance the project listing.'),
  flags: z
    .array(z.string().describe('Potential issues or concerns identified in the listing.'))
    .max(10)
    .describe('A list of potential issues or concerns that need review.'),
  overallQualityScore: z
    .number()
    .int()
    .min(0)
    .max(100)
    .describe('An overall quality score (0-100) for the listing based on AI analysis.'),
});
```

The same schema does three jobs:
- **Grammar.** `z.toJSONSchema()` turns it into a JSON Schema, minus `$schema`. That schema goes to Unsloth as `response_format`, which the llama.cpp server under it turns into a grammar the model's output has to follow. Unsloth's docs don't describe `response_format`, so this has not been confirmed.
- **Prompt.** The prompt carries the schema too, with its descriptions, because the model never reads `response_format`.
- **Check.** zod checks the reply against the schema, so the bounds hold even where the grammar does not enforce them.

## Model and configuration

| Setting | Value |
|---|---|
| Server | `UNSLOTH_BASE_URL`, the server's root: e.g. `http://127.0.0.1:8888` for `npm run dev`, or `http://host.docker.internal:8888` from the Docker stack to Unsloth on the same host. A trailing `/v1` is fine. Unset turns the review off and makes risk reports rules-only |
| Key | `UNSLOTH_API_KEY`: the `sk-unsloth-…` key that `unsloth run` prints, or one made in Studio → Settings → API. Sent as `Authorization: Bearer`. Server-only — never prefix it `NEXT_PUBLIC_` |
| Model | `UNSLOTH_MODEL`: an `id` from `GET /v1/models`, e.g. `gemma-4-12b-it-GGUF`. Unset means the model the server has loaded, which the app asks for once and keeps. For the listing review it must read pictures: a GGUF with its vision projector (mmproj) |
| Tools | Off per request (`enable_tools: false`). Start the server with `--disable-tools` as well when it listens beyond loopback |
| Thinking | Not set per request; Unsloth's reasoning flags are server-start options. The answer is held to the schema either way |
| Retries and timeout | No retries. A 90-second timeout, because Cloudflare in front of blkfndr.com drops a request after 100 seconds: giving up first means the builder sees the form's toast, not an error from Cloudflare |
| Package | None. The client calls the REST API with `fetch` |

All three are runtime variables. In Docker, [docker-compose.yml](../docker-compose.yml) passes them to the app container, so setting or changing one needs a redeploy, not a rebuild. Compose also maps `host.docker.internal` to the Docker host, which Docker Desktop does by itself and Linux does not.

Starting the server on the Docker host so the container can reach it:

```
unsloth run --model unsloth/gemma-4-12b-it-GGUF:UD-Q4_K_XL -H 0.0.0.0 -p 8888 --disable-tools
```

It prints the endpoint and an API key: put the key in `UNSLOTH_API_KEY`. Keep port 8888 closed to the internet. The key is the only protection.

### Choosing a model

No timings have been measured on Unsloth yet. On the earlier Ollama setup (27 Oct 2026), Gemma 4 12B answered a review in 15–17 s once loaded, and 26B took about 45 s. Start with a 12B-class vision model at a 4-bit quant. Check that the first review after the server starts lands well inside 90 seconds.

### When `UNSLOTH_BASE_URL` is unset

The app starts and the review module imports normally. Each review then fails, before anything is sent, with:

```
UNSLOTH_BASE_URL is not set, so the listing review is off
```

The action catches this and returns `null`, so the builder sees "The quality check didn't answer". A risk run writes rules-only reports. Nothing else in the app depends on the server. [Deployment](deployment.md#ai-listing-review-does-nothing) lists the other errors and their fixes.

### Limits

- **Sign-in only.** There is no other rate limit or quota in the app.
- **Image size.** The image travels as base64 inside the Server Action request. Next.js caps Server Action bodies at 1 MB by default, and [next.config.js](../next.config.js) does not raise it. Base64 adds a third, so an image over roughly 750 KB pushes the request over the cap. Next.js refuses it with a 413 before the action runs.
- **No retry and no fallback.** One failed model call is one failed review.

## Local development

Start Unsloth on your machine (`unsloth run --model <repo>:<quant>`). Set `UNSLOTH_BASE_URL=http://127.0.0.1:8888` and the printed key as `UNSLOTH_API_KEY` in `.env.local`. `npm run dev` then sends **AI Suggestions** to your local server. `npm test` covers the requests and the reply checks without a server.

## Adding a feature

1. Create a file in `src/ai/flows/`. Define the input and output schemas with zod, and check the input against its schema. Call `unslothChat()` from [src/lib/ai/unsloth.ts](../src/lib/ai/unsloth.ts) with the output schema, putting the schema in the prompt as well. Check the reply against the output schema before returning it. Give the request a timeout under Cloudflare's 100 seconds.
2. Do not make it a `"use server"` module. Expose it only through a guarded Server Action or route handler, the way `runImproveListingQuality` does. Every exported async function in a `"use server"` file is a public endpoint, so the wrapper authenticates the caller, validates its input, and catches errors.
3. Bound every array in its schemas with `.max()`. [src/lib/zod-collections.test.ts](../src/lib/zod-collections.test.ts) fails on a zod collection in server code until it is listed there with its bound.
4. Never import it into a client component, other than its types with `import type`.

---

## Design specs (not implemented)

These sections describe possible features. None of the flows, files or contracts below exist in the codebase.

### Query analysis

**Not implemented — design spec.**

**Today:** search is a case-insensitive substring match, with no model involved. The header search ([src/components/layout/HeaderSearch.tsx](../src/components/layout/HeaderSearch.tsx)) loads `/api/projects` and matches each project's title and tagline. The `/projects?q=` page ([src/app/projects/page.tsx](../src/app/projects/page.tsx)) also matches the description.

**Purpose:** read the intent behind a search, such as a category, a place or a risk concern, so results rank by what the person meant rather than by literal text.

```mermaid
flowchart LR
    Q[Search query] --> N[Normalize]
    N --> I[Classify intent]
    I --> E[Extract entities]
    E --> R[Ranking hints]
    R --> O[Results]
```

Proposed contracts:

```typescript
interface QueryAnalysisInput {
  query: string;
  locale?: string;
}

interface QueryAnalysisOutput {
  normalizedQuery: string;
  intent: 'discover' | 'compare' | 'stake' | 'research' | 'other';
  entities: Array<{ type: 'category' | 'location' | 'risk'; value: string }>;
  confidence: number; // 0-1
  rankingHints: string[];
}
```

Guidance:

- Run it behind a guarded Server Action, like the listing review.
- Apply ranking hints as soft boosts, never as filters, so a bad answer cannot hide a project.
- Drop low-confidence entities instead of showing them.

### Sentiment tracking

**Not implemented — design spec.**

**Today:** the platform has no comments or project-update feed, so there is no text to classify yet. The nearest sources are milestone proof text and community feature requests.

**Purpose:** summarize how stakeholders feel about a project over time, as one signal for moderators alongside on-chain activity.

```mermaid
flowchart LR
    C[Stakeholder and builder text] --> P[Preprocess]
    P --> S[Classify sentiment]
    S --> T[Aggregate trend]
    T --> D[Moderation view]
```

Proposed contracts:

```typescript
interface SentimentTrackingInput {
  projectId: string;
  messages: Array<{
    id: string;
    authorRole: 'builder' | 'stakeholder' | 'admin';
    text: string;
    createdAt: string;
  }>;
}

interface SentimentTrackingOutput {
  projectId: string;
  overall: 'positive' | 'neutral' | 'negative';
  score: number; // -1 to +1
  trends: Array<{ window: '24h' | '7d' | '30d'; score: number }>;
  alerts: string[];
}
```

Guidance:

- Read it next to on-chain activity, never on its own.
- Never take a moderation action, such as hiding or locking a project, from a sentiment score alone. Those stay with the admins.
- Sentiment has no part in votes or releases. Those are decided by stakeholders on-chain.
