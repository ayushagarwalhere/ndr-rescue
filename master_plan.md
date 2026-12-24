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
| `lib/phrases.js` | The phrases we know, one list per meaning |
| `lib/parse.js` | Understand a customer's message with rules, using those lists |
| `lib/llm.js` | Ask an AI model when the rules are unsure |
| `lib/replies.js` | Every sentence we can say, in four languages |
| `lib/words.js` | Everyday words that are safe to show the AI model |
| `lib/agent.js` | Decide what to do next in a conversation |
| `lib/writes.js` | Save each change, send it to the TMS once, keep it if the TMS is down |
| `lib/jobs.js` | Background work: new failures, reminders, unfinished writes |
| `lib/ops.js` | What the desk can see and do |
| `lib/app.js` | Match web addresses to the functions above |
| `lib/db.js` | The database tables |
| `lib/brands.js` | Settings for each brand |
| `lib/util.js` | Dates, slots, masking and logs, used by the others |

## 3. What we learned by testing the TMS first

The docs are short, so we sent it requests and watched. Each finding changed the design.

| Finding | What it changed |
|---|---|
| Same idempotency key again: it sends back its **first** answer, even if the parcel has changed since, and ignores new data | One key per decision. After a retry we read the parcel itself |
| New failures appear on the last page of the list | We read the last page every time |
| It accepts a re-attempt after a return was confirmed | We block that and send it to the desk |
| Every test NDR made in the sandbox has the same phone number | STOP covers the phone in the pilot, but only the shipment in demo and test chats |
| Switching to online payment does not close the NDR | After payment or an address fix, we still ask for a day |
| If we send an address without a city, it keeps the old city | We do not count that as a failed update |
| 429 means "too many calls" and says how many seconds to wait | We wait exactly that long |

## 4. Decisions

### D1. Rules first, AI model second
**Chose:** rules read every message. The model is asked only when the rules are unsure.
**Why:** most messages are simple ("kal shaam ko aana"). Rules are instant, free, and give the same answer every time. The service also keeps working when the model is down.
**Turned down:** the model for everything. It is slower, costs money on every message, and free plans have small limits.
**The price:** the word lists in `phrases.js` need care, and new phrasing is often missed. On 24 messages written after the code was finished, rules alone got 15 right. So the model is not a nice extra: it is what handles people who write in their own way.

### D1b. A list of AI models, tried in order
**The problem:** the free Groq plan gave us 100 requests a day for each model. On the first try two models had none left.
**Chose:** `LLM_MODEL` holds several names. If one refuses, the next is asked. If all refuse, the rules' best guess goes to the confirm step, where the customer can correct it.
**Turned down:** paying for a bigger plan.

### D1c. The model decides what they mean, our code decides which day
**The problem:** with the model on, "parso" (the day after tomorrow) sometimes came back as three days ahead.
**Chose:** if both the rules and the model find a day, the rules' day is used. If the model says no day was asked for, the rules' day is dropped: "your guy came today when I was out" is not a request for today.
**Why:** counting days is exact work, which code does well. Meaning is what the model is good at.

### D2. The AI model never writes to the customer
**Chose:** replies are fixed sentences in `replies.js`. The model only returns labels such as "wants delivery" with a date.
**Why:** last year someone at the desk offered 10% off, and it cost Dellivery money. A person did that, so the desk also gets a warning when a message mentions money. If a model writes the replies, somebody will eventually trick it into promising a refund. If it cannot write replies, that cannot happen.
**The price:** replies sound less natural, and each new language needs its own sentences.

### D3. Addresses are never sent to the model
**Chose:** our own code reads addresses. Before any AI call, every word we do not know becomes `[WORD]` and every long number becomes `[NUMBER]`. Only everyday words from our own lists go out.
**Why:** Legal said so twice.
**What we did first, and why it was wrong:** we hid only the parts we recognised as private. A reviewer wrote "give it to my neighbour Ramesh Verma" and the name went straight through, because we did not know it was a name. Listing what is *allowed* is safer than listing what is *forbidden*: something new is hidden by default.
**A second mistake:** Tamil words take endings, so we allowed any word that *started* like a known one. Names such as மணிகண்டன் start with மணி ("o'clock") and went through. Now the rest of the word must be a real ending too.
**The price:** the model sees less. It still got 24 of 24 on our hardest set, on an earlier version of the code.

### D4. Nothing is written until the customer says yes
**Why:** a wrong day wastes a courier trip. Repeating it back catches our mistakes too: if we misread "parso", the customer sees the date and corrects it.
**The price:** one extra message.

### D5. Save the write first, then send it (an "outbox")
**The problem:** we send "book Friday", the TMS books it, and its answer gets lost. Did it work? If we send again, we may book twice. If we do not, we may not have booked at all.
**Chose:** save a row in our database first. Its id travels with the request as the **idempotency key**. If we send it again with the same key, the TMS sees it has done this already and does nothing.
**Turned down:** making the key from the day and slot. If a customer goes Friday → Saturday → Friday, the third request has the same key as the first, the TMS ignores it, and the courier comes on Saturday.
**What we first claimed, and it was wrong:** that this alone can never book twice. A reviewer let the TMS take a booking but lose every reply, then asked for the same day again. The old row was cancelled, a new row got a new key, and the TMS booked twice. Now, if this chat asked for the same kind of change before, we look at the shipment first (`send()` in `writes.js`).

### D6. One message at a time per conversation
**The problem:** two "yes" messages arriving together could both book.
**Chose:** a lock kept in the database row, because several servers may be running at once.
**Turned down:** a lock in the program's memory, which other servers cannot see.
**Fixed later:** the second message gave up after 45 seconds, but the first could take 60. A STOP sent while the TMS was hanging was lost. Now it waits longer than the first can take.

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
**Being honest about it:** the 300 samples repeat a few patterns, so 300 out of 300 means less than it sounds. We wrote 44 harder ones, and used them to fix bugs, so they are not a blind test either. Then we wrote 24 more after the code was done. Rules alone scored 15. That low number was the most useful one: it showed real bugs (house number "14/2" read as 14 February, "maybe 2" read as 2 May). Now: 18 with rules, 24 with the model.

**The test itself had a hole.** A reviewer removed the "is this correct?" step completely, and the eval still said 300 of 300, because it only looked at the end result. Now it also fails if anything is written before the customer was asked, if a message gets no reply, or if the reply is in the wrong script. It always plays on a Tuesday, so the score does not change with the day of the week, and CI fails when a score drops.

### D14. "Rescued" means agreed, not delivered
The sandbox never says if a parcel was delivered. We count a rescue when the customer agreed and the TMS accepted. Real success needs courier data.

### D15. No voice calls
It is a bonus, costs money for each call, and a weak version would look bad. The time went into not booking twice.

### D16. A new decision cancels the one still waiting
**The problem:** the TMS is down, so "Thursday" is waiting. The desk books Friday. Later the TMS comes back and our retry books Thursday again.
**Chose:** each new decision first cancels older waiting ones that it replaces. A return cancels a waiting delivery, and the other way round.
**Order matters too:** STOP is sent first, then the address, then the day. One update that always fails goes to the back of the queue.

### D17. The customer hears what really happened
**The problem:** if the TMS refused a booking on a retry, or the desk booked something, the customer was told nothing or the wrong thing.
**Chose:** one function, `announce()`, sends the result in all three cases: after a yes, after a retry and after a desk booking.

### D18. One person per chat at the desk
**Chose:** if Ritu has a chat, Fatima cannot reply until she presses "Take over". When a chat is given back, the agent answers what the customer wrote in the meantime.
**Why:** two people answering one customer is worse than one more click.

### D19. When unsure about STOP
(Partly replaced by D24.) "Stop" together with a delivery request ("don't text before 10, come tomorrow") is not an opt-out: we carry on and repeat how to stop. "Stop, first tell me who you are" is treated as STOP. Being wrong that way only costs us one parcel; being wrong the other way breaks a promise.
"Ok stop" and "yes stop" once booked a delivery, because the "ok" was read first. Now a message with "stop" in it can never be a yes. The opposite mistake was there too: "the courier did not contact me" opted people out. A complaint about the past is not a request to us.
"Don't bother me" alone is STOP. Together with an insult it is anger (D11), because the client's own samples label it that way.

### D20. A chat waiting for an answer goes to the top
**Chose:** the console sorts by how long the *customer* has waited, not by the newest chat.
**Why:** the desk's job is to find the person nobody has answered.
**We said this before it was true.** Customers who never wrote came first, because the database sorts "no value" before "yes". There is a test for it now.

### D21. "Take it back" and "don't take it back"
**The problem:** 16 messages from people who *wanted* the parcel led to a return, such as "wapas mat bhejo" (don't send it back) or "yes, my husband ordered it".
**Chose:** the "don't send it back" words are checked before the "send it back" words, and "someone at home ordered it" means they want it, never yes.
**Why it matters most:** a wrong day costs one trip. A wrong return loses the sale.

### D22. A yes with a condition is not a yes
"Ok wait", "yes but not tomorrow" and "is cash ok?" start like a yes. We ask again. One more message is cheaper than a wrong booking. "Yes, but call before coming" is still a yes, and the note goes to the courier.

### D23. If a booking goes wrong: what we tell Ritu
1. Say sorry, and say which parcel and which day.
2. Open its timeline in the console. It shows the customer's words, what we understood, what we repeated back, their yes, and each call to the TMS.
3. That shows whose mistake it was: we misread it and the customer missed it at the confirm step, the TMS changed it later, or the desk booked it.
4. Fix the booking from the console. The customer gets a message.
5. Add the sentence to `test/parse.test.js`, so the same mistake cannot come back.

### D24. STOP wins over everything else in the message
**Changed our mind.** D19 said: STOP next to a delivery request is not an opt-out. A reviewer sent "Who is this? STOP" and "Come tomorrow. STOP", and we kept talking. Legal asked for STOP to mean stop.
**Now:** a sentence that only says STOP is an opt-out, whatever the others say. If the message also asked for a delivery, the desk sees it and can still book it without writing to the customer.
**What stays from D19:** "don't text me before 10, come tomorrow" has a limit in it, so it is not an opt-out.

### D25. The desk cannot send a plain promise of money
**Before:** a warning and a second click. **Problem:** the 10% offer last year came from someone who would have clicked twice.
**Now:** "you will get a refund" is not sent. "We cannot give refunds" still can be, after a second click.
**The limit:** it works on word lists. Someone who wants to get around it can.

### D26. A longer sentence with a "no" in it does not start a return
"No" alone, after "shall we come again?", means they do not want it. "No one came to my house" does not. Complaints about the last visit now have their own list, and a bare "no" only counts when it is almost the whole message.

### D27. The word decides, not the number
"Kal subah 8 baje" is tomorrow *morning* at 8. We used to read 8 as evening, because most people who say only "8" mean evening. Now a bare hour never overrules a word. If the two cannot both be true ("subah busy hu, 5 baje aana"), we take the later one and ask the model.

### D28. An old update must not wipe out a newer wish
If the TMS is down, a booking waits. When it finally went through, we reset the chat, and lost whatever the customer had asked for since. Now we say what was booked and ask about the newer wish again.

### D29. Signing in gives a token
Ten wrong passwords locked out everyone in the same office, even people who were already working. Now signing in gives a token for 12 hours. It is checked without looking at the wrong tries, and the browser no longer keeps the password.

### D30. The phrases have their own file
`parse.js` held lines of 1,400 characters, and nobody could explain it out loud. The lists are now in `phrases.js`, one meaning each. The move was checked by reading 1,216 messages with the old and the new code: no difference.

### D31. We only change the TMS again if the wish is really new
**Problem:** the customer said yes, the TMS was down, and then they wrote "no, wait". The booking still went out a minute later.
**Now:** a "no" or a different wish takes back what is still waiting. If we had already tried to send it, we look at the shipment first, because it may have got through.
**What it does not cover:** if the TMS already took it, a "no" does not undo a booking. We tell the customer what is booked and ask for another day.

### D32. Our own mistakes are not the TMS saying no
If our database hiccuped in the middle of a write, we marked the update as refused, and nobody tried again. Now only an answer from the TMS can refuse an update. Anything else leaves it waiting, and the background run sends it with the same key.

### D33. Ask for the town once, then move on
The TMS keeps the old city if we send none, so a new pincode in Rajasthan could sit next to "Mumbai". We first made the customer name the town before a yes counted. Our own test chats then went round in circles: people answered "yes" again and again.
**Now:** the village or post office in the address is used as the town. If there is none, we ask once. After that a yes is a yes, and the desk is asked to check the town. The courier goes by the pincode, so a missing town is a smaller problem than a customer who gives up.

### D34. The desk's list has an order people can explain
First customers who are waiting for an answer, then chats that need a person, oldest first. Customers who only went quiet come after those who asked for someone. The label shows how long ("Needs desk · 5 h"). "Mark as handled" clears a chat where nothing can be sent any more, such as after a STOP.

### D35. A bus stop is not STOP
Widening the STOP words made "in front of the metro stop", in Hindi and Tamil, an opt-out. That silences a customer for good, so it is worse than missing one odd phrase. Now the word next to a bus or metro, or followed by "in front of", is a place. We test both sides: 148 ways to say stop, and 74 messages that only look like it.

### D36. Background work every 15 minutes
Every 5 minutes would keep a free Neon database awake all day and use up its 100 hours in about 17 days. The link has to stay up until 31 January. Every 15 minutes lets it sleep, and a first message still goes out within the 30-minute goal. A real pilot should pay for the database and go back to 5.

## 5. What was built, in order

1. Read the brief, tested the TMS, wrote down its traps.
2. Database and TMS client, tested against a fake TMS that loses replies.
3. Message reader. First run on the 300 samples: 28 missed. Most were "2nd Cross" in an address read as a date.
4. Conversation agent, reminders, desk actions.
5. Evals. First full run: 297 of 300, and 38 of 44 on the harder set. It showed that "yes, send it back" was not taken as a yes. Fixed.
6. Chat page, console, home page, tried in a real browser against the real sandbox.
7. Tests with a stand-in AI model that prove no personal data is sent to it.
8. Connected a free Groq model, wrote the 24 new messages, fixed what they showed.
9. Asked five reviewers (AI agents, each with one job) to score the project and try to break it. See below.
10. Fixed what they found, asked them again, and fixed that too. Then a third and a fourth time.

## 6. What the reviewers found

| Reviewer | Score | The worst thing they found | What we did |
|---|---|---|---|
| TMS and write-back | 18 of 30 | A waiting booking could overwrite a newer one (D16) | New `writes.js`; tests for each case |
| Conversation | 13 of 20 | 20 misreadings, such as "I don't have UPI" read as "I want UPI" | Fixed all but one. On their 289 test chats, 286 now end as they wanted |
| Safety | 5.5 of 10 | Names reached the AI model; one demo STOP silenced all demos | Allow-list (D3), STOP per phone or per shipment, limits on flooding and password guessing |
| Console | 9.5 of 15 | Giving a chat back left the customer without an answer | D17, D18, D20, results by reason and brand, phone layout |
| Docs and engineering | 7 of 10, 9 of 15 | The eval passed with the confirm step removed | Stricter eval, 20 more tests, corrected claims in the docs |

The scores are from before the fixes.

One more bug came from our own fix: the new rule "at 7 means 7 o'clock" also matched inside "Fl**at 7**", so house numbers became delivery times. The stricter eval caught it within a minute. That is what the eval is for.

### Second round

The same five kinds of reviewer scored the fixed version, before the fixes below.

| Reviewer | First | Second | The worst thing they found this time | What we did |
|---|---|---|---|---|
| TMS and write-back | 18 of 30 | 23 of 30 | Two bookings when every reply was lost and the customer asked again | D5, D6, D16. All 21 of their failure cases now end right |
| Conversation | 13 of 20 | 14.5 of 20 | 16 returns for people who wanted the parcel | D21, D22. Their 192 new test chats all pass now |
| Safety | 5.5 of 10 | 6 of 10 | "Ok stop" booked a delivery | D3, D19. 127 of their 128 ways to say STOP work, and none of their 51 near misses opts out |
| Console | 9.5 of 15 | 11 of 15 | People who never wrote sat above people waiting | D20, clickable tiles, drafts kept per chat, two people can edit brand settings |
| Discovery | 7 of 10 | 8.5 of 10 | "Contacted in 30 minutes" was promised but not measured | A tile in the console |
| Engineering | 9 of 15 | 10.5 of 15 | Reading a plain "no" as "yes" passed every test | Tests for each line they broke unnoticed, stricter CI |

We used their chats to fix the agent, so those numbers show the bugs are gone. They do not predict how it does on new messages.

### Third round

New reviewers, new messages. They scored the version from the second round's fixes, before the fixes below.

| Reviewer | First | Second | Third | The worst thing they found this time | What we did |
|---|---|---|---|---|---|
| TMS and write-back | 18 of 30 | 23 of 30 | 24 of 30 | An old update could wipe out a newer wish; "yes" failed when many chats started at once | D28, a limit on how far ahead new chats may queue |
| Conversation | 13 of 20 | 14.5 of 20 | 14 of 20 | "Kal subah 8 baje" booked the evening; complaints started returns | D26, D27, villages and shops in addresses |
| Safety | 5.5 of 10 | 6 of 10 | 7 of 10 | "Who is this? STOP" was not a STOP | D24, D25 |
| Console | 9.5 of 15 | 11 of 15 | 12.5 of 15 | Ten wrong passwords locked out the whole office | D29, filters by owner and period |
| Discovery | 7 of 10 | 8.5 of 10 | 8.5 of 10 | No pilot volume, no baseline for customers reached | Added both |
| Engineering | 9 of 15 | 10.5 of 15 | 11.5 of 15 | The production database driver was never tested | CI now also runs every test on a real Postgres |
| Walkthrough | 6 of 10 | 6.5 of 10 | 6.5 of 10 | `parse.js` cannot be explained line by line | D30 |

The conversation score went down because each round used new, harder messages: 142 of their 154 chats ended right before the fixes. With the fixes, all 154 do. That is the honest lesson: a list of phrases never covers the next customer, so the rules must admit when they are unsure and ask the model or the customer.

### Fourth round

New reviewers and new messages again. They scored the version from the third round's fixes, before the fixes below.

| Reviewer | First | Second | Third | Fourth | The worst thing they found this time | What we did |
|---|---|---|---|---|---|---|
| TMS and write-back | 18 of 30 | 23 of 30 | 24 of 30 | 25 of 30 | A "no" did not stop a booking that was still waiting; our own error counted as a refusal | D31, D32 |
| Conversation | 13 of 20 | 14.5 of 20 | 14 of 20 | 14 of 20 | "108 nahi 110 likho" kept both house numbers; a wrong city next to a new pincode | House numbers, D33 |
| Safety | 5.5 of 10 | 6 of 10 | 7 of 10 | 7 of 10 | "Tomorrow evening and stop" was not a STOP; 35 of 54 desk promises went out without a warning | D35, wider lists. All 54 are now stopped or questioned |
| Console | 9.5 of 15 | 11 of 15 | 12.5 of 15 | 12 of 15 | A chat with a STOP stayed in the desk's queue for ever; no order in the queue | D34, clearer labels, a phone screen that always has a way back |
| Discovery | 7 of 10 | 8.5 of 10 | 8.5 of 10 | 8 of 10 | "95% in 30 minutes" cannot hold at night | Corrected, with two other numbers |
| Engineering | 9 of 15 | 10.5 of 15 | 11.5 of 15 | 12 of 15 if deployed, 9 today | The free database would run out after about 17 days; thin tests | Background work every 15 minutes, 16 tests |
| Walkthrough | 6 of 10 | 6.5 of 10 | 6.5 of 10 | 7 of 10 | `respond()` is long and hard to explain | Not changed |

- Before the fixes, 143 of 174 new chats ended right (82%). That is the number to expect on new messages with the AI model off.
- After the fixes we replayed all 962 test chats from the four rounds: 953 end as the reviewer wanted. In the others, mostly, the reviewer's script stops one "yes" early or spells the same address another way. In two, the message also asks for no more messages, and we let STOP win on purpose (D24).
- One reviewer planted 22 bugs in the code, one at a time. Our tests noticed 6. The 16 that slipped through now each have a test. We planted them again to check, and all 16 were caught.

Nobody has scored this version.

## 7. Still to do

- Deploy with a hosted Postgres, then run the evals against the live link.
- Run the harder set with the model again, and the 300 samples for the first time. The free daily limit is too small to do it in one day.
- Before real customers: quiet hours, named logins, encrypted TMS keys, real WhatsApp.
