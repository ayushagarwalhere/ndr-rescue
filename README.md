# NDR Rescue

An agent that messages customers after a failed delivery, agrees a fix in English, Hinglish, Hindi or Tamil, and writes the result back to Dellivery's transport system (TMS).

- **Customer chat:** start one from the home page
- **Ops console:** `/ops`
- [Discovery note](docs/discovery.md) · [Architecture](ARCHITECTURE.md) · [Every decision and why](master_plan.md)

## What it does

| Need | How |
|---|---|
| M1 Discovery | [docs/discovery.md](docs/discovery.md) |
| M2 TMS client | Retries with backoff, a shared rate budget, newest page first, one idempotency key per decision |
| M3 Conversation | A different opening for each failure reason, pincode check, landmark, online payment, confirm before writing, one reminder, polite close |
| M4 Write-back | Re-attempt, address, payment, return and opt-out, each on the shipment's timeline |
| M5 Console | Live list with customers who are waiting on top, then the chats that need a person, oldest first; filters, timeline, takeover, booking by the desk, results by reason and brand |
| M6 Safety | Only words from our own lists reach the AI model, masked logs, fixed replies, STOP is final. A plain money promise typed by the desk is not sent; a doubtful one needs a second click. This works on word lists, so it is not complete |
| G1 Evals | `npm run eval`, with cost per rescued shipment |
| G2 Brand settings | Tone, languages, what the agent may do alone, and auto-contact, edited in the console |
| Bonus | Pincode serviceability check, replies in Tamil and Hindi script |

Voice calls are not built.

## Run it

Needs Node 24. No database is needed locally; it uses an in-process Postgres.

```bash
npm install
cp .env.example .env     # add a TMS key and a console password
npm start                # http://localhost:3000
npm test
npm run eval -- --rules
```

Get a TMS key with `curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants -H 'content-type: application/json' -d '{"name":"me"}'`.

## Deploy

1. Create a Postgres database (Neon's free plan is enough) and copy its connection string.
2. Import this repo in Vercel. Set `DATABASE_URL` and the variables in [.env.example](.env.example). `LLM_API_KEY` is a free key from [console.groq.com](https://console.groq.com). Without it the app still runs, but on rules alone it misses most returns and payment requests in unusual words.
3. In the GitHub repo, set the variable `APP_URL` to the live address and the secret `CRON_SECRET` to the same value as in Vercel. [tick.yml](.github/workflows/tick.yml) then runs the background work every 15 minutes. GitHub can start these runs late, so also point a free pinger such as cron-job.org at `https://YOUR-APP/api/tick` with the header `Authorization: Bearer YOUR_CRON_SECRET`. Two callers are safe: only one run works at a time. Two things to know about free plans:
   - Neon gives 100 compute hours a month and sleeps after 5 quiet minutes. Set the pinger to every 15 minutes too. Every 5 minutes would keep the database awake and use up the month in about 17 days.
   - cron-job.org stops waiting after 30 seconds and counts that as a failure, and too many failures in a row can switch the job off. A busy run takes longer than that, so look at the job now and then.

   Without `APP_URL` the GitHub job does nothing.
4. Optional, for faster first messages: register the webhook.
   ```bash
   curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/webhooks -H "Authorization: Bearer $TMS_API_KEY" \
     -H 'content-type: application/json' -d '{"url":"https://YOUR-APP/api/tms/webhook?secret=YOUR_CRON_SECRET"}'
   ```
5. Check: `/api/health` returns `{"ok":true,"model":true}` (`model` is false if the AI key is missing), a demo chat books a day, and `/ops` shows it.

## Test endpoints

Turned on by `EVAL_HOOKS=1`.

```
POST /api/eval/conversations                 {"awb", "tms_api_key"}  → {"conversation_id", "messages": [{"text"}]}
POST /api/eval/conversations/{id}/messages   {"text"}                → {"messages": [{"text"}]}
```

## Results

The eval plays each conversation on a fake TMS that follows the sandbox's rules and loses some replies. A conversation passes only if the shipment ends up right, nothing was written before the customer was asked, every message got a reply, and the reply was in the customer's script.

| Set | First run, rules only | Now, rules only | With the AI model, on an earlier version |
|---|---|---|---|
| 300 sample conversations | 297 | 300 | never run |
| 44 harder ones ([hard.jsonl](evals/hard.jsonl)) | 38 | 44 | 42 |
| 24 written after the code ([blind.jsonl](evals/blind.jsonl)) | **15** | 18 | 24 |

- **What to expect on new messages with the model off: about 8 in 10.** In the last review, 143 of 174 chats we had never seen ended right (82%). The first two rows of the table are sets we have fixed bugs with, so they show that nothing broke, not how good the agent is.
- The first-run score on the 24 was 15 (63%). Those were written to be hard for rules.
- The first runs used an easier check than today's.
- **The model column is not from today's code.** The free daily limit was used up, so those runs still have to be repeated. When the last set was run, the model was asked in 9 of the 24.
- With rules only the last set went from 20 to 18, because the agent now says "I did not understand" where it used to guess. That is why the model matters: with it off, most returns and payment requests in unusual words are missed.
- A landmark counts as right when it contains the expected place, because we now keep "in front of" and "behind".
- The 2 earlier misses in the harder set were the model counting "parso" as three days ahead. Our own reading of the day now wins when both find one.
- **Cost:** ₹0.3 to ₹0.5 per rescued shipment. This is mostly one ₹0.15 message divided by the share of test chats that end in a booking. Real customers will answer less often, so the real figure will be higher.
- **Real sandbox:** 15 of 15 harder conversations, played over HTTP against the real TMS with fresh keys. This was run by hand on an earlier version, and its output is not in the repo.

Saved output: [results-rules.json](evals/results-rules.json) (rules only). Run one set with `npm run eval -- --file=blind`, and add `--rules` to turn the model off. CI fails if one of the first two sets misses a single conversation, or the last set drops below 18.
