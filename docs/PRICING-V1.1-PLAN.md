# Pricing v1.1: fine-tune plan

Source: `pricing.pdf`, "Favorite Hearts, Approved Specification v1.1", sections 3, 4 and 7–10. The PDF skips
sections 1, 2, 5 and 6, so this plan covers only what it contains.

Status: **decided**. The owner answered all six questions on 25 Dec 2026 (section 4). Built one phase at a time; the
table in section 5 shows what is done.

Checked against `main` at `b60ed1e` (24 Dec 2026). All 273 tests passed before any change.

## 1. Summary

The base is sound: versioned plan prices, unique references, owner-only approval that works once, server-side quotas
and hidden senders all exist. The work is in eight areas:

1. **Prices and lengths** change, and lengths become exact days instead of calendar months.
2. **Renewal** must start when the current term ends. Today it starts at approval and the member loses days.
3. **Boosts** become a 7-day product with a queue, boosts included in Premium, and at most 3 slots a page.
4. **Free members** must see only a count of interests. Today they get each sender's age and occupation.
5. **Percentage scores** come off Discover cards and Compare.
6. **Currency** follows a residence the owner has confirmed. The dropdown at checkout goes.
7. **Taking over a profile** becomes free, after the candidate's own identity checks.
8. **Social links** get one on/off switch for all connections, in place of a permission per connection.

### Fix first: a fault that exists today

The owner cannot approve a Boost or ownership payment on the admin site. The payment detail runs the plan rules on a
payment that has no plan, gets "blocked", and the Approve button is disabled. The screen also advises rejecting or
refunding the payment. Reproduced for a Boost through the API; ownership payments take the same path. The tests miss
it because they call the approve address directly.

- Cause: `apps/api/src/routes/owner.ts`, `GET /payments/:id`, calls `app.plan_change` for every product.
- Effect: `apps/admin/src/features/review/PaymentsQueue.tsx`, `ApproveForm`.

## 2. Prices

| Product | Length now | Length v1.1 | LKR now | LKR v1.1 | USD now | USD v1.1 | Included boosts |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Starter | 1 month | 30 days | 3,000 | **1,990** | 20 | **15** | 0 |
| Premium 3 months | 3 months | 90 days | 8,500 | **4,990** | 55 | **39** | 1 × 7 days |
| Premium 6 months | 6 months | 180 days | 15,000 | **8,490** | 100 | **69** | 2 × 7 days |
| Boost | 24 hours | 168 hours | 700 | **699** | not set | **5** | – |
| Ownership fee | – | – | 1,500 | **removed (free)** | not set | **removed (free)** | – |

"Now" is the value the migrations create. The live database was not read; prices edited on the admin site would differ.

## 3. Gaps, rule by rule

**Change** = built differently today. **New** = missing. **OK** = already meets the PDF.

### Plans and currency (sections 3, 4)

| # | PDF rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 1 | New prices | Old prices | Change | pr-1 |
| 2 | Exactly 30, 90 or 180 × 24 hours | Calendar months (`app.plan_term_end`) | Change | pr-1 |
| 3 | Starter 5 a day, 30 a term; Premium 30 a day | Same limits | OK | – |
| 4 | Never call Premium "unlimited"; say "Up to 30 interests a day" | "Unlimited requests (fair use…)" in the app, website, terms and admin | Change | pr-7 |
| 5 | Shortlist: Free 10, Starter 20, Premium unlimited | Free 20, every plan unlimited | Change | pr-1 |
| 6 | Currency from *verified* residence; a mismatch goes to manual review | A dropdown at every checkout sets it. The owner sees flags but can approve without answering them | Change | pr-3 |
| 7 | Prices shown before bank or conversion fees | Not stated | New | pr-7 |
| 8 | No guarantee of matches, views or replies | In the FAQ, not beside prices or Boost | Change | pr-7 |
| 9 | No auto-renewal | None | OK | – |

### Interests and privacy (section 7)

| # | PDF rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 10 | Free sees a count only: no identity, preview, accept or decline, also through the API | API, data export and screen give time, age and occupation per interest | Change | pr-4 |
| 11 | Reset at 00:00 Colombo; count on send; no refund of quota; safe against double clicks | All in `app.send_interest` | OK | – |
| 12 | 7-day wait after a decline or withdrawal; no lifetime cap | Same | OK | – |
| 13 | Log who accessed what, for which connection, when | Sharing and withdrawal are logged; viewing is not | New | pr-4 |
| 14 | Unverified candidate phone clearly labelled | Labelled | OK | – |
| 15 | After expiry, connections stay listed and can be ended | API allows it, but the menu locks "Connected" without a plan | Change | pr-4 |
| 16 | After expiry, contacts hide; renewal restores them | Same | OK | – |

### Discovery (section 8)

| # | PDF rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 17 | No compatibility scores or shared-values percentages | "% shared values" on cards; "% aligned" in Compare, which also ranks by it | Change | pr-4 |
| 18 | Compare up to 3 | 3 | OK | – |
| 19 | Seven sort orders | Five; the other two need a score | OK (Q4) | – |
| 20 | No profile twice on one results page | A Featured profile can also appear in the list below | Change | pr-5 |

### Boosts (section 9)

| # | PDF rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 21 | 168 hours | 24 hours | Change | pr-1 |
| 22 | Default sort only; up to 3 labelled slots per page; fair rotation | Every boosted profile comes first, in every sort, with no limit | Change | pr-5 |
| 23 | 1 active and 1 queued | A second purchase is refused while one runs | Change | pr-5 |
| 24 | Included boosts, started by the member, expire with the term | Every boost must have a payment | New | pr-5 |
| 25 | Free members told a boost does not unlock sending, accepting or contacts | No notice | New | pr-5 |
| 26 | Clock runs while paused; warn first | Clock runs; no warning | Change | pr-5 |
| 27 | Lost time restored after wrongful moderation | Not restored | New | pr-5 |
| 28 | Forfeited on an upheld violation or engaged/married, after a warning | Not ended; no warning | New | pr-5 |
| 29 | `boost_enabled` switch stops new sales | No switch | New | pr-5 |

### Payments (section 10)

| # | PDF rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 30 | Store the price version used | Plans yes. Boost and ownership prices are overwritten; only the amount is copied | Change | pr-1 |
| 31 | Several slips visible to the owner | Up to 5, all listed | OK | – |
| 32 | Owner only; the backup reviewer is refused everywhere | Enforced in the API and database | OK | – |
| 33 | Rejection needs a reason and allows resubmission | Reason required, but the order closes and the member starts again | Change | pr-3 |
| 34 | Approval activates exactly once | Yes, also under simultaneous clicks | OK | – |
| 35 | LKR bank in Sri Lanka; SWIFT, Wise or PayPal abroad | Enforced; every method starts switched off | OK | – |
| 36 | PayPal only after the owner has verified the account | An ordinary on/off switch | Change | pr-3 |
| 37 | Upgrade shows exact unused days *and value* lost | Days only | Change | pr-2 |
| 38 | Renewal starts when the current term ends | Starts at approval; remaining days are lost | Change | pr-2 |
| 39 | Premium 3 and 6 months are one tier and renew into each other | 3 → 6 is an upgrade at any time; 6 → 3 is blocked | Change | pr-2 |
| 40 | No downgrade while active; notice 7 days before expiry; limited refunds | Same | OK | – |

The PDF's order states map to the existing ones, so they need no renaming: PENDING_PROOF = `awaiting_proof`,
UNDER_REVIEW = `pending_review` (and `held`, when the owner asks for more), APPROVED and REJECTED as named.
`cancelled` and `refunded` stay as extra closing states.

### Added by the owner's answers (25 Dec 2026)

| # | Rule | Today | Result | Phase |
| --- | --- | --- | --- | --- |
| 41 | Paid access lasts up to 72 hours past expiry while a *renewal* receipt sent before expiry is in review | Any plan payment gives it, not only a renewal | Change | pr-2 |
| 42 | A rejected renewal ends that access at once; sending a new receipt after expiry does not bring it back | Ends at once. Resubmission does not exist yet | Change | pr-2, pr-3 |
| 43 | Takeover is free in every country; plan time and unused included boosts stay with the profile | LKR 1,500; no USD price; plan time stays | Change | pr-6 |
| 44 | The candidate finishes identity and account checks before taking control | Control comes with the approved fee; the checks are needed only to publish | Change | pr-6 |
| 45 | Residence is declared at registration, confirmed at the first payment review, and changed only through manual review | Chosen at checkout, overwritten each time, never confirmed | Change | pr-3 |
| 46 | One switch, "Show my social media links to mutual connections", for all current and future connections | Asked for and granted per connection | Change | pr-4 |

## 4. The owner's decisions (25 Dec 2026)

"Built as" fills in what the answer left open. Say so if any of it is wrong.

### Q1. Renewal grace: yes, 72 hours

- Counted from the original expiry, for a renewal receipt sent before it.
- Approved: the renewal is confirmed. Rejected: paid features stop at once and the member sees why.
- Still in review after 72 hours: paid features stop until approval, then come back.
- **Built as:** approved within the 72 hours, the new term counts from the old end date, so the grace is not free extra
  time. Approved later, it counts from the approval, so the member does not lose the days they were locked out.

### Q2. Free Featured carousel: keep

- No plan or Boost is needed. Eligibility and moderation rules still apply. No promise of views, interests or
  connections.
- Boost stays separate: paid or included, 168 hours, its own placement rules.
- **Built as:** the owner still picks who is Featured, as today. A Featured profile is not repeated in the list on the
  same page.

### Q3. Takeover: free (LKR 0, USD 0)

- Replaces the ownership fee of 2 Dec 2026. Plan time and unused included boosts stay with the profile.
- The candidate completes the identity and account checks first.
- **Built as:** removing the manager still takes effect at once. Control passes by itself when the candidate's phone,
  selfie and identity document are approved, with no extra step for the owner.

### Q4. Sorting: keep the five

- No score-based sort, and no new sort without the owner's approval.

### Q5. Country of residence: the owner confirms it

- Declared at registration. Confirmed at the first payment review and saved on the account. Sri Lanka pays LKR,
  everywhere else USD.
- A later change goes to manual review. Admin can see and update the status.
- **Built as:** it is saved on the account that *pays*, so for a managed profile that is the manager. If the confirmed
  country calls for the other currency, that order cannot be approved; the member starts a new one at the right price,
  and money already received is refunded.
- **Built as:** the evidence is the transfer's source, the verified phone and the identity document already on file. No
  new upload is asked for. Only the result, who confirmed it, when and a short note are stored.

### Q6. Social links: one switch

- "Show my social media links to mutual connections." On shows them to every mutual connection, now and later. Off hides
  them from all. It works at once, and never before both sides accept.
- Replaces the social part of the per-connection sharing (D4 and D-R1). Contact details keep their own rules.
- **Built as:** off for everyone at first, because permission given to one person is not permission for all. Members who
  shared social links with someone must switch it on. The candidate holds the switch once joined, otherwise the manager.
  The viewer still needs an active plan, as for contact details.

### Earlier decisions these replace

The October plan prices, the 24-hour Boost, the "unlimited" wording, renewal from approval, Premium 3 → 6 as an upgrade,
the shared-values percentage, the ownership fee, and per-connection permission for social links.

## 5. Phases

Branch `feat/pricing-v1.1` from `main`. As before, each phase ends with a commit, a `pr-N` tag and a stop for review.
Nothing is pushed or applied to Neon unless asked. Migrations start at `0041`.

| Phase | What | Status |
| --- | --- | --- |
| pr-0 | Fix payment approval | **Done** (25 Dec 2026) |
| pr-1 | Catalogue, exact terms, shortlist | Done 25 Dec 2026 |
| pr-2 | Renewals, upgrades, grace | Done 25 Dec 2026 |
| pr-3 | Orders and residence | Done 25 Dec 2026 |
| pr-4 | Privacy, scores, social switch | Done 25 Dec 2026 |
| pr-5 | Boosts | Done 25 Dec 2026 |
| pr-6 | Free takeover | Done 25 Dec 2026 |
| pr-7 | Words, website and terms | Done 25 Dec 2026 |
| pr-8 | Full check | Done 25 Dec 2026 |

### pr-0: Fix payment approval

- Run the plan check only for plan payments. Boost and ownership keep the checks their approval already makes.
- Correct the approve button and success wording for each product.
- **Done when:** a test opens the payment detail for all three products and none is wrongly blocked, and a Boost is
  approved on the admin screen in the sandbox.

### pr-1: Catalogue, exact terms, shortlist

- `plan`: add `term_days`, `shortlist_limit` (empty = unlimited) and `included_boosts`. Copy them onto each payment and
  plan event, so later edits never change what someone bought.
- Replace `app.plan_term_end` with exact days. Plans already running keep their end date.
- Close the old price versions and add the new ones. Orders already open keep their quoted price.
- Give Boost prices the same never-edited version history, and store the version on each payment. Ownership shares
  the table, so its price is versioned too until pr-6 removes it.
- Shortlist: the Free rule goes from 20 to 10; paid limits come from the plan. Profiles saved above a limit stay, but
  no more can be added.
- Admin Plans screen: edit days, shortlist limit and included boosts.
- **Done when:** terms are exactly 720, 2,160 and 4,320 hours, and the limits 10, 20 and unlimited hold at the edge.

As built (25 Dec 2026, migrations 0041 to 0043, not applied to Neon):

- A payment already open keeps its price, and its length in calendar months, because that is what it was quoted.
- A plan already running keeps its end date and has no shortlist limit, as when it was bought.
- A plan the owner added gets enough days to cover its months (1 month is 31 days, 12 months 365).
- The migration sets the prices of the three plans and the Boost to v1.1, whatever they are at that moment. The old
  prices stay in the history.
- Included boosts are stored and copied, but members cannot use them until pr-5. No member screen mentions them yet.
- New member texts wait for Sinhala: the days on plans and the message for a full plan shortlist.

### pr-2: Renewals and upgrades (highest risk)

Today the newest plan event decides access. A renewal that starts later would therefore **switch off a member's
current plan the moment it is approved**. The way access is read has to change before renewals can.

- Add a `renewal` event that starts at the current end, and one database function that answers "which plan applies
  now?". Move every reader to it: access, quotas, usage, plan change, expiry emails, admin members, data export,
  suspension, refund, engaged/married, deletion and shortlist.
- At most one renewal waits. Refunding it removes only that renewal. A suspension moves both terms.
- Put both Premium plans on the same level.
- Upgrade: show the unused days and their value, calculated as price paid × time left ÷ term, including any waiting
  renewal. Confirm before payment, and check again at approval.
- Expiry emails stay quiet when a renewal is already waiting.
- Grace: only for a renewal, 72 hours from the original expiry, as in Q1. A Starter's 30 requests are counted in
  30-day blocks, so grace would open a new block: keep it to 30 for the term.
- **Done when:** tests cover renewal before the end, during the 3 days and after them; Premium 3 ↔ 6; an upgrade with a
  renewal waiting; and refund, suspension and engaged/married with a renewal waiting.

As built (25 Dec 2026, migrations 0044 and 0045, not applied to Neon):

- `app.plan_terms` lists the terms that still count and `app.current_plan_term` gives the one in force, with the 72 hours.
  Every reader uses them; `app.plan_state` is the checked version the API reads.
- A renewal approved before the end, or within the 72 hours, counts from the old end. Approved later, it counts from the
  approval.
- A renewal that was paid for is never refused at approval for being early: it waits behind the current term.
- Refunding the current term starts a waiting renewal at once, for its full length. Refunding the waiting renewal removes
  only that renewal.
- The value of lost days is price paid × time left ÷ term, per currency. Time granted free, and refunded payments, have
  no value.
- The server refuses an upgrade order if the lost days changed since the member saw them. At approval the owner is warned,
  not stopped, when more would be lost than the member accepted.
- A plan the owner grants by hand replaces the current plan and a waiting renewal. The screen says so first.
- The website and terms still describe a term as counting from approval, until pr-7.

### pr-3: Orders and residence

- Rejected order: the member sees the reason and uploads again on the same reference and price, if no newer order is
  open and the plan change is still allowed. The time of the first receipt starts again, so a receipt sent after expiry
  cannot revive the grace.
- Residence: ask for it at registration; members who already have an account are asked once, before their next payment.
  Store it with a status (declared, confirmed, change requested), who confirmed it, when and a note.
- The server takes the currency from the stored residence. Remove the dropdown from both checkouts.
- The first payment review asks the owner to confirm the country. Approval is refused until that is done, and refused if
  the currency does not match.
- Members ask for a change with a reason; the owner decides. Show the status, and the change, on the admin member page.
- PayPal cannot be switched on until the owner confirms the account terms and receiving route; the confirmation is
  recorded.
- **Done when:** no order can be approved with an unconfirmed residence or the wrong currency, and no request can choose a
  currency, even by calling the API directly.

As built (25 Dec 2026, migrations 0046 and 0047, not applied to Neon):

- The country sits on the account that pays (`member_account`). `app.declare_residence` answers it once; after that only
  `app.confirm_residence` changes it. Correcting even an unconfirmed country needs the owner.
- A country given at an earlier checkout counts as declared, so nobody answers twice. It still has to be confirmed.
- `app.start_payment` and `app.start_product_payment` take no country. The API refuses a request that sends one.
- No new payment starts while a change waits for the owner. A running plan stays when the country changes.
- A rejected order keeps its reference and price with no time limit, unless another order is open or was approved since,
  the plan change is no longer allowed, or the payer's country needs the other currency (`app.can_resubmit_payment`). At
  most 5 receipts.
- The owner alone sees and decides countries; the backup reviewer does not.
- An order whose payer deleted their account cannot be approved. It can still be refunded.
- Migration 0046 switches PayPal off until the owner confirms the account. Changing its details needs a new confirmation.

### pr-4: Privacy, scores and social links

- Free members: replace the sender previews with a count in the database function, API, data export and screen.
- Log each viewing of contact details or an unblurred gallery: viewer, profile, connection, categories, time. The
  connections list stops sending contact values; opening a connection does, so the log means a real viewing.
- Unlock "Connected" for a member who has connections but no plan. Contact details stay hidden.
- Remove the percentage from cards, the API and Compare. Compare keeps match, partly and different for each topic, in
  the order the member picked.
- Social links: one setting on the profile, off at first. Remove the ask, grant and decline steps for social links, and
  leave contact details as they are. Record each change of the switch.
- **Done when:** tests prove a Free member's responses hold no sender ID, age, occupation or time, and that the social
  switch works at once for old and new connections but never before acceptance.

As built (25 Dec 2026, migrations 0048 and 0049, not applied to Neon):

- `app.received_interest_count` answers a member without a plan with a number. The function that gave age, occupation and
  time is gone. The data export gives the same number.
- Viewings go into the sharing log (`disclosure_event`, action `viewed`): what kind of detail, never the value. Opening
  the same profile again within 5 minutes counts as one viewing. Members do not see these rows. The owner can read them
  in the database; there is no admin screen for them.
- Compare asks for a version of the profile without contact details or photos, so comparing is not a viewing.
- "Connected" is open to everyone. Without a plan it lists the connections, which can be opened and ended.
- The switch is `profile.show_social_links`, changed only by `app.set_social_links_shown`: the candidate once they have
  joined, otherwise the manager. Each change is logged for the profile and for each connection.
- It is off for everyone at first. Migration 0048 removed the permissions given per connection and logged each removal,
  so members who shared their links with someone must switch it on. The "Share" switch per link is gone too.
- The old per-link and per-connection requests for social links are refused by the API and the database.
- For pr-7: the website, help, terms and privacy texts still say that social handles are asked for, and the privacy
  policy must mention that viewings are recorded.

### pr-5: Boosts

- Record where a boost came from (paid or included). Members start included boosts themselves.
- Allow 1 active and 1 queued. A paid order in review reserves the queue place, so a paid boost is never refused at
  approval.
- An included boost can be queued only if it would start before the plan ends. One already running always completes.
- Discover: in the default sort, up to 3 labelled slots per page for profiles that match the filters and are not
  blocked. Rotate them by a changing seed kept in the page cursor. Other sorts ignore boosts.
- Warn before pausing or marking engaged/married. End boosts on engaged/married or an upheld violation. Give time back
  when staff restore a wrongly hidden or suspended profile.
- Add the `boost_enabled` switch. It stops new sales; boosts already paid for continue.
- **Done when:** with 7 boosted profiles, no page shows more than 3 or repeats one, and each gets a fair share over many
  views.

As built (25 Dec 2026, migrations 0050 and 0051, not applied to Neon):

- `profile_promotion.source` is `paid` or `included`; an included Boost names its plan term. `app.included_boosts` says
  how many are left, `app.start_included_boost` starts one (168 hours).
- Places: any open Boost payment keeps one, also before its receipt; the member can cancel it until then.
- Included Boosts cannot be started in the 72 hours of the renewal grace. When a plan is cut short, its included Boost
  that still waits goes; one that runs finishes.
- When a running Boost is refunded or ended by the owner, the one behind it starts at once with its full length.
- An upheld report ends every Boost of the profile, also when the report was about one photo. No refund.
- Time given back: the time a profile was hidden by reports that were dismissed, and the time of a suspension that was
  lifted. Never counted twice, and given even if the member had paused too.
- `boost_enabled` is "Sell Boosts" on the Rules screen, On at first. Off: no new orders. Orders already made go through,
  and members still start the Boosts in their plan.
- Discover: the seed and the Boosts already shown travel in the page cursor. A boosted profile comes once per list: in a
  place, or where it stands by date without the label. Featured profiles are left out of the list only when no search or
  filter is set, because only then is the carousel shown. Coming back to the window does not reload the list.
- For pr-7: the website does not mention Boosts yet: neither their price, nor the ones a plan includes, nor their terms.

### pr-6: Free takeover

- Remove the fee, its checkout, its price on the admin site and its emails. Open requests continue for free.
- Transfer control when the candidate's phone, selfie and identity document are all approved. Until then the profile
  stays hidden and the candidate sees what is left to do.
- Keep plan time, any waiting renewal and unused included boosts on the profile.
- Ownership payments already open: cancel those without a receipt. List those with a receipt for the owner to refund.
- Past ownership payments stay on record.
- **Done when:** a candidate with no plan takes over from Sri Lanka and from abroad without paying, cannot do so
  before the checks are approved, and keeps the plan and boosts.

As built (25 Dec 2026, migrations 0052 and 0053, not applied to Neon):

- `app.finish_takeover` passes the profile on. It runs when a document is approved, when a phone is verified, and when
  the request opens, so the order of the checks does not matter. Someone already checked gets the profile at once.
- "Checks approved" is `app.identity_check_state`: a verified phone and an approved document that came with a selfie. A
  document approved before selfies were required does not count, and the screen offers to send it again.
- The profile stays hidden after it passes; the candidate publishes it. A draft the manager had finished is not
  published by itself either.
- After withdrawn consent, taking over also lifts the objection. If the manager was still there, they are told.
- The manager's own hand-over (`hand-over`) is as before: control passes at once, and the profile stays hidden until the
  candidate's checks are approved. It now also closes an open request and lifts the objection, which used to leave a
  profile nobody could publish.
- Ownership prices are closed and stay as history. An open fee without a receipt is cancelled. One with a receipt waits
  in the payment queue marked "Free now: refund it"; it can be refunded (reason `fee_removed`) or rejected, never
  approved (`FEE_REMOVED`) and never sent again. The profile passes whatever is decided about the money.
- Emails about a rejected or refunded Boost or fee name what was paid for. They used to say "your plan".

### pr-7: Words, website and terms

- Website pricing page: add Free and Boost beside the plans, features per plan, the fees note and the no-guarantee
  note.
- Replace "unlimited" for Premium interests everywhere; update shortlist, renewal, boost and expiry texts in the app,
  emails, FAQ, help and terms.
- New refund terms version `refund-v2`, because renewal and upgrade terms change. Payments already made keep `v1`.
- Sinhala: changed texts go on the existing waiting list for the translator.
- Keep Featured and Boost clearly apart, and promise nothing for either.
- Rewrite the affected sections of `OWNER-DECISIONS.md`; until then its v1.1 section overrides them.

As built (25 Dec 2026, migration 0054, not applied to Neon):

- The public price list (`GET /api/v1/plans`) also gives the Free shortlist limit and the Boost price, so the pricing page
  follows the admin site. While "Sell Boosts" is off, the page shows no Boost.
- Free is the first card. Boost is a box under the plans, not a fifth card, so nobody takes it for a plan.
- `refund-v2` is written by the database (migration 0054). The app sends the version it showed; the server refuses an old
  or missing one (`REFUND_TERMS_CHANGED`) and asks the member to reload. Payments made before keep `refund-v1`.
- The terms have a new section 10, "Boosts and Featured profiles", so refunds is section 11 and the rest move by one. The
  privacy policy says that viewings are recorded. Both are still drafts for the lawyer (`docs/LEGAL-REVIEW.md`).
- Sinhala: where the old Sinhala stated a rule that no longer holds, it was removed and English shows until the
  translation comes. Where it is still true, it stays. All of it is on the waiting list
  (`packages/shared/src/i18n/waiting/si.json`).
- The expiry email names Boosts that would be lost.
- Found, not changed: the terms and help still say "up to 3 profiles" for a manager and describe signing in with a code. Corrected in pr-8.

### pr-8: Full check

- All tests, type checks and the site build. Walk through Free, Starter and both Premium plans, in LKR and USD, at
  phone and desktop width, in the sandbox.
- Rehearse the migrations on a copy that already has plans, open orders and boosts.
- Recheck that the backup reviewer is refused on every new payment address.

As checked (25 Dec 2026):

- Tests: api 331, website 5, text scripts 9, all passing. Type checks and all builds pass; the site check reports no
  problems.
- Migrations 0041–0054 rehearsed on a throwaway database filled by the old app (`b60ed1e`): 24 members and 28 payments
  (running, waiting, open, held, rejected and refunded plans, Boosts and Featured). Running plans keep their end dates;
  open orders keep their price, calendar months and `refund-v1`; every member and owner page opens. This was the local
  test database (PGlite), not Neon: roles and ownership there are checked only when the migrations run.
- After the release, an old open order first needs the payer's country confirmed. One in the wrong currency can only be
  rejected or refunded. An old Premium 3 to 6 month upgrade order becomes a renewal: it starts when the current term
  ends and no day is lost.
- Backup reviewer: every `/owner/` address answers 403, and every owner-only database function refuses the reviewer, a
  member and an owner without the second sign-in step. Both checks are tests that read the list from the code and the
  database, so a new address or function is covered by itself.
- Walked through in the sandbox: Free, Starter, Premium 3 and 6 months, in LKR and USD, at 390 and 1280 px, with a renewal
  and an upgrade. Terms are exactly 30, 90 and 180 days; the daily, shortlist and Boost limits hold in both currencies;
  no plan page is wider than the screen.
- Corrected: help and terms say one profile per account and signing in with a password; the privacy policy mentions the
  password; checkout no longer says "bank transfer" to somebody who pays with Wise or PayPal; "Ask us to change it" is
  underlined. The Sinhala of these texts is on the waiting list.
- Found, not changed: the privacy policy says "date of birth", but members choose an age and only an approximate date is
  kept (`docs/LEGAL-REVIEW.md`).

## 6. Order and risk

pr-0 comes first and stands alone. pr-1 comes before pr-2 and pr-5. pr-3 and pr-4 do not depend on each other. pr-6
needs pr-2 and pr-5, because it moves renewals and boosts. pr-7 comes last, when the rules are settled.

| Risk | Protection |
| --- | --- |
| A waiting renewal cuts off a paying member | One function decides access; no renewal is created until every reader uses it |
| New prices go live before the new rules | Release pr-1 to pr-8 together: run the migrations and put the new version live in one go |
| Members lose what they already bought | Running plans keep their end date and limits; open orders keep their price |
| Terms on the site differ from the app | pr-7 ships in the same release |
| Wrong residence blocks an honest member | The owner can correct it at any time, with a note |
| Social links seen by someone the member did not choose | The switch starts off for everyone |

## 7. Needed from people before launch

- **Owner:** real bank and Wise details, and PayPal's terms for business use. Check what a USD 5
  boost leaves after provider fees.
- **Lawyer:** renewal, upgrade, boost forfeit and refund wording, and the viewing log and the
  residence check in the privacy policy.
- **Translator:** the changed Sinhala texts.
- **After 60 days:** review conversion. Any change is a new price version.
