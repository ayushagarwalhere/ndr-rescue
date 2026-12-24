# Discovery note: NDR rescue pilot

From the brief, the kick-off call and 2,000 pilot NDR events. **NDR**: the courier went, and the parcel was not handed over. **RTO**: the parcel goes back to the brand.

## Today

The desk (40 people, led by Fatima) copies each failure to a spreadsheet and phones the customer, often after the parcel is marked for return. They reach about 35%. Each return costs the brand ₹150 to ₹200, so a rescue is worth it even at our ₹10 limit.

| Reason in the pilot data | Events | Share | What usually fixes it |
|---|---|---|---|
| Not reachable | 757 | 38% | A new day and slot |
| Address problem | 462 | 23% | House number, landmark, a pincode we serve |
| Asked for another day | 270 | 14% | A new day and slot |
| Refused | 266 | 13% | Ask once, then return it without a fight |
| Cash not ready | 245 | 12% | Pay online, or come again |

- In about 87%, the reason suggests the customer still wants the parcel.
- Half (1,015) are already second attempts, so there may be no third chance.
- Language is blank for 31% and never says Hinglish, which half the north writes. So the agent switches to whatever the customer writes in.

## What each person needs

- **Customer:** a quick fix in their own language.
- **Fatima's desk:** every chat in one place, and a way to step in.
- **Ritu, ops head:** fewer returns, no broken promises, a cost she can defend to finance.
- **Karan, TMS engineer:** at most 30 calls a minute, never a double booking.
- **Legal:** no phone numbers or addresses at outside AI providers. STOP means stop.

## What success looks like

| Metric | Today | Week 4 | How it is measured |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | Returned ÷ shipped, against brands not in the pilot |
| Customers reached | 35% | above 60% | Wrote back ÷ first messages sent |
| Re-attempt success | unknown | above 70% | Delivered ÷ re-attempts the agent booked |
| Median time to resolve | unknown | under 2 hours | First message to TMS update |
| Contacted in 30 minutes | unknown | 95% | Failure to first message, shown in the console |
| Double bookings | has happened | 0 | Same AWB on two courier runs |
| Cost per rescue | unknown | below ₹10 | Message and AI fees ÷ rescues. ₹0.3 to ₹0.5 on invented chats at assumed prices, so expect more |

A **rescue** in the console means the customer agreed and the TMS booked it. The sandbox never reports deliveries, so the first two rows need courier data.

**Week 1, I would watch:** reply rate by language, bookings really delivered, wrong bookings, opt-outs per 100 chats, and why the desk took chats over.

**Capacity:** the pilot has about 400 failures a day, about 30 in the busiest hour. A rescue takes about 4 TMS calls and one key allows 30 a minute, so about 400 an hour. First messages are sent about 30 per run, 12 runs an hour.

## Scope

**In:** read failures by polling, with the webhook as a hint because it drops events. Chat in four languages. Agree a day, an address, online payment or a return, and confirm before writing. One reminder, then the desk. A console with takeover, timeline, results and brand settings.

**Out:**

- **Real WhatsApp numbers:** they need Meta's approval, which we do not control. The web chat uses the same agent.
- **Voice calls:** a bonus that costs money per call. Chat has to work first.
- **Refunds, discounts, damaged goods:** the brand owns these. Damage goes to the desk.
- **Quiet hours and named logins:** needed before real customers, not for a demo on made-up data.

## Risks

| Risk | What we do |
|---|---|
| Parcel booked twice | Each decision is saved first, and its id is the idempotency key |
| Wrong day booked | The date is repeated in words and needs a yes |
| Someone promises money | The agent only sends fixed sentences. A plain promise typed by the desk is not sent; a doubtful one needs a second click and is recorded |
| Personal data reaches an AI provider | Only words from our own lists leave our server. A name made of ordinary words could still pass |
| TMS is down | The booking waits and is sent again. The customer is told it is pending |
| We measure agreement, not delivery | We say so, and need delivery data before claiming RTO results |

## Questions for Dellivery

1. 18% of cash orders fail the first attempt, but the pilot brands return 31%. Are these counted over different parcels?
2. If a customer changes the day after confirming, does the courier see one stop or two?
3. How long can a confirmed return still be stopped? The TMS accepts it; we send it to the desk.
4. Does STOP cover one shipment or the phone number? We assume the phone, within Dellivery.
