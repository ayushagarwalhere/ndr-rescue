# Architecture

```mermaid
flowchart LR
  TMS[(TMS sandbox)] -- "poll pages / webhook hint" --> Jobs[lib/jobs.js]
  Jobs --> Agent[lib/agent.js]
  Chat[Customer web chat] <--> Agent
  Eval[Eval endpoints] <--> Agent
  Agent --> Rules[lib/parse.js: rules]
  Rules -- "unsure, masked text" --> Model[lib/llm.js: AI model]
  Agent --> Replies[lib/replies.js: fixed sentences]
  Agent --> Outbox[(writes table)]
  Outbox -- "retries, same key" --> Client[lib/tms.js]
  Client --> TMS
  Desk[Ops console] <--> Ops[lib/ops.js] --> Agent
```

Node.js without a framework, Postgres, and plain HTML pages. `lib/app.js` is one request handler: Vercel runs it through `api/index.js`, and `server.js` runs it locally.

## One customer message, step by step

1. **Lock.** `withLock` lets one message per conversation through at a time, using a row in Postgres, so it also works across servers. The lock expires after 150 seconds if a server dies.
2. **Read.** `parse()` finds language, day, slot, address and intent with rules. It returns `sure: false` when it is guessing, for example when two days are mentioned.
3. **Ask the model, only if unsure.** `classify()` sends masked text and gets back labels, a date and a slot. Code checks each field. Free plans limit each model separately per day, so `LLM_MODEL` is a list and the next one is tried when one fails. If all fail, the rules' best guess is used.
4. **Safety first.** STOP is handled before anything else. If a person from the desk owns the chat, the agent stays quiet.
5. **Draft.** What the customer asked for is merged into `draft`. Days are checked against the TMS rules, and pincodes against the pincode endpoint.
6. **Confirm.** When nothing is missing, the whole draft is repeated back. Nothing has been written yet.
7. **Write.** On a yes, `execute()` sends each change through the outbox, then tells the customer it is done.

## Writing exactly once

The TMS sometimes saves a write and loses the reply. Tests on the sandbox also showed that reusing an idempotency key with *different* data returns 200 and silently ignores the new data.

- Each decision gets a row in `writes`, saved **before** the call. Its id is the idempotency key.
- Retries of that decision reuse the key, so the TMS applies it once.
- A new decision gets a new row and a new key, so a real change is never swallowed. This is why the key is not a hash of the day and slot: Friday → Saturday → Friday would reuse the first key and stay on Saturday.
- If the shipment already shows what we want, nothing is sent.
- A 200 is not trusted on its own. The returned shipment must match what we asked for.
- If retries run out, the row stays `pending`, the customer is told, and `/api/tick` finishes it later with the same key.

## Rate limit

30 calls a minute per key. The budget is a row in Postgres because several server instances share it: 8 calls at once, then one every 2.7 seconds, which stays under 30 in any minute. On a 429 every instance waits for `Retry-After`. A background run reads at most 5 pages, to leave room for live chats.

## Conversation states

`new` → `open` → `confirming` → `done`. `closed` means a polite close after abuse; the customer can still come back. `opted_out` is final. Separate from the state, `needs_human` says why the desk should look, and `owner` says who took over.

## Safety

| Rule | Where it is enforced |
|---|---|
| No promises of money | `replies.js` holds every sentence. The model's output is never shown. |
| No personal data to the model | `maskedMessage()` in `llm.js`; addresses are read only by `parse.js` |
| No personal data in logs | `log()` masks text fields, and we log ids and codes, not messages |
| STOP is final | `send()` is the only way out, and refuses opted-out customers, desk included |
| TMS keys stay private | Never returned by an endpoint. Stored unencrypted in the database: fine for a sandbox, encrypt for production. |

Names, phones and addresses are stored in our own database, because the desk needs them.

**Opt-out scope.** In the pilot, STOP covers the phone number. In test runs through `/api/eval` it covers only that shipment, because every NDR created in the sandbox has the same phone number and one STOP would silence all later tests.

## Costs

`withCost()` in `lib/ops.js` = opening messages and reminders × WhatsApp fee, plus AI tokens × price, divided by rescues. The prices (₹0.15 per message, $0.10 and $0.50 per million tokens, ₹90 to the dollar) are **assumptions** to be replaced with real invoices through env variables. Desk salaries and hosting are not included.

## Known limits

- The chat link works for anyone who has it. The id is random, but a real channel would check the phone.
- One shared console password. No rate limit on wrong guesses.
- Other languages get English.
- An address with no commas and no familiar words may be split in the wrong place. The confirm step shows it to the customer.
- With no address on file for a city we do not know, the city stays the one from the shipment.
