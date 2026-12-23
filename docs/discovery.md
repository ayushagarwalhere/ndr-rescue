# Discovery note: NDR rescue pilot

Based on the client brief, the kick-off call and the 2,000 NDR events in the pilot pack. An NDR is a non-delivery report: the courier went, and the parcel was not handed over. An RTO is a return to origin: the parcel goes back to the brand.

## Who is involved

| Person | What they need |
|---|---|
| Customer | A quick fix in their own language, without a call from an unknown number |
| NDR desk (40 people, led by Fatima) | To see every chat, step in, and stop working from a spreadsheet |
| Ops head (Ritu) | Fewer returns, no broken promises, and a cost per rescue she can defend to finance |
| TMS engineer (Karan) | A client that respects 30 calls a minute and never books twice |
| Courier | One clear instruction in the app: day, slot, address |
| Legal | No customer phone numbers or addresses at outside AI providers; STOP means stop |

## Today

A courier marks a failure. The desk copies it to a spreadsheet and phones the customer, usually after the parcel is already marked for return. They reach about 35% of customers. Each return costs the brand ₹150 to ₹200.

What fails, in the pilot data:

| Reason | Events | Share | What usually fixes it |
|---|---|---|---|
| Not reachable | 757 | 38% | A new day and slot |
| Address problem | 462 | 23% | House number, landmark, a pincode we serve |
| Asked for another day | 270 | 14% | A new day and slot |
| Refused | 266 | 13% | Ask once, then return it without a fight |
| Cash not ready | 245 | 12% | Pay online, or come again |

About 87% fall in groups where the customer probably still wants the parcel. Half of the events (1,015) are already second attempts, so there may be no third chance. Preferred language is blank for 31%, so the agent must follow the language the customer writes in.

## What success looks like

| Metric | Today | Week 4 target | How it is measured |
|---|---|---|---|
| RTO rate on pilot brands | 31% | below 24% | Returned ÷ shipped, by brand, against brands not in the pilot |
| Re-attempt success | not known, measure in week 1 | above 70% | Delivered ÷ re-attempts the agent booked |
| Time to resolve (median) | not known | under 2 hours | First message to the TMS update |
| Contacted within 30 minutes | not known | 95% | Failure time to first message |
| Double bookings | has happened | 0 | Courier runs with the same AWB twice |
| Cost per rescued shipment | not known | below ₹10 | Message fees + AI fees ÷ rescued |

A **rescue** in the console means the customer agreed a fix and the TMS accepted it. It is not yet a delivery. The sandbox never reports deliveries, so re-attempt success and RTO rate need real courier data.

**Week 1 of a real rollout:** I would watch reply rate by language, the share of booked re-attempts that were actually delivered, wrong bookings reported by couriers, opt-outs per 100 chats, and how many chats the desk had to take over and why. The first two say if it works; the other three say if it is safe to widen.

## In scope

- Read failures from the TMS by polling, with the webhook as a faster hint, because it drops events.
- Chat in English, Hinglish, Hindi and Tamil. Agree a day, an address or online payment. Confirm before writing.
- Write to the TMS exactly once per decision, even when its reply is lost.
- One reminder, then the desk. STOP is final.
- A console with live list, timeline, takeover, metrics and brand settings.

## Out of scope for the 5 days

| Left out | Why |
|---|---|
| Real WhatsApp numbers | Needs business verification and template approval, which take longer than the pilot. The web chat uses the same agent. |
| Voice calls | Bonus only, and costs money per call. Chat has to work first. |
| Refunds, discounts, damaged goods | The brand owns these. The agent says no and offers a delivery or a return. |
| Quiet hours at night | Needed before real customers. Left out so the demo works at any hour. |
| Named logins for desk staff | One shared password is enough for a pilot on made-up data, not for production. |

## Risks

| Risk | What we do about it |
|---|---|
| Same parcel booked twice | A saved write row whose id is the idempotency key; one message handled at a time per chat |
| Wrong day booked | The day is repeated in words with the date, and needs a yes. The desk can correct it, and the timeline shows who decided what. |
| Agent promises money | Customers only ever see fixed sentences. The AI model never writes a reply. |
| Personal data reaches an AI provider | Addresses are read by our own code. Text is masked before any AI call. |
| TMS is down | Retries, then the write waits in a queue and the customer is told it is pending |
| Customers find it spammy | One opening message and one reminder at most |
| We measure agreement, not delivery | Reported as such; needs courier delivery data before claiming RTO results |

## Questions for Dellivery

1. If a customer changes the day after confirming, does the courier get one updated stop or two?
2. After an RTO is confirmed, how long can it still be stopped? The TMS accepts a re-attempt then; we send it to the desk instead.
3. Does STOP cover one shipment, or every brand that ships to that phone? We assume the phone, within Dellivery.
