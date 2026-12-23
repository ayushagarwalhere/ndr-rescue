# Master plan: what we built, and why

This file explains the whole project from the start and records each decision: what we chose, why, and what we turned down. It is updated as the project changes.

## 1. The problem in plain words

- Online shops send parcels with **cash on delivery**: you pay when it arrives.
- Sometimes the courier cannot hand it over. That is an **NDR** (non-delivery report).
- If nobody fixes it, the parcel goes back to the shop. That is an **RTO** (return to origin) and costs ₹150 to ₹200.
- Most of these customers still want the parcel. They missed a call, or the address was wrong.
- So: message them quickly, agree a fix, and tell the courier's system.

The courier's system is the **TMS** (transport management system). We talk to it through an **API**, which means sending it web requests.

## 2. The parts

| File | Its one job |
|---|---|
| `lib/tms.js` | Talk to the TMS, politely and safely |
| `lib/parse.js` | Understand a customer's message with rules |
| `lib/llm.js` | Ask an AI model when the rules are unsure |
| `lib/replies.js` | Every sentence we can say, in four languages |
| `lib/agent.js` | Decide what to do next in a conversation |
| `lib/jobs.js` | Background work: new failures, reminders, unfinished writes |
| `lib/ops.js` | What the desk can see and do |
| `lib/app.js` | Match web addresses to the functions above |
| `lib/db.js` | The database tables |
| `lib/brands.js` | Settings for each brand |

## 3. What we learned by testing the TMS first

The docs are short, so we sent it requests and watched. Each finding changed the design.

| Finding | What it changed |
|---|---|
| Same idempotency key with new data: it answers "200 OK" and ignores the new data | One key per decision, and we compare the answer with what we asked for |
| It accepts a re-attempt after a return was confirmed | We block that and send it to the desk |
| Every test NDR made in the sandbox has the same phone number | STOP covers the phone in the pilot, but only the shipment in test runs |
| Switching to online payment does not close the NDR | After payment or an address fix, we still ask for a day |
| 429 means "too many calls" and says how many seconds to wait | We wait exactly that long |

## 4. Decisions

### D1. Rules first, AI model second
**Chose:** rules read every message. The model is asked only when the rules are unsure.
**Why:** most messages are simple ("kal shaam ko aana"). Rules are instant, free, and give the same answer every time. The service also keeps working when the model is down.
**Turned down:** the model for everything. It is slower, costs money on every message, and free plans have small limits.
**The price:** the word lists in `parse.js` need care, and new phrasing is often missed. On 24 messages written after the code was finished, rules alone got 15 right. So the model is not a nice extra: it is what handles people who write in their own way.

### D1b. A list of AI models, tried in order
**The problem:** the free Groq plan gave us 100 requests a day for each model. On the first try two models had none left.
**Chose:** `LLM_MODEL` holds several names. If one refuses, the next is asked. If all refuse, the rules' best guess goes to the confirm step, where the customer can correct it.
**Turned down:** paying for a bigger plan.

### D2. The AI model never writes to the customer
**Chose:** replies are fixed sentences in `replies.js`. The model only returns labels such as "wants delivery" with a date.
**Why:** last year a discount offer cost Dellivery money. If a model writes the replies, somebody will eventually trick it into promising a refund. If it cannot write replies, that cannot happen.
**The price:** replies sound less natural, and each new language needs its own sentences.

### D3. Addresses are never sent to the model
**Chose:** our own code reads addresses. Names, phones, pincodes and addresses are replaced with words like `[PHONE]` before any AI call.
**Why:** Legal said so twice.
**The price:** the address reader is the most complicated part of the code.

### D4. Nothing is written until the customer says yes
**Why:** a wrong day wastes a courier trip. Repeating it back catches our mistakes too: if we misread "parso", the customer sees the date and corrects it.
**The price:** one extra message.

### D5. Save the write first, then send it (an "outbox")
**The problem:** we send "book Friday", the TMS books it, and its answer gets lost. Did it work? If we send again, we may book twice. If we do not, we may not have booked at all.
**Chose:** save a row in our database first. Its id travels with the request as the **idempotency key**. If we send it again with the same key, the TMS sees it has done this already and does nothing.
**Turned down:** making the key from the day and slot. If a customer goes Friday → Saturday → Friday, the third request has the same key as the first, the TMS ignores it, and the courier comes on Saturday.

### D6. One message at a time per conversation
**The problem:** two "yes" messages arriving together could both book.
**Chose:** a lock kept in the database row, because several servers may be running at once.
**Turned down:** a lock in the program's memory, which other servers cannot see.

### D7. The rate limit is counted in the database
**Why:** 30 calls a minute is for the whole key, not for each server.
**Chose:** 8 calls at once, then one every 2.7 seconds.
**The price:** a burst of many chats on one key slows down. That is better than being blocked.

### D8. Poll, and use the webhook only as a hint
**Why:** Karan said the webhook drops events, so polling is what we rely on. When a webhook does arrive, we use only the AWB number and read the rest from the TMS, so a fake webhook cannot feed us false data.

### D9. Old failures are not messaged automatically
**Chose:** only failures from the last 2 hours are contacted. Older ones wait in the console.
**Why:** a new key starts with 2,000 old failures. Messaging people days later, when the parcel may already be on its way back, would confuse them and fill the desk's queue.

### D10. After a confirmed return, a person decides
**Why:** the parcel may already be moving. The TMS would accept a new booking, but it could be a lie to the customer.

### D11. Anger is not STOP
"Stop wasting my time" is anger: one polite reply, then silence, and they can still come back. "Stop messaging me" is an opt-out, and it is final. Mixing them up would either annoy people or lose customers who still want the parcel.

### D12. Few tools
**Chose:** Node.js, Postgres, plain HTML pages. One library runs in production (`pg`).
**Why:** every line has to be explained in the walkthrough. A framework would add code nobody here wrote.
**Turned down:** React, an agent framework, a queue service. Nothing here needs them.

### D13. We test the result, not the words
**Chose:** the eval plays each conversation and then looks at the shipment in the TMS.
**Why:** an agent can say "Done!" and have written nothing. Only the TMS shows what the courier will do.
**Being honest about it:** the 300 samples repeat a few patterns, so 300 out of 300 means less than it sounds. We wrote 44 harder ones, and used them to fix bugs, so they are not a blind test either. Then we wrote 24 more after the code was done. Rules alone scored 15. That low number was the most useful one: it showed real bugs (house number "14/2" read as 14 February, "maybe 2" read as 2 May, "take me off this list" not treated as STOP). After fixes: 20 with rules, 24 with the model.

### D14. "Rescued" means agreed, not delivered
The sandbox never says if a parcel was delivered. We count a rescue when the customer agreed and the TMS accepted. Real success needs courier data.

### D15. No voice calls
It is a bonus, costs money for each call, and a weak version would look bad. The time went into not booking twice.

## 5. What was built, in order

1. Read the brief, tested the TMS, wrote down its traps.
2. Database and TMS client, tested against a fake TMS that loses replies.
3. Message reader. First run on the 300 samples: 28 missed. Most were "2nd Cross" in an address read as a date.
4. Conversation agent, reminders, desk actions.
5. Evals. First full run: 297 of 300, and 38 of 44 on the harder set. It showed that "yes, send it back" was not taken as a yes. Fixed.
6. Chat page, console, home page, tried in a real browser against the real sandbox.
7. Tests with a stand-in AI model that prove no personal data is sent to it.
8. Connected a free Groq model, wrote the 24 new messages, fixed what they showed.

## 6. Still to do

- Deploy with a hosted Postgres, then run the evals against the live link.
- Run the 300 samples and the harder set with the model on. The free daily limit was too small to do it on the first day.
- Before real customers: quiet hours, named logins, encrypted TMS keys, real WhatsApp.
