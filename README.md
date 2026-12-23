# NDR Rescue

An agent that messages customers after a failed delivery, agrees a fix in English, Hinglish, Hindi or Tamil, and writes the result back to Dellivery's transport system (TMS).

- **Customer chat:** start one from the home page
- **Ops console:** `/ops`
- [Discovery note](docs/discovery.md) · [Architecture](ARCHITECTURE.md) · [Every decision and why](master_plan.md)

## What it does

| Need | How |
|---|---|
| M1 Discovery | [docs/discovery.md](docs/discovery.md) |
| M2 TMS client | Retries with backoff, a shared rate budget, saved page position, one idempotency key per decision |
| M3 Conversation | A different opening for each failure reason, pincode check, landmark, online payment, confirm before writing, one reminder, polite close |
| M4 Write-back | Re-attempt, address, payment, return and opt-out, each on the shipment's timeline |
| M5 Console | Live list, filters, timeline, takeover, booking by the desk, metrics |
| M6 Safety | Masked prompts and logs, fixed replies, STOP is final |
| G1 Evals | `npm run eval`, with cost per rescued shipment |
| G2 Brand settings | Tone, languages, online payment and auto-contact, edited in the console |
| Bonus | Pincode serviceability check, replies in Tamil and Hindi script |

Voice calls are not built.

## Run it

Needs Node 22 or newer. No database is needed locally; it uses an in-process Postgres.

```bash
npm install
cp .env.example .env     # add a TMS key and a console password
npm start                # http://localhost:3000
npm test
npm run eval -- --rules
```

Get a TMS key with `curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"me"}'`.

To deploy: set the variables in `.env.example` on Vercel with a Postgres `DATABASE_URL`. A cron must call `/api/tick` every few minutes with `Authorization: Bearer $CRON_SECRET`; [.github/workflows/tick.yml](.github/workflows/tick.yml) does this.

## Test endpoints

Turned on by `EVAL_HOOKS=1`.

```
POST /api/eval/conversations                 {"awb", "tms_api_key"}  → {"conversation_id", "messages": [{"text"}]}
POST /api/eval/conversations/{id}/messages   {"text"}                → {"messages": [{"text"}]}
```

## Results

Scored on what reached a fake TMS that follows the sandbox's rules and loses some replies, not on what the agent said.

| Set | First run, rules only | Now, rules only | Now, with the AI model |
|---|---|---|---|
| 300 sample conversations | 297 | 300 | not run |
| 44 harder ones ([hard.jsonl](evals/hard.jsonl)) | 38 | 43 | not run |
| 24 written after the code ([blind.jsonl](evals/blind.jsonl)) | **15** | 20 | 24 |

The first-run score on the last set is the fairest guide to new messages with the model off. After it we fixed the bugs it showed, so it is no longer blind. The model run used `qwen/qwen3.8-27b`, which was asked in 10 of the 24 conversations.

Run one set with `npm run eval -- --file=blind`, and add `--rules` to turn the model off.
