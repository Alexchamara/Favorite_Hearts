# Owner's review notes, December 2026

The owner's "UI/UX Review & Feedback Notes" (`fullnotes.pdf`, transcribed from notebook pages IMG_6014–6018 and
IMG_6049–6057) reviewed the member app after the spec-0…spec-8 work. Work runs on branch
`feat/review-notes-dec-2026` (from `feat/spec-dec-2026` at `a57175c`) in phases fb-0…fb-7. Each phase ends with a
commit, an annotated `fb-N` tag and a stop for review. Nothing is pushed or migrated on Neon unless asked.

## Decisions (7 Dec 2026)

Recorded in [OWNER-DECISIONS.md](OWNER-DECISIONS.md).

| # | Decision |
| --- | --- |
| D-R1 | Contact details are shared with both sides as soon as they accept each other. Social handles keep the ask-and-allow permission. |
| D-R2 | Caste comes from one drafted list, used in profile setup and the Discover filter, with "Other" and "Prefer not to say"; owner, Sinhala reviewer and lawyer check it. |
| D-R3 | Contact us always shows Facebook, YouTube and TikTok cards; each reads "Coming soon" until its URL is set. |

Defaults taken with the plan (change any on request):

- A self-managed profile reads "Your verification" where a managed one reads "Manager verification".
- "Candidate verified" is renamed "Candidate selfie verified" (same meaning).
- A locked item in the floating menu explains why and links to Trust & access or the Plan page.
- Income stays in About; relocation moves to the Culture & family section.

## Left open by the owner

- Candidate verification stays unchecked: it needs hosting to try end to end.
- The Reporting feature still needs the owner's check.

## Checklist

Status: `todo`, `done` (with the phase tag), or a note.

### 01. Profile creation, Step 5

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 1.1 | Align the letter card: name, then small location, profession and tags | fb-2 | done (fb-2) |
| 1.2 | Profile card background matches the scrollable area | fb-2 | done (fb-2) |
| 1.3 | Edit buttons as icons only, at the right of each heading | fb-2 | done (fb-2) |
| 1.4 | Contact info says whose it is | fb-1, fb-2 | done (fb-2) |
| 1.5 | Social handles with their logos | fb-1, fb-2 | done (fb-2) |

### 02. Trust & access

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 2.1 | Page name "Trust & access" top left | fb-2 | done (fb-2) |
| 2.2 | "Manager verification" heading; "Phone check", "Manager's identity document" | fb-2 | done (fb-2) |
| 2.3 | "Invite the candidate"; second heading "{name}'s contact information" | fb-2 | done (fb-2) |
| 2.4 | Candidate contact info editable with Edit and Save | fb-2 | done (fb-2) |
| 2.5 | Badge order: manager, consent, identity, selfie; selfie needs the document | fb-2 | done (fb-2) |
| 2.6 | A distinct, bigger icon per badge so the grey, half and full states read clearly | fb-2 | done (fb-2) |
| 2.7 | "Boost your profile" card aligned like the plan cards | fb-2 | done (fb-2) |

### Privacy & safety

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 3.1 | Blocked accounts first, then reported accounts | fb-3 | done (fb-3) |
| 3.2 | Blocked card adds age and location in small text | fb-3 | done (fb-3) |

### 08. Discover

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 8.1 | Boost as an icon button on the right; "Your preferences" on the left | fb-4 | done (fb-4) |
| 8.2 | Featured profiles carousel missing | fb-4 | works (fb-4): shows in the sandbox; see the fb-4 log |
| 8.3 | Boosted profiles section missing | fb-4 | works (fb-4): shows in the sandbox; see the fb-4 log |
| 8.4 | Age from/to as scrollable lists | fb-4 | done (fb-4) |
| 8.5 | Height from/to as lists in feet and cm | fb-4 | done (fb-4) |
| 8.6 | Languages as a multiple choice | fb-4 | done (fb-4) |
| 8.7 | Caste as a dropdown list | fb-1, fb-4 | done (fb-4) |

### 09. Profile card (feed)

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 9.1 | Activity tags under the photo, left aligned; blinking yellow online dot | fb-4 | done (fb-4) |
| 9.2 | Shared values score at the card's normal size | fb-4 | done (fb-4) |
| 9.3 | Value tags not displayed | fb-4 | works (fb-4): shown when the member chose values; see the fb-4 log |
| 9.4 | "Send interest" button wide enough | fb-4 | done (fb-4) |
| 9.5 | Featured and Boosted badges top left, own colours; standard cards white, no icon | fb-4 | done (fb-4) |

### 10. Compare profiles

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 10.1 | Name and age bigger; location and profession small under them | fb-5 | done (fb-5) |
| 10.2 | Quick summary as a left-aligned paragraph, names bold, details in italics | fb-5 | done (fb-5) |

### 11. Full profile

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 11.1 | About: smaller Shortlist button, no text, at the bottom before the safety card | fb-6 | done |
| 11.2 | About: Send interest next to Shortlist | fb-6 | done |
| 11.3 | About: income stays; relocation moves to Culture & family | fb-6 | done |
| 11.4 | Safety card smaller, no heading icon, red Block button | fb-6 | done |
| 11.5 | Family & values: parents' professions always, names locked and blurred until accepted | fb-6 | done |
| 11.6 | Family & values: Shortlist, Send interest and safety card at the end | fb-6 | done |
| 11.7 | Contact & social handles: no phone icon or @ before the headings | fb-6 | done |
| 11.8 | Contact details after acceptance; social handles by separate permission (D-R1) | fb-6 | done |
| 11.9 | Contact & social handles: Shortlist, Send interest and safety card at the end | fb-6 | done |

### 12. Contact us and the floating menu

| # | Note | Phase | Status |
| --- | --- | --- | --- |
| 12.1 | Facebook, YouTube and TikTok cards with logos; number and address in the call and email cards | fb-1, fb-7 | done |
| 12.2 | Remove "Help and policies" | fb-7 | done |
| 12.3 | Counts on Shortlist, Connected and Interests (sent) in the floating menu | fb-7 | done |
| 12.4 | Interests and Connected locked before verification; Connected locked until a plan | fb-7 | done |

## Phase log

### fb-0 Records

Decisions D-R1…D-R3 and the badge, contact-page and floating-menu rules added to OWNER-DECISIONS; the caste list and
automatic contact sharing added to LEGAL-REVIEW; this checklist written.

### fb-1 Shared pieces

- `apps/member/src/components/brand-icons.tsx`: `BrandIcon` for Facebook, Instagram, LinkedIn, TikTok, YouTube, X,
  WhatsApp (website: lucide Globe), in brand colours or the text colour. Used from fb-2 on.
- `contactOwners()` / `contactOwnerLabel()` in `features/profile/options.ts`: "Nimali’s phone", "Mother’s email",
  "Mother’s Instagram" (text `contact.owner`). Used from fb-2 on.
- `CASTES` in `packages/shared/src/lists.ts` (16 draft names, labels `option.caste.*`, Sinhala blank in the waiting
  list). Profile setup's caste field is now a list with "Other" (typed); a stored value outside the list opens as
  "Other" with its text. Caste is shown through the list's labels on the profile, Step 5 and the filter chip.
- Checks: typecheck clean; `npm test` 259 API tests and the text tests pass. Sandbox: Chathu's stored "Govigama"
  opens selected; "Other" shows the typed field.

### fb-2 Step 5, Trust & access, Boost card

- Step 5 (`ReviewStep.tsx`): the letter card sits on the preview's own tint; kicker, name and age, then place, work
  and the manager tag in small text on one left edge. Each part's edit button is an icon at the heading's right
  (labelled "Edit {part}"). Contacts read "Vihan’s phone", "Mother’s phone"; social handles show their logo, the
  handle and whose it is.
- Trust & access (`VerifyPage.tsx`): page name "Trust & access" top left (no kicker); the account's own checks are
  headed "Manager verification" for a manager, "Your verification" otherwise, with "Phone check" and "Manager’s
  identity document" / "Your identity document".
- Invite the candidate (`CandidateInviting.tsx`): kicker "Invite the candidate", heading "{name}’s contact
  information"; each saved email or mobile has Edit, then Save or Cancel. The API's
  `PATCH /profiles/:id/contacts/:contactId` now also takes `value` (whoever can edit the profile; checked against the
  contact's own kind and stored normalised; the database already clears its verification). Test in `api.test.ts`.
- Badges (`components/badges.tsx`): order manager, consent, identity, selfie everywhere; "Candidate verified" is now
  "Candidate selfie verified", and its explanation says the selfie is only ever sent with the document (it is part of
  the same submission, so a selfie without a document cannot happen). Each badge has its own icon (UserRoundCheck,
  HeartHandshake, IdCard, ScanFace) at 30px in a 52px tile, so grey, half and full read clearly.
- Boost card (`BoostCard.tsx`): stacked as the plan cards: kicker, name, text, price, "24 hours, after approval",
  button.
- Checks: typecheck clean. `npm test`: text tests pass; API 258 of 259 pass. The one failure,
  `profile-setup.test.ts` "step 2: an age is stored…", is a time-zone edge in that test: run between midnight and
  05:30 Sri Lanka time it compares a UTC date with a local one. It passes with `TZ=UTC`; nothing in fb-2 touches it.
  Sandbox: Trust & access as Chathu (self) and a new manager account; the badge states, Edit → Save of the candidate's
  email, the Boost card, and Step 5 (mounted in the wizard page with the app's own modules, since a new account cannot
  reach Step 5 here: the sandbox's phone code check answers "expired", a sandbox problem outside this phase). axe: no
  violations on Trust & access; phone width checked.

### fb-3 Privacy & safety

- `PrivacyPage.tsx`: Blocked members comes first, then Your reports.
- Blocked card: under the name, in small text, the age and the place ("29 years · Jaffna, Sri Lanka"); the name,
  the date blocked, Unblock and the card's look are unchanged.
- Migration `0039_review_blocked_details.sql` recreates `app.blocked_profiles` to also return the blocked profile's
  birth date (as text), city, region and country. The API turns the date into an age and never sends the date;
  `BlockView` gains `age`, `city`, `region`, `countryCode`. The data export maps its own fields, so it is unchanged.
  Test added to the blocks test in `requests.test.ts`.
- Checks: typecheck clean; `npm test` all pass (259 API tests, the text tests). Sandbox: as Amal, blocked Dinesh and
  reported Chathu; the page shows Blocked members, then Your reports, with Dinesh's age and place. axe: one
  `heading-order` finding on "Visibility & permissions" higher up the page, there before this phase.

### fb-4 Discover, filters, feed card

- Header (`BrowsePage.tsx`): "Your preferences" first, then Boost as a round icon-only button at the right (labelled
  "Boost my profile"); the demo's fixed 260px width is gone.
- Featured and Boosted (8.2, 8.3): no code change needed. Both show in the sandbox (Bina in the Featured carousel,
  Chathu under "Boosted profiles"). They show only while a profile has a live Featured or Boost promotion, which comes
  from migrations 0035–0038; Neon dev does not have those yet, so a Discover backed by Neon dev shows neither.
  Applying them to Neon dev is waiting on the owner's yes.
- Filters: age from/to and height from/to are lists (ages 18–75; heights 120–215 cm with feet and inches, "Height
  from" / "Height to"); Languages takes several (a profile matches any of them); caste is a list from `CASTES`, and
  a value typed before the list stays shown as typed.
- Feed card (`MemberCard.tsx`): the activity tag sits under the photo at the card's left edge; "Online" has a blinking
  yellow dot (still under reduced motion). The shared values score is at the card's text size (0.8rem). "View
  profile" and "Send interest" share the row equally. Featured cards are tinted gold and Boosted cards purple, with
  their badges top left; standard cards stay white with no badge.
- Value tags (9.3): no code change needed. They show in the sandbox (e.g. "Family", "Honesty"); a card has none when
  the member chose no values, which is likely what the owner saw.
- Checks: typecheck clean; `npm test` all pass. Sandbox as Amal: header at desktop and phone widths, both promotion
  sections, the tinted cards, and Languages "Sinhala, Tamil" saved as one filter. axe: one `landmark-unique` finding
  on the Featured carousel's region name, there before this phase.

### fb-5 Compare profiles

- `Compare.tsx`: each column's head has the name and age larger (1.55rem), then the place and the work in small text,
  then the alignment line.
- Quick summary: a left-aligned paragraph per person, best aligned first, e.g. "**Chathu** (*36 years · Galle, Sri
  Lanka · Doctor*) is **90% aligned**, across 5 things you both shared. Closest on *shared values, faith*. Different
  on *height*." Names and the percentage in bold, details and aspects in italics (texts `compare.summary.*`).
- Checks: typecheck clean; `npm test` all pass. Sandbox as Amal comparing Chathu and Bina; axe: no violations in the
  window.

### fb-6 Full profile and the contact rule

- D-R1, migration `0040_review_contact_on_match.sql`: an `AFTER INSERT` trigger on `connection` writes a `granted`
  `contact` row in `share_grant` for both profiles, so contact details show from acceptance. Withdrawal, asking again
  and the disclosure log work as before; social handles keep ask and grant; O03 still hides contacts without an active
  plan. Connections opened before 0040 keep whatever was granted then. `SHARING_POLICY_VERSION` is `sharing-v3`.
- Tests: `requests.test.ts` (accept → contacts both ways, social asked and granted, withdraw and ask again),
  `access-rules.test.ts` and `payments.test.ts` updated for the new start state.
- `MemberPage.tsx`: every tab ends with an icon-only Shortlist button (Bookmark, 44px, `aria-label` "Save {name} to the
  shortlist") beside Send interest or where the request stands (status line above), then the safety card. Relocation
  moved to Culture & everyday life; income stays in About. A card's "Send interest" opens the confirmation once, not
  on every tab.
- Safety card: no ShieldCheck column, tighter padding, 0.95rem heading, 0.85rem body in full text colour, red filled
  Block button (`--ui-danger`, text `--ui-bg`, light and dark).
- Family & values: parents' occupations always; before acceptance the name is a lock and a blurred placeholder
  ("Xxxxx Xxxxxxx", hidden from screen readers, which hear "Shared once you both accept"). The server still sends no
  name.
- Contact & social handles: no Phone or @ icon in the card headings; the contact card shows the details directly; it
  offers "Ask for contact details" only after a withdrawal.
- Texts: the send dialog lists "Your contact details (phone and email)" and says social handles still need asking;
  `relations.sharedNote`, `privacy.note.private`, `home.aside.note`, `shares.ask.body.contact` and
  `memberPage.contacts.afterAccept` follow D-R1.
- Checks: typecheck clean; `npm test` all pass. Sandbox: Bina sent interest to Amal, Amal accepted, Bina's phone showed
  at once on Amal's Contact tab with social still "Ask"; locked names before, real names after. Phone width and dark
  theme checked. axe: no new violations (the page view's h1 → h3 heading jump is older than fb-6).

### fb-7 Contact us and the floating menu

- `ContactPage.tsx`: WhatsApp and Call us show the number (076 676 9894), Email the address. Facebook, YouTube and
  TikTok always follow Email with their brand logos (`BrandIcon`); without an address in
  `apps/website/site.config.json` the button is a disabled "Coming soon" (D-R3). Instagram shows only once its address
  is set. "Help and policies" is gone from the page, with its CSS and its text (`contact.policies`). Logged-in members
  no longer have a link to the Help, Terms and Privacy pages in the app; the sign-in page footer still has them.
- Floating menu (`layout.tsx` `Dock`): a count on the icon for Interests (sent requests still waiting), Connected (open
  connections) and Shortlist, for the profile being acted for; read as "(n)" by screen readers.
- Locks: until the account's verification is approved, Interests and Connected are locked; once verified, Connected is
  locked while the profile has no active plan. A locked item is dimmed with a small lock, stays focusable
  (`aria-disabled`, read as "locked"), and pressed shows a note with a button: "Interests and Connected open once your
  verification is approved." → Trust & access, or "Connected opens with an active plan." → See plans (the profile's
  plan page). Only the menu is locked; the pages themselves are unchanged.
- Checks: typecheck clean; `npm test` all pass. Sandbox: Contact us in light and dark, phone width, axe clean. Amal
  (starter plan): Connected 1 and Shortlist 1, nothing locked. Chathu (no plan): Connected locked; pressing it shows
  the note and "See plans" opens Chathu's plan page. The before-verification lock was not seen in the sandbox (all four
  test members are verified); it uses the same check as the menu's verification badge.

## Revision notes of 24 Dec 2026

From "UI/UX Review & Actionable Revision Notes" (one page). All three sections are done.

- 1.01 `VerifyPage.tsx`: a completed check (phone verified, document approved) shows a round checkmark in its card's
  top-left corner, read as "Verified". Only on Trust & access (`marked`); the setup wizard, the profile page and the
  candidate's workspace use the same cards without it.
- 1.02 `CandidateInviting.tsx`: one short line under "{name}'s contact information"; the rest is in a tooltip
  (`HelpNote`, the demo's `.fh-info` / `.fh-tooltip`), opened by a press so it works on a phone. The new texts wait for
  Sinhala.
- 1.03 `parity.css`: the contact card's Edit button is 30px high (it was 44px: the demo's minimum height overrode the
  36px set in fb-2); the area a finger can press stays larger than the button.
- Checks: typecheck clean; `npm test` all pass. Sandbox at phone width as a manager, and as Amal with both checks
  done; axe: no violations, with the tooltip closed and open.
- 2.01 `BoostCard.tsx`, `parity.css`: the Boost card on Membership is deep purple (the Boosted badge's colour, the same
  in both themes) with a gold rocket beside the heading; a pale tint would have blended with the plan cards. Notices and
  an open payment inside it keep their own light background. Also fixed: an open payment ran past the card's right edge
  on a phone.
- Checks for 2.01: typecheck clean; `npm test` all pass. Sandbox at phone and desktop width, dark theme, and with a Boost
  running; an open payment with stand-in data. Text contrast 5.4:1 or better. axe: one `heading-order` finding on "Your
  plan", not part of this card.
- 3.01 `PhotosPanel.tsx` (`CoverSwitch`), `ProfilePage.tsx`: "Show cover photo on my ad" under Manage photos, the same
  setting as in the photos dialog and the setup wizard, which now use the same name. Shown to whoever may manage photos.
- 3.02 "Separate people. Separate checks." has no badge list, only "Open Trust & access" (`/verify`, which lists the
  badges and where each stands). It now shows for everyone on the profile, not only the publisher.
- 3.03 New card "Your boundaries matter" with "Open Privacy and safety".
- 3.04 `AccountCard` (Download my data, Delete my account) is also the last card on the profile's page.
- Texts: three new ones wait for Sinhala, two changed ones for a Sinhala review.
- Checks for 3: typecheck clean; `npm test` all pass. Sandbox as Amal, desktop, phone and dark: the switch saves, and
  Bina sees Amal's cover clear when on and blurred when off; the download starts; the delete dialog opens (not
  confirmed). axe: no violations. Not tried on a managed profile.
- After the notes (owner, 24 Dec): Profile in the menu, and the page after logging in, open the account's profile
  directly instead of "Your profiles" (`homeProfile` in `wizard-steps.ts`). An account with no profile, or a draft still
  in its setup steps, keeps that page: "Save and finish later" leads there. The back link is gone from the profile's
  page, and on Trust & access it reads "← Your profile" (Sinhala to review).

## Second look at the 7 Dec notes (owner's highlighted copy, 24 Dec 2026)

- Privacy & safety 3.2 (age and place on a blocked card): built in fb-3, but the development database lacked migrations
  0039 and 0040, so its cards showed neither. Both applied on 24 Dec (owner's yes).
- Discover 8.2, 8.3 (Featured carousel, Boosted section): built, and hidden while nobody is promoted. Demo promotions
  added to the development database (owner's yes): Amaya and Ravindu featured for 7 days, Kasun boosted for 24 hours
  with the demo payment `DEMO-BOOST-1`.
- Profile card 9.1 (`parity.css`): fb-4's activity tag touched the card's edge (1px in, everything else 17px); it now
  lines up with the photo, as does the tier badge. The tag has its own background and the online dot a stronger yellow,
  so it shows on the gold and purple cards.
- 9.2: the shared values score matches the card's other small lines (11px regular; it was 12.8px bold).
- 9.3 (values tags): built; a card has none when the member chose no values, as with every seeded member of the
  development database until demo values were added to the six published ones (owner's yes, 24 Dec). 9.5 (tier badges and colours): built.
- Checks for 9: sandbox as Amal at desktop and phone widths, light and dark; one left edge on every card, no sideways
  scroll. axe (dark): only the `landmark-unique` finding on the Featured carousel already noted under fb-4.
- Compare window 10.1 (`parity.css`): fb-5's sizes were overridden by the demo's heading rule, so names showed at 17px;
  the window's rules now carry the full prefix. Name and age 24.8px, place, work and the alignment line 12.8px. The
  window is 1024px wide for three people (side by side) and 760px for two; it was held at 640px.
- Checks for 10: sandbox as Amal with three people (desktop, phone) and two (desktop dark, tablet); no sideways scroll;
  axe: no violations in the window, light and dark.
- Full profile view 11: the structure from fb-6 matches the notes. Fixed on screen: the safety card's heading was held at
  17px by the demo's `!important` rule, now 15px with 13px text; its Block button was pink in dark mode, now red
  (#b3383c, white text); the two contact cards had 48px between them on a phone, now 12px. Monthly income is always
  listed under About, "Prefer not to say" included (it was hidden for those members).
- The six published test members in the development database all have income "Prefer not to say" and no parents'
  occupations, so neither showed there.
- Checks for 11: sandbox as Amal viewing Bina before acceptance (all tabs; desktop, phone, dark) and connected (contact
  shown, social handles asked for separately, real parents' names); no sideways scroll; axe: no violations on the three
  tabs (dark). Typecheck, tests and the member build pass.
- Floating menu counts 12.3 (`layout.tsx` `useDockState`, `Dock`): built in fb-7, but only published profiles were
  counted, so a draft or paused profile showed no numbers; now every profile that is not deleted is counted. A locked
  item now shows its count beside the lock (it was hidden). The plan lock itself is unchanged.
- In the development database the only saved shortlist belongs to a draft profile, and there are no interests or
  connections yet, so the menu had nothing to show there.
- Checks for 12.3: sandbox as Amal: saving a card and sending an interest raise the numbers at once; Interests 2,
  Connected 1, Shortlist 1; the same with the profile paused; Connected locked (plan state set by hand in the page)
  shows lock and count. Not tried with a draft profile itself. Typecheck, tests and the member build pass.
- Discover order (owner, 24 Dec 2026; replaces the order of 2 Dec): the search bar, location, sort, selfie filter and the
  filters in use come first, then the Featured carousel, then the sort line and the list. Featured is
  hidden while a search or filter is on (owner's choice), and returns once they are cleared; sorting does not hide it.
  Checks: sandbox, phone and desktop: search, selfie filter, location, Clear filters; axe: only the known
  `landmark-unique` finding. Typecheck, tests and the member build pass.
