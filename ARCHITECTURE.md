# Architecture

```mermaid
flowchart LR
  TMS[(TMS sandbox)] -- "poll pages / webhook hint" --> Jobs[lib/jobs.js]
  Jobs --> Agent[lib/agent.js]
  Chat[Customer web chat] <--> Agent
  Eval[Eval endpoints] <--> Agent
  Agent --> Rules[lib/parse.js + phrases.js: rules]
  Rules -- "unsure, masked text" --> Model[lib/llm.js: AI model]
  Agent --> Replies[lib/replies.js: fixed sentences]
  Agent --> Outbox[lib/writes.js: outbox table]
  Outbox -- "retries, same key" --> Client[lib/tms.js]
  Client --> TMS
  Desk[Ops console] <--> Ops[lib/ops.js] --> Agent
  Ops --> Outbox
```

Node.js without a framework, Postgres, and plain HTML pages. `lib/app.js` is one request handler: Vercel runs it through `api/index.js`, and `dev-server.js` runs it locally.

## One customer message, step by step

1. **Save.** The message is stored before anything else.
2. **Lock.** `withLock` lets one message per conversation through at a time, using a row in Postgres, so it also works across servers. A second message waits up to 110 seconds, which is longer than the first can take, so a STOP sent while the TMS hangs still counts. The lock expires after 200 seconds if a server dies, and a server only releases its own lock.
3. **Read.** `parse()` finds language, day, slot, address and intent with rules. It returns `sure: false` when it is guessing: two days in one message, an "if", or several words it does not know.
4. **Ask the model, only if unsure.** `classify()` sends masked text and gets back labels, a date and a slot. Code checks each field, and if the rules also found one clear day, the rules' day is used. A message with "stop" in it is never taken as a yes, whatever the model says. `LLM_MODEL` is a list: if one model refuses, the next is asked, for 12 seconds in total. If all fail, the rules' best guess is used.
5. **Safety first.** STOP wins over anything else in the message: "Who is this? STOP" and "come tomorrow. STOP" are both STOP. If the same message also asked for a delivery, the desk is told, because we may not write back. The one exception is a request with a limit in it, such as "don't text me before 10, come tomorrow": we carry on and repeat how to stop. A bus stop in an address is not a STOP. A STOP counts even when the chat is over its message limit. If a person from the desk owns the chat, the agent stays quiet.
6. **Draft.** A word like "subah" (morning) decides the part of the day; a bare "8 baje" (8 o'clock) never overrules it. What the customer asked for is merged into `draft`. Days are checked against the TMS rules, and pincodes against the pincode endpoint. If the brand does not allow the agent to do this, the chat goes to the desk.
7. **Confirm.** When nothing is missing, the whole draft is repeated back. Nothing has been written yet.
   If we do not know the town of a new pincode, a village or post office named in the address is used, or else we ask for it once. If the customer still only says yes, we save the address and the desk is asked to check the town.
8. **Write.** On a yes, `decide()` saves each change and sends it. `announce()` then tells the customer what really happened: done, waiting, or refused.

If the server dies between 1 and 8, the customer's message is waiting without an answer. The first background run after 5 minutes hands the chat to the desk. A STOP is different: the customer is silent from that moment, and `/api/tick` tells the TMS if we had not yet.

## Writing exactly once

The TMS sometimes saves a write and loses the reply. Tests on the sandbox also showed that a repeated idempotency key returns the **first** answer again, even if the shipment has changed since, and ignores new data.

- Each decision gets a row in `writes`, saved **before** the call. Its id is the idempotency key. If one yes means two changes, both rows are saved in one statement.
- Retries of that decision reuse the key, so the TMS applies it once.
- A new decision gets a new row and a new key, so a real change is never swallowed. This is why the key is not a hash of the day and slot: Friday → Saturday → Friday would reuse the first key and stay on Saturday.
- A new decision cancels an older one that is still waiting. If the desk books Friday while Thursday is stuck, Thursday is not sent again. A "no" or a change of mind from the customer does the same: the waiting update is taken back before anything new is agreed.
- Only an answer from the TMS can mark an update as refused. If our own code or database fails in between, the row stays `pending` and is tried again.
- The TMS may have taken the cancelled one without telling us. So if this chat asked for the same kind of change before, we read the shipment first, and send nothing if it already shows what we want.
- STOP is sent before anything else that is waiting, so a stuck booking cannot hold it up. An address is sent before its day.
- A slot that is over by the time of the retry is not booked. The customer is asked for another.
- After any retry we read the shipment itself, because the answer may be the old one. It must match what we asked for.
- If our copy already shows the wanted result, we read the shipment once to be sure, and then send nothing.
- If the TMS refuses an address, the day saved with it is not booked. Otherwise the courier would go to the old address.
- If retries run out, the row stays `pending` and the customer is told. `/api/tick` sends it again with the same key and tells the customer the result. If the customer writes first, we try again right then.
- If the customer has asked for something newer while the old update was waiting, we tell them what was booked and ask about the newer wish again. Updates with the fewest tries go first, so one broken shipment cannot block the others.

## Rate limit

30 calls a minute per key. The budget is a row in Postgres because several server instances share it: 8 calls at once, then one every 2.7 seconds. 8 + 60 ÷ 2.7 = 30, so no minute goes over. On a 429 every instance waits for `Retry-After`. Reading the feed and first messages only use calls while at least half of the burst is free, so a customer who is chatting does not queue behind them. When many chats start at once they may queue at most 15 seconds ahead, so a "yes" still gets its turn.

## Background work

`/api/tick` runs one at a time: hand quiet chats to the desk, send reminders, read the feed, contact new failures, finish waiting writes. Each step has its own time limit.

New failures join the end of the feed, so the last page is read on every run. Three more pages are walked each time to catch anything missed. We compare NDR ids and not AWBs, because a second failed attempt is a new NDR for the same parcel. If the first chat is still open, the new failure is added to it, and if the customer is not in the middle of something they get the question that fits the new reason. Otherwise a new chat starts.

One run can contact about 30 customers. A failure from after we started that we saw too late for an automatic message (over 2 hours) goes to the desk. The backlog from before we started does not.

## Conversation states

`new` → `open` → `confirming` → `done`. `closed` means a polite close after abuse; the customer can still come back. `opted_out` is final. Separate from the state, `needs_human` says why the desk should look, and `owner` says who took over. An owner who leaves a chat alone for 4 hours loses it, and it goes back to the whole desk. This also covers a resolved chat where the customer wrote again.

## Safety

| Rule | Where it is enforced |
|---|---|
| No promises of money | The agent only sends sentences from `replies.js`; the model's output is never shown. Desk staff type freely, but a plain promise ("you will get a refund") is not sent at all. A message that only mentions money ("we cannot give refunds") needs a second click and is recorded with their name. This works on word lists, so an unusual wording can still get past it. An address with money words from those lists is not repeated in our replies. |
| No personal data to the model | `maskedMessage()` in `llm.js` is an allow-list: only words in `words.js` and our own word lists are sent. Everything else becomes `[WORD]`. Numbers become `[NUMBER]`, except small ones that are clearly a time or a count of days. |
| No personal data in logs | We log ids and codes, never messages, model answers or AWBs, and `log()` masks phones, pincodes, emails and keys in error text |
| STOP is final | `send()` refuses opted-out customers, desk included. If the TMS refuses the opt-out, we still stay silent and the desk is told. |
| TMS keys stay private | Never returned by an endpoint. Stored unencrypted in the database: fine for a sandbox, encrypt for production. |
| No flooding or guessing | 40 messages a minute per chat (120 on the test endpoints), 10 demo chats an hour per visitor and 200 in all, 30 wrong passwords or 20 wrong cron secrets in 10 minutes per visitor |

**What masking cannot catch:** a name or place made of ordinary words from our lists, such as "Hope" or the "Town" in "Model Town". The customer's own name is always hidden, and so is the word after "my name is". A Tamil name that is an ordinary word plus a normal ending can also pass.

Names, phones and addresses are stored in our own database, because the desk needs them. The timeline shows address changes for the same reason.

**Opt-out scope.** In the pilot, STOP covers the phone number (its last 10 digits) and every other order on it, now or later, and the TMS is told for each one. In demo and test chats it covers only that shipment, because every NDR created in the sandbox has the same phone number and one STOP would silence everyone else's demo.

## Cost

`withCost()` in `lib/ops.js` = opening messages and reminders × WhatsApp fee, plus AI tokens × price, divided by rescues. The prices (₹0.15 per message, $0.10 and $0.50 per million tokens, ₹90 to the dollar) are **assumptions** to be replaced with real invoices through env variables. Desk salaries and hosting are not included.

## Known limits

- The chat link works for anyone who has it. The id is random, but a real channel would check the phone.
- One shared console password, and people type their own name. Signing in swaps the password for a token that lasts 12 hours; changing the password ends every session.
- The webhook address holds the cron secret, because the TMS cannot send headers. It can show up in access logs, so change it if those are shared.
- There is no overall limit on password guesses from many addresses, because it would let an attacker lock the desk out. Use a long password.
- "If it rains, Saturday, otherwise tomorrow" needs the model. With rules only, the customer has to correct the day at the confirm step.
- The database schema is created on start. A new column needs an `alter table` line in `lib/db.js`; there is no migration tool.
- Background work is only as punctual as whatever calls `/api/tick`. GitHub's schedule can run late, so use a second caller for real customers (see the README).
- The timeline shows what we did. Changes someone makes directly in the TMS show up only as the new shipment state.
- Other languages get English.
- An address with no commas and no familiar words may be split in the wrong place. The confirm step shows it to the customer.
- We know the cities of about 50 pincode areas. Elsewhere the town comes from the address or the customer. If they do not name it, the TMS keeps its old city next to the new pincode until the desk corrects it.
- The rules find what a message means from word lists. On messages nobody had tried before they were right in 82% of chats. The AI model is there for the rest.
- "Ruk jao" (wait, or stop) alone is not taken as STOP.
