# NDR Rescue

NDR Rescue helps customers resolve failed deliveries by chat and writes confirmed decisions back to Dellivery's transport management system (TMS). It supports English, Hinglish, Hindi, and Tamil.

## Live deployment

- **App:** [ndr-rescue-one.vercel.app](https://ndr-rescue-one.vercel.app/)
- **Operations console:** [ndr-rescue-one.vercel.app/ops](https://ndr-rescue-one.vercel.app/ops)
- **Health check:** [ndr-rescue-one.vercel.app/api/health](https://ndr-rescue-one.vercel.app/api/health)
- **Database:** Neon project `nameless-surf-40005725`

The production health endpoint was checked on 2026-12-27 and returned `{"ok":true,"model":true}`. The `model` field reports whether an LLM is configured; it does not guarantee that the provider is available or below its rate limits.

## What it does

- Starts customer chats for delivery failures and responds with fixed, localized templates.
- Collects a delivery date, time slot, address correction, online payment choice, return, or opt-out.
- Requires confirmation before writing a customer decision to the TMS.
- Retries TMS writes with idempotency keys and records unfinished work in an outbox.
- Provides a desk console for searching conversations, reviewing timelines, taking over chats, and making approved updates.
- Uses an LLM only to classify messages that the rules cannot confidently understand. The model does not write customer-facing replies; rules validate the classification before it can change a decision.
- Masks customer details in LLM prompts and application logs.

Voice calls are not supported. The word-list and masking safeguards reduce risk but are not a complete guarantee.

See [architecture](ARCHITECTURE.md), [discovery](docs/discovery.md), and [project decisions](master_plan.md) for more context.

## Run locally

Requires Node.js 24 or newer.

```sh
npm install
cp .env.example .env
npm start
```

In PowerShell, use `Copy-Item .env.example .env` instead of `cp`. The local server listens on `http://localhost:3000`. Local development uses PGlite, an in-process Postgres database stored in `.data/`; no local database server is required.

Set `TMS_API_KEY` in `.env` to use the TMS-backed demo and pilot flows. A sandbox key can be created with:

```sh
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants \
  -H 'content-type: application/json' \
  -d '{"name":"my-tenant"}'
```

Do not commit `.env` or share its values.

## Production configuration

The app is deployed to Vercel and uses Neon Postgres. The project requires Node.js 24 or newer. [vercel.json](vercel.json) configures the API function, routing, response headers, and Singapore region.

Set production variables in Vercel's project settings:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Required in production. Use the pooled Postgres connection string from Neon. |
| `TMS_API_KEY` | TMS credential used for pilot and demo operations. |
| `OPS_PASSWORD` | Password for the `/ops` console. |
| `CRON_SECRET` | Bearer token protecting `/api/tick` and the optional TMS webhook. |
| `TMS_BASE_URL` | TMS API base URL; defaults to the sandbox endpoint in `.env.example`. |
| `LLM_API_KEY` | Optional model provider key. Without it, the app uses rules only. |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_REASONING` | Optional OpenAI-compatible model endpoint and configuration; see `.env.example`. |
| `EVAL_HOOKS` | Set to `1` only when the evaluation endpoints are needed; otherwise keep them disabled. |
| `REMINDER_MINUTES`, `HANDOFF_MINUTES`, `AUTO_CONTACT_HOURS`, `OWNER_HOURS` | Optional conversation and operations timing settings. |

The Neon CLI setup added `neon.ts` and the Neon config/environment dependencies. `DATABASE_URL_UNPOOLED`, when available, is useful for direct database tasks but is not the app's runtime connection.

## Background jobs

The [tick workflow](.github/workflows/tick.yml) runs reminders, NDR polling, and unfinished writes on a 15-minute schedule. It skips the job when the repository variable `APP_URL` is empty.

In GitHub, open **Settings → Secrets and variables → Actions** and configure:

- Repository **variable** `APP_URL`: `https://ndr-rescue-one.vercel.app` (no trailing slash; the workflow appends `/api/tick`).
- Repository **secret** `CRON_SECRET`: the same value as the production `CRON_SECRET` in Vercel.

The workflow can also be started manually from **Actions → tick → Run workflow**. GitHub scheduled runs can start late, so configure a second pinger such as cron-job.org:

- URL: `https://ndr-rescue-one.vercel.app/api/tick`
- Method: `GET`
- Header: `Authorization: Bearer <the same CRON_SECRET>`
- Schedule: every 15 minutes

Both callers are safe: only one tick runs at a time. Neon can sleep after five quiet minutes, so avoid a five-minute pinger interval if you need to conserve the free plan's monthly compute allowance. Some free pingers stop waiting after 30 seconds, while a busy tick can take longer; check the pinger's status periodically.

For faster first-message delivery, register the optional TMS webhook. Keep the TMS key and cron secret out of source control:

```sh
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/webhooks \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"url":"https://ndr-rescue-one.vercel.app/api/tms/webhook?secret=YOUR_CRON_SECRET"}'
```

## Evaluation endpoints

The evaluation API is available only when `EVAL_HOOKS=1`. Use a sandbox TMS key:

```text
POST /api/eval/conversations
{"awb":"...","tms_api_key":"..."}
→ {"conversation_id":"...","messages":[{"text":"..."}]}

POST /api/eval/conversations/{id}/messages
{"text":"..."}
→ {"messages":[{"text":"..."}]}
```

Disable the hooks in production when they are not in use.

## Tests and evaluation

Run the test suite with:

```sh
npm test
```

The tests use an in-process mock TMS and PGlite. CI also runs the suite against Postgres 17. On pushes and pull requests, [.github/workflows/test.yml](.github/workflows/test.yml) runs the tests and the rules-only evaluation on Node.js 24.

### Validation performed on 2026-12-27

| Check | Result |
|---|---:|
| `npm test` | **121 passed, 0 failed** |
| Focused parser and outbox regression tests (`node --test --test-isolation=none test/parse.test.js test/agent.test.js`) | **52 passed, 0 failed** |
| Rules-only sample set | **300/300** |
| Rules-only hard set ([hard.jsonl](evals/hard.jsonl)) | **44/44** |
| Rules-only blind set ([blind.jsonl](evals/blind.jsonl)) | **24/24** |
| `git diff --check` | **Passed** |

The full rules-only results are saved in [evals/results-rules.json](evals/results-rules.json). Re-run them with:

```sh
node --env-file-if-exists=.env evals/run.js --rules --save=rules
```

Run just the blind set with:

```sh
node --env-file-if-exists=.env evals/run.js --rules --file=blind
```

An LLM-enabled evaluation was also attempted against the current code, but the provider returned HTTP 429 rate-limit responses. Those mixed fallback/model scores are not a clean LLM benchmark and are not reported as such. Re-run without `--rules` when the provider quota is available; evaluation calls may use the configured model API key.

The evaluation harness plays conversations against a fake TMS that can lose replies. It checks the final shipment state, confirmation before writes, replies, and language/script. These scripted sets are regression checks, not a guarantee of production accuracy. An earlier review reported 143 correct outcomes out of 174 unseen chats (82%); real-world performance can vary.

## Results and limitations

- The latest rules-only benchmark passes all three included sets, including the blind cases for unusual return and prepaid requests.
- Historical model results (42/44 hard and 24/24 blind) came from an earlier version and should not be compared directly with the current code.
- Historical sandbox estimates were ₹0.30–₹0.50 per rescued shipment; actual costs depend on TMS usage, customer response rates, and model usage.
- A configured LLM may still be unavailable or rate-limited. In that case the app falls back to its rules.
- Money-related requests are not automatically promised or approved. Some cases require desk review.
