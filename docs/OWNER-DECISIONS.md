# Favorite Hearts: Owner Decisions

Draft v1, 19 October 2026. Every rule below is a provisional default until the owner, a lawyer and an accountant have approved it. Items marked [RECOMMENDED, NOT YET DECIDED] are suggestions, not decisions.

This file overrides anything that conflicts with it in the demo, the pricing page, the FAQs and the terms. Transcribed from Appendix A of `docs/Favorite-Hearts.pdf` (Parts 1 and 2). Engineering detail, conflicts and open questions are in that handbook (chapters 14–15).

## Pricing v1.1 (24 and 25 Dec 2026)

The owner's "Approved Specification v1.1" and six answers, in short. Sections 1 to 5a, 9 and 10 below were rewritten to match on 25 Dec 2026; if anything still differs, this section counts. How each rule was built is in `docs/PRICING-V1.1-PLAN.md`.

- **Prices:** Starter 30 days LKR 1,990 / USD 15; Premium 90 days LKR 4,990 / USD 39 with 1 boost; Premium 180 days LKR 8,490 / USD 69 with 2 boosts; Boost 168 hours LKR 699 / USD 5. Days are exact 24-hour periods.
- **Limits:** shortlist 10 (Free), 20 (Starter), unlimited (Premium). Premium interests are "Up to 30 interests a day", never "unlimited".
- **Renewal** starts when the current term ends. Both Premium plans are one tier.
- **Renewal grace:** paid access continues for up to 72 hours after expiry while a renewal receipt sent before expiry is in review. Rejection ends it at once. After 72 hours access stops until approval.
- **Featured** stays free, needs no plan, and is separate from Boost. Neither promises views, interests or connections.
- **Boosts:** 1 active and 1 waiting. Up to 3 labelled places on a Discover page, default sort only, in fair rotation. The member starts included Boosts before the plan ends. Time runs while paused. An upheld report or engaged/married ends them; wrongful moderation gives the time back. The owner can switch sales off.
- **Takeover is free** in every country (replaces the ownership fee of 2 Dec 2026). The candidate completes the identity and account checks first. Plan time and unused included boosts stay with the profile.
- **Sorting:** the five orders that need no score. No scores or percentages, and no new order without the owner's approval.
- **Residence** is declared at registration and confirmed by the owner at the first payment review. Sri Lanka pays LKR, everywhere else USD. Members cannot switch; a change goes to manual review.
- **Social links:** one switch, "Show my social media links to mutual connections", for all current and future connections (replaces permission per connection). Never before mutual acceptance.

## Part 1: Owner decisions

### 1. Business model

- Matrimony only. No dating, no chat. Horoscope features are out of scope for launch (the "how important is horoscope matching" preference field stays). Members may switch on "Open to horoscope discussions", shown as a tag on their profile; no birth details are collected (2 Dec 2026).
- Creating and publishing a profile is free, once verification is complete (see section 5).
- Payment unlocks sending requests, seeing who sent interest, and accepting requests.
- Members without a plan can browse all published profiles, save up to 10, and receive interests. Of received interests they see only how many there are: no name, age, occupation, photo or time (25 Dec 2026). They cannot send or accept interests, and they see no contact details.
- The old pricing page, FAQ text and terms that say a paid subscription is needed to publish are wrong and must be replaced. The old Essential/Signature/Premier tiers and their human services (profile presentation help, personal profile review, priority support, onboarding guidance) are dropped.

### 2. Plans and prices

| Plan | Length | Interests | Shortlist | Boosts included | Sri Lanka | Abroad |
| --- | --- | --- | --- | --- | --- | --- |
| Free | No limit | Receives only; sees how many | 10 | None | LKR 0 | USD 0 |
| Starter | 30 days | Up to 5 a day, 30 in 30 days | 20 | None | LKR 1,990 | USD 15 |
| Premium 3 months | 90 days | Up to 30 a day | No limit | 1 | LKR 4,990 | USD 39 |
| Premium 6 months | 180 days | Up to 30 a day | No limit | 2 | LKR 8,490 | USD 69 |
| Boost (an extra, not a plan) | 168 hours | None | None | | LKR 699 | USD 5 |

These replace the prices of 19 October 2026 (25 Dec 2026).

- A day of a plan is exactly 24 hours, not a calendar day. The daily count of interests starts again at midnight, Sri Lanka time.
- Store money in minor units with currency and a price version. Prices must be configurable, never hard-coded.
- Premium is advertised as "Up to 30 interests a day", never as "unlimited".
- Plans and Boosts give the features described. Nothing may promise matches, views, replies or connections.
- Who gets which price: the country the paying member lives in. Sri Lanka pays LKR, everywhere else USD. The member declares it at registration and the owner confirms it when reviewing the first payment, against the payment source and the documents already on file. Members cannot switch currency; they can ask for a change with a reason, and the owner decides. A Sri Lankan NIC does not show residence, so a mismatch is a question for the owner, not an automatic rejection. Collect only the evidence needed.
- Each profile has its own plan and its own limits. A manager running several profiles buys a plan per profile.

### 3. Plan rules

- No automatic renewal. Payment is manual (see section 9).
- Upgrading (Starter to Premium): the new plan replaces the current one when the payment is approved. The unused days, and those of a waiting renewal, are lost. Before paying, the member sees how many days that is and what they are worth, and confirms it. Downgrades are blocked while a plan is active.
- Renewing is allowed in the last 7 days of a plan. The new term starts when the current one ends, so no days are lost. Both Premium plans are one tier, so one can be renewed with the other. Only one renewal can wait. If the payment is approved after the plan and its grace have ended, the term counts from the approval.
- When a plan expires, the member can no longer see anyone's contact details, social links or unblurred photos, including existing connections. Connections stay on record and can still be opened and ended, and details reappear on renewal. Included Boosts that were not started are lost.
- Show members a clear expiry warning before it happens, with the date and what will be hidden.
- Renewal grace: if the renewal receipt was sent before the plan ended, paid access continues for up to 72 hours from the original end while it is in review. A rejection ends it at once, with the reason. After 72 hours access stops until approval. A receipt sent after the end gives no grace, and a first purchase or an upgrade has none.

### 4. Requests and connections

- A request becomes a connection only when both sides accept. If someone declines, nothing unlocks.
- A connected member can withdraw at any time. Withdrawing removes both sides' access to each other's details from then on. Log every withdrawal.
- After a decline or withdrawal, the same person may send a new request after 7 days.
- [RECOMMENDED, NOT YET DECIDED] Cap re-sends at 2 attempts per pair, and the receiver can always block.
- ~~After both accept, all contact details and social handles are shared by default.~~ Replaced 2 Dec 2026: nothing is shared when two members match. Contact details and social handles are two separate permissions: either side asks for each one, and the other side (the candidate once joined, otherwise the manager) grants or declines each, and can withdraw it later. Connections made before this change keep sharing both, as if granted.
- Changed 7 Dec 2026 (owner's review notes, D-R1): contact details are shared with both sides as soon as they accept each other, with no ask or grant. Social handles stay a separate permission, asked for and granted as above. Connections made before this change keep what they have, and an expired plan still hides both (section 3). Because contact details are shared again by default, lawyer item 2 (an unconfirmed candidate's details shared on the manager's word) applies to them in full.
- Changed 25 Dec 2026: social links are no longer asked for or granted per connection. Each profile has one switch, "Show my social media links to mutual connections", off at first. It applies to all current and future connections, and never before both accept. The candidate controls it once they have joined, otherwise the manager.
- Each time a member opens a connection's contact details or full gallery, it is recorded: who, whose profile, which kinds of details and when, never the details themselves. Only the owner can read this record (25 Dec 2026).
- Sharing contact details applies equally to profiles whose candidate has not confirmed yet, so unconfirmed candidates have their details shared on the manager's word. This is a high-risk decision: the lawyer must approve it, the guardian must confirm in the terms that they have the candidate's permission, the log must record exactly what was shared and when, and the candidate gets a one-click takedown once they appear.
- A candidate's phone number on a guardian-managed profile does not need to be verified, but it must be labelled "not verified by candidate" until the candidate confirms.
- Hiding senders is enforced on the server. Without a plan, the browser receives only the number of interests, nothing about who sent them.

### 5. Profiles, managers and verification

**Self-managed profile.** Published only after both: staff approve an identity document, and the member verifies their phone by SMS code.

Accepted documents: NIC, passport, or driving licence. Badge wording must say "identity document reviewed", never "government verified".

Signup: by SMS or by email, the member's choice.

**Guardian-managed profile:**

- A manager may publish for a candidate. Only the manager's identity document is reviewed, and the manager verifies their own phone.
- One profile per account, own or managed (decided 20 Nov 2026, replacing "up to 3 per manager"); the database enforces it, and accounts that already held several keep them. Agencies are not supported in v1.
- A manager gives their own name and, optionally, the candidate's email at step 1; that email is kept private and the candidate is invited there when the manager finishes setup (20 Nov 2026).
- Finishing setup publishes the profile if the checks are done; otherwise it publishes automatically once staff approve the document or the phone is verified (20 Nov 2026).
- The manager invites the candidate by link. The link is single-use, expires in 24 hours, and requires a code sent to the phone or email the manager entered for the candidate. The candidate contact must differ from the manager's. Sending a new link cancels the old one, with a limit on resends.
- The candidate can accept or decline the invitation. Declining shows only an end screen. After accepting, the candidate's workspace offers a phone check, a selfie and an NIC check, and then the manager's privileges (2 Dec 2026).
- Manager privileges (2 Dec 2026): editing the profile and handling interests always stay with the manager. The candidate can switch only "Upload photos" on or off.
- Removing the manager or withdrawing consent (2 Dec 2026): either takes effect immediately. Removing the manager ends the manager's access at once (requests, connections and contact details) and pauses the profile. Withdrawing consent unpublishes the profile at once, withdraws its pending sent interests, and ends its connections after a grace period the owner sets (default 7 days). To get the profile back the candidate asks for it and completes their phone, selfie and identity document checks; it then passes to them by itself, for free in every country (25 Dec 2026, replacing the one-time ownership fee of 2 Dec 2026). The remaining plan time, a waiting renewal and unused included Boosts carry over. This needs its own test.
- Badges (2 Dec 2026): Manager verified (unchanged); Candidate consent verified (the candidate accepted and checked their phone; replaces "Candidate confirmed"); Candidate verified and Candidate identity verified (phone, selfie and NIC all approved). Each badge shows its state to the profile's own people: not submitted (grey), waiting for review (half-coloured) or earned. Other members see earned badges, and "not verified" tags for the rest (for example "Candidate selfie not verified").
- Badge order and names (7 Dec 2026, owner's review notes): Manager verified, Candidate consent verified, Candidate identity verified, then Candidate selfie verified (the former "Candidate verified", same meaning). The selfie is sent together with the identity document, so it cannot be checked without one.
- Selfie (2 Dec 2026, replacing the owner switch of 5 Nov): every identity check includes a selfie, reviewed by staff with the document. Members can filter Discover to "selfie verified" profiles.
- Age: minimum 18. For guardian-managed profiles age is enforced by the manager's declaration only, backed by the terms and the report system. This is HIGH RISK: nothing technical stops a minor being listed. The lawyer must approve this before launch.
- [RECOMMENDED, NOT YET DECIDED] Ask the candidate to confirm their date of birth when they join via the invite link.

### 5a. Discovery, promotion and comparison (2 Dec 2026)

- Boost (25 Dec 2026, replacing the 24-hour Boost of 2 Dec 2026): 168 hours, paid like a plan and approved by the owner, or included in a Premium plan and started by the member before the plan ends. It works with or without a plan, for a published and verified profile. One can run and one can wait.
- Boosted places: up to 3 on a Discover page, labelled "Boosted", in the default order only, and only for members whose filters the profile matches. Boosted profiles take turns, so no profile is always shown.
- Boost time keeps running while the profile is paused. Engaged or married, deletion, or an upheld report ends a Boost without a refund. Time lost to a report that was dismissed, or to a suspension that was lifted, is given back. The owner can switch Boost sales off and sets the price in admin.
- Featured: the owner picks profiles to feature for 7 days. It is free, needs no plan and cannot be bought. They appear in a carousel at the top of Discover with a "Featured" badge. Standard profiles show no badge. Featured and Boosted are always shown and described as two different things.
- Discover order: Featured carousel, active filters, then the list with its boosted places.
- Profile cards show "Online" (active in the last 5 minutes), "Recently active" (last 7 days) or "Newly joined" (first published in the last 7 days); never the exact time. Lawyer to confirm showing activity.
- No scores or percentages anywhere (25 Dec 2026, replacing the shared values score). Discover keeps the five orders that need no score; a new order needs the owner's approval.
- Compare: up to 3 profiles at once, with match, partly or different for each topic, against the member's own choices. No total.
- Manager tags read "Self-managed" or "Managed by mother" (father, guardian, family member, authorized person).

### 6. Profile fields and sensitive data

- Religion, marital status: kept as in the demo, optional where possible.
- Caste: optional, shown on the profile if the member chooses, and others can filter by it. Requires explicit consent when entered, a "prefer not to say" option, never visible to anonymous visitors, removable any time. Likely special-category data: lawyer to confirm.
- Caste list (7 Dec 2026, D-R2): caste is chosen from one list, used both when entering it on the profile and in the Discover filter, with "Other" and "Prefer not to say". The list is a developer's draft for the owner, the Sinhala reviewer and the lawyer to check. Values entered as free text before the list keep working.
- Income: optional, entered as a range, shown on the profile, labelled "self-declared".
- Age (20 Nov 2026): members choose an age (18-75), not a birth date; we store an approximate birth date (today minus the age) and only ever show the age. City is optional. Occupation, education level, languages and hobbies come from lists (drafts, with Sinhala, for the owner and translator to review); lifestyle answers are required to finish setup.
- Photos: up to 5 per profile, one of them the cover photo.

### 7. Photos, reporting and moderation

- The member can switch the cover photo on or off for others. The other photos stay blurred until both sides accept.
- The blur is real: the server sends a separate blurred image to anyone not yet allowed, and originals stay in private storage.
- No photo is visible to anonymous visitors.
- Photos appear immediately. Staff review only reported photos. During document review, the reviewer may glance at the cover photo at no extra cost.
- Reports: serious categories (explicit content, minors, threats, scam) hide the content after 1 report. All others hide after 3 reports from different verified members. Staff review every auto-hide quickly, and wrongly hidden content is restored. Repeated false reporting has consequences.
- Involving minors: staff need a written procedure, and the lawyer advises on reporting obligations.
- Pause and finish: a member can pause or hide their profile at any time. A member can also mark themselves "engaged or married", which hides the profile and ends the plan. Warn them clearly that remaining plan time is forfeited.

### 8. Data retention and deletion

- Verification documents: kept 90 days after approval, then deleted automatically. Rejected documents and documents of members who delete their account follow the same limit. A scheduled job does this, and every run is logged.
- After approval keep only: document type, reviewer, date and decision.
- One "Delete account" option (2 Dec 2026): there is no separate "delete profile". Deleting the account deletes its profile too; a profile whose candidate has joined is handed to that candidate instead, so nobody erases someone else's profile.
- Account deletion: the profile disappears immediately. Profile text, photos, contact details, social handles and documents are deleted. A limited set of records is kept for 6 months: payment records, reports and blocks, the audit log of staff actions, and a scrambled form of email and phone to stop banned users re-registering.
- The accountant must confirm whether payment records need to be kept longer than 6 months. Keep them separate from member profiles, with no photos or documents.
- The privacy policy must list exactly what is kept and for how long, and state that details already shared with connections cannot be recalled.
- Never accept documents by WhatsApp or email. Members upload only through the secure form.

### 9. Payments and refunds

- Manual bank transfer. Local: LKR transfer. Diaspora: international transfer into a USD account (SWIFT), or manual Wise/PayPal-style payment, with proof uploaded.
- Each member gets a unique payment reference. A plan activates only after staff match the payment to the reference in the actual bank or Wise statement, not just the uploaded image.
- Only the owner approves payments. The backup reviewer has no access to payment screens. This is enforced by permissions in the database, not by hidden buttons.
- Approval must be transactional and idempotent. A duplicate approval can never activate a plan twice.
- PayPal stays off until the owner has confirmed the account terms and the receiving route; the confirmation is recorded (25 Dec 2026).
- A rejected payment can be sent again with a new receipt, on the same reference and at the same price, unless another payment was started or the plan change is no longer allowed (25 Dec 2026).
- Prices are before any bank or currency conversion fees; the member pays those. The pricing page, the checkout and the terms say so.
- PayPal-style payments can be disputed later. The terms must say what happens to the plan if that occurs.
- Refunds: none once a plan or Boost is active, except duplicate payments, mistaken payments, and failures on our side. Say this on the pricing page and at the payment step, and have the member confirm they read it. If a member is suspended for breaking the rules, remaining time is lost, and the terms say so.
- Refund terms `refund-v2` (25 Dec 2026) add: a renewal starts when the current plan ends; an upgrade loses the unused days of the current plan and of a waiting renewal; included Boosts not started before the plan ends are lost; engaged or married, or deleting the profile, ends the plan and its Boosts; an upheld report ends a Boost. Payments made under `refund-v1` keep it. The lawyer has to approve these terms.
- Do not invent bank details. The owner supplies real ones.

### 10. Staff, support and launch

- Reviewers: the owner plus one trusted backup. Each has a separate account with two-step login. The backup signs a confidentiality agreement and access is removed immediately if they leave.
- The backup handles documents and reports, not payments.
- Promise review of documents and payments within 48 hours at launch, and tighten it only after real volume shows it is realistic.
- The admin side needs a control to pause new signups or document submissions if the review queue is overwhelmed.
- Plan a recovery path for the owner's own admin account if the phone with two-step login is lost.
- Admin panel (decided 12 Nov 2026, A1–A9; how it is built is in docs/ADMIN-PANEL-PLAN.md, how to run it in docs/ADMIN-RUNBOOK.md):
  - A1: a separate admin site, admin.favoritehearts.com, behind Cloudflare Access (only the staff emails can open it).
  - A2: still only two roles, the owner and one backup reviewer. The backup reviewer never sees payments, plans or prices.
  - A3: staff sign in with a passkey, or a password and an authenticator code; backup codes for a lost phone.
  - A4: the panel covers members and content, an overview and logs, staff management, and the rules below.
  - A5: suspending a member hides their profiles and stops them, keeps their connections, and pauses plan time until it is lifted.
  - A6: a ban deletes the account and bars its email and phone from signing up again for 6 months.
  - A7: security alerts go to a dedicated mailbox (security@favoritehearts.com, to be created).
  - A8: no limit on where staff sign in from.
  - A9: built security first, in seven phases.
  - The owner can change these rules on the admin site, within set bounds, and every change is recorded: the wait before the same pair can ask again, saved profiles without a plan, photos per profile, how many reports hide content (serious and other), when renewal opens, the renewal grace, (the manager profile limit was retired on 20 Nov 2026: one profile per account).
- Member sign-in (decided 11 Nov 2026, replacing the email-code sign-in): members sign up with an email address or phone number and a password, and confirm the address once with a code at sign-up (an email holds the code and a one-step link; a phone gets an SMS code). After that they log in with the address and password, with no code. Passwords are at least 8 characters, and common passwords are refused, checked on our own server. Repeated wrong passwords lock the address for a while. A forgotten password is reset by an email link; phone-only accounts reset through support until SMS is set up. The email-code sign-in is removed, and the candidate's invitation asks for a password instead of a code.
- Discover and after log-in (decided 12 Nov 2026, replacing "only verified members browse" of 29 Oct 2026): every signed-in member can browse Discover and open published profiles without verification. Photos stay blurred and contact details private until both accept, as before. Publishing still needs the phone verified by SMS and the identity document reviewed, so sending requests and filing reports still need verification. After a new account is confirmed, the member goes straight to creating their profile; after every log-in, to Discover.
- Support channels: email, WhatsApp (WhatsApp Business app, two-step verification on) and phone, all on a new dedicated SIM. The site lists the official numbers and states that staff never ask for passwords or verification codes.
- Contact us in the app (7 Dec 2026, D-R3): the call and email cards show the number and address. Facebook, YouTube and TikTok cards always show with their logos after Email; each button reads "Coming soon" until the owner supplies the page's URL (`apps/website/site.config.json`). The "Help and policies" links are removed from that page.
- Floating menu (7 Dec 2026, owner's review notes): Interests and Connected are locked until the member's checks are done (phone and identity document). Once verified, both open. Without a plan the member cannot send interests and sees only how many were received, as above; Connected lists the connections without their contact details (25 Dec 2026; it used to stay locked until the member had a plan). Shortlist, Connected and Interests show counts (saved profiles, connections, interests sent).
- Launch: open to everyone from day one. The site will look empty at first. Fake profiles or invented testimonials are forbidden. Plan a real founding group before opening if possible, and load-test before launch.
- Languages: English and Sinhala at launch. Tamil is hidden (not deleted) until fully translated. A trusted native Sinhala speaker reviews all Sinhala text before launch. Export all text to a spreadsheet (English and Sinhala columns) so the reviewer never touches code. Terms and privacy wording in Sinhala also go to the lawyer, and one language is named the official version.

## Part 2: Risks and items needing a human

### Lawyer must review before launch

1. Age rule for guardian-managed profiles (manager's declaration only).
2. Default sharing of an unconfirmed candidate's details after mutual acceptance.
3. Retention periods (90 days documents, 6 months other records) and the deletion list.
4. Caste and religion as sensitive data, and consent wording.
5. Terms, privacy policy and refund terms, in English and Sinhala.
6. Obligations if content involving a minor is reported.
7. Whether Sri Lanka's data protection law applies and what registration or duties follow.

### Accountant must confirm

1. How long payment records must be kept.
2. Tax treatment of receiving member payments, especially into a personal account.

### Business risks to decide knowingly

- Business is not registered and registration is planned after launch. Terms and policies must name a legal operator, service accounts and contracts will need transferring later, and the owner is personally liable until then.
- Payments go into a personal bank account. This can cause tax and compliance problems, and banks may question many incoming transfers. Wise and PayPal personal accounts often forbid business use. Check each provider's terms and confirm they can receive these payments.
- Budget under USD 500 for building and reviewing, against an open day-one launch holding identity documents, private photos and payment proofs. The owner ranked priorities: (1) independent developer security review, (2) enough Replit credits, (3) developer account setup, (4) lawyer review. Recommendation: move the lawyer above account setup, at least for a short review of the lawyer points above.
- Single payment approver. If the owner is unavailable, paid members wait.
- Account ownership rule: every account (Supabase, Cloudflare, GitHub, email provider, domain) is created under the owner's email or business with the owner as owner. The developer is added as a collaborator and removed when the job ends.

### Developer review checklist (independent, before launch)

- Database access rules tested with real separate accounts: anonymous, member A, member B, candidate, manager, revoked manager, reviewer, owner.
- The blur and the sender-hiding cannot be bypassed from the browser.
- Contact details and private photos are never sent before mutual acceptance.
- Blocks, withdrawals, expiry and takeover remove future access immediately.
- The backup reviewer cannot open payment screens, even by calling the API directly.
- Payment approval is idempotent under simultaneous clicks.
- Upload spoofing, oversize files and unauthorised file paths fail safely.
- Admin two-step login is enforced by the backend, not only the interface.
- Invite links are single-use, expire in 24 hours, and cannot be replayed.
- Rate limits on sign-in, codes, requests, invitations, reports and uploads.
- Document deletion at 90 days actually runs, and backups restore both the database and the files.
- Real emails and real SMS arrive, including to Sri Lankan and overseas numbers.
