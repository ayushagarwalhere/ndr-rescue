# Discovery note: NDR rescue pilot

From the client brief, the kick-off call and the 2,000 NDR events in the pilot pack. **NDR**: the courier went, and the parcel was not handed over. **RTO**: the parcel goes back to the brand.

## Today

The courier marks a failure. The desk (40 people, led by Fatima) copies it to a spreadsheet and phones the customer, often after the parcel is already marked for return. They reach about 35%. Each return costs the brand ₹150 to ₹200.

| Reason in the pilot data | Events | Share | What usually fixes it |
|---|---|---|---|
| Not reachable | 757 | 38% | A new day and slot |
| Address problem | 462 | 23% | House number, landmark, a pincode we serve |
| Asked for another day | 270 | 14% | A new day and slot |
| Refused | 266 | 13% | Ask once, then return it without a fight |
| Cash not ready | 245 | 12% | Pay online, or come again |

- In about 87%, the reason suggests the customer still wants the parcel.
- Half (1,015) are already second attempts, so there may be no third chance.
- Language is blank for 31%, and never says Hinglish, although Fatima says half the north writes it. So the first message may be in the wrong script, and the agent then follows the customer.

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
| Re-attempt success | unknown | above 70% | Delivered ÷ re-attempts the agent booked |
| Median time to resolve | unknown | under 2 hours | First message to TMS update |
| Contacted in 30 minutes | unknown | 95% | Failure to first message |
| Double bookings | has happened | 0 | Same AWB on two courier runs |
| Cost per rescue | unknown | below ₹10 | Message and AI fees ÷ rescues. In our tests ₹0.3 to ₹0.5, at assumed prices and without desk time |

A **rescue** in the console means the customer agreed and the TMS booked it. The sandbox never reports deliveries, so the first two rows need courier data.

**Week 1, I would watch:** reply rate by language, booked re-attempts that were really delivered, wrong bookings reported by couriers, opt-outs per 100 chats, and why the desk took chats over.

**Capacity:** a rescue takes about 4 TMS calls. At 30 calls a minute, one key handles about 7 rescues a minute.

## Scope

**In:** read failures by polling, with the webhook as a faster hint because it drops events. Chat in four languages. Agree a day, an address, online payment or a return, and confirm before writing. One reminder, then the desk. A console with takeover, timeline, results and brand settings.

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
| Someone promises money | The agent only sends fixed sentences. The desk is warned before sending, and it is recorded |
| Personal data reaches an AI provider | Only known everyday words leave our server. A name made of ordinary words could still pass |
| TMS is down | The booking waits and is sent again. The customer is told it is pending |
| We measure agreement, not delivery | We say so, and need delivery data before claiming RTO results |

## Questions for Dellivery

1. 18% of cash orders fail the first attempt, but the pilot brands return 31%. Are these counted over different parcels?
2. If a customer changes the day after confirming, does the courier see one stop or two?
3. How long can a confirmed return still be stopped? The TMS accepts it; we send it to the desk.
4. Does STOP cover one shipment or the phone number? We assume the phone, within Dellivery.
