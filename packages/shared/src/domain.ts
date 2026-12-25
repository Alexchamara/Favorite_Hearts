/**
 * Domain value lists shared by the database enums (apps/api/src/db/schema), the API and the
 * member app. Business rules come from docs/OWNER-DECISIONS.md (§n = its Part 1 sections);
 * spec references are to docs/Favorite-Hearts.pdf. Changing a list here needs a migration.
 */

// --- Accounts and profiles --------------------------------------------------

export const ACCOUNT_STATUSES = ['active', 'suspended', 'deleted'] as const;
/** §10: English and Sinhala at launch; Tamil stays hidden until fully translated. */
export const LOCALES = ['en', 'si'] as const;

/** §7: paused hides the profile; engaged_or_married hides it and ends the plan. */
export const PROFILE_STATUSES = ['draft', 'published', 'paused', 'engaged_or_married', 'suspended', 'deleted'] as const;
export type ProfileStatus = (typeof PROFILE_STATUSES)[number];
export const PROFILE_MANAGEMENT = ['self', 'manager'] as const;
export const MANAGER_RELATIONSHIPS = ['mother', 'father', 'guardian', 'family_member', 'authorized_person'] as const;
export const MANAGER_REVOKE_REASONS = ['candidate_removed', 'candidate_declined', 'manager_left', 'owner_action'] as const;
/** §5: each manager may run up to 3 profiles; more only with the owner's approval. */
export const DEFAULT_MANAGER_CAPACITY = 3;

export const GENDERS = ['man', 'woman'] as const;
export const MARITAL_STATUSES = ['never_married', 'divorced', 'widowed', 'separated'] as const;
export const RELIGIONS = ['buddhist', 'hindu', 'christian', 'muslim', 'sikh', 'jain', 'other', 'prefer_not_to_say'] as const;
export const TIMELINES = ['ready', 'within_1_2_years', 'within_2_3_years', 'open_to_discussing'] as const;
export const RELOCATION_PREFERENCES = ['open_to_relocating', 'prefer_to_stay', 'open_to_discussing'] as const;
/** §6: optional range, shown on the profile labelled "self-declared" (LKR per month equivalent). */
export const INCOME_RANGES = [
  'prefer_not_to_say',
  'no_personal_income',
  'below_50k',
  'from_50k_to_99k',
  'from_100k_to_199k',
  'from_200k_to_349k',
  'from_350k_to_499k',
  'from_500k_to_999k',
  'from_1m',
] as const;
/** §1: the only horoscope field kept at launch. */
export const HOROSCOPE_IMPORTANCE = [
  'essential',
  'preferred_but_open',
  'family_prefers',
  'not_important',
  'prefer_not_to_say',
] as const;
export const DIETS = ['vegetarian', 'non_vegetarian', 'vegan', 'pescatarian'] as const;
export const HABIT_FREQUENCIES = ['never', 'occasionally', 'regularly'] as const;
export const CHILDREN_PLANS = ['would_like', 'do_not_want', 'open_to_discussing'] as const;
export const FAMILY_INVOLVEMENT = ['candidate_led', 'family_involved', 'decide_together'] as const;
export const COMMUNITY_OPENNESS = ['open_to_any', 'prefer_shared', 'open_to_discussing'] as const;
export const PROFILE_VALUES = [
  'kindness',
  'family',
  'honesty',
  'growth',
  'learning',
  'independence',
  'faith',
  'creativity',
  'adventure',
  'balance',
] as const;

// --- Private contacts, photos and invitations -------------------------------

export const CONTACT_PERSONS = ['candidate', 'manager'] as const;
export const CONTACT_KINDS = ['phone', 'email', 'social'] as const;
export const SOCIAL_PLATFORMS = ['instagram', 'facebook', 'linkedin', 'tiktok', 'youtube', 'x', 'website'] as const;
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number];
export const MAX_SOCIAL_LINKS = 7;
/** §6: up to 5 photos per profile, one of them the cover. */
export const MAX_PHOTOS = 5;
export const PHOTO_MODERATION_STATUSES = ['visible', 'hidden'] as const;
export const INVITATION_CHANNELS = ['email', 'phone'] as const;
/** §5: single-use invitation link, valid for 24 hours. */
export const INVITATION_TTL_HOURS = 24;

// --- Verification -------------------------------------------------------------

/** §5: badge wording must say "identity document reviewed", never "government verified". */
export const DOCUMENT_TYPES = ['nic', 'passport', 'driving_licence'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export const VERIFICATION_STATUSES = ['pending', 'approved', 'rejected'] as const;
/** §8: documents are deleted 90 days after the decision. */
export const DOCUMENT_RETENTION_DAYS = 90;
/**
 * The photos a submission is made of (owner, 5 Nov 2026): the front and back of an NIC or driving licence, a passport's
 * photo (bio-data) page as its front, and, while the owner requires it, a selfie holding the document.
 */
export const DOCUMENT_SIDES = ['front', 'back', 'selfie'] as const;
export type DocumentSide = (typeof DOCUMENT_SIDES)[number];
export const DOCUMENT_PAGES: Record<DocumentType, readonly Exclude<DocumentSide, 'selfie'>[]> = {
  nic: ['front', 'back'],
  passport: ['front'],
  driving_licence: ['front', 'back'],
};
/** The sides a submission of `type` needs. */
export const requiredSides = (type: DocumentType, selfieRequired: boolean): DocumentSide[] => [
  ...DOCUMENT_PAGES[type],
  ...(selfieRequired ? (['selfie'] as const) : []),
];
/** Photos chosen but not yet sent for review are deleted after this long (owner, 5 Nov 2026). */
export const DOCUMENT_DRAFT_HOURS = 24;
/** The QR code's link for adding photos from a phone works this long (owner, 5 Nov 2026). */
export const UPLOAD_LINK_MINUTES = 15;

// --- Requests, connections and safety --------------------------------------

export const INTEREST_STATUSES = ['pending', 'accepted', 'declined', 'withdrawn'] as const;
export const CONNECTION_END_REASONS = ['withdrawn', 'blocked', 'candidate_takedown', 'account_deleted', 'moderation'] as const;
/**
 * §4: the log records exactly what was shared and when. `viewed` (pricing v1.1): a connection opened the profile and was sent its
 * contact details or unblurred gallery.
 */
export const DISCLOSURE_ACTIONS = ['shared', 'revoked', 'viewed'] as const;
/**
 * What a contact belongs to. "contact" (phones and emails) is a permission of each connection: shared on acceptance, and
 * each side can withdraw it, ask again and grant again. "social" (pricing v1.1, 25 Dec 2026) is one switch on the
 * profile for every mutual connection (profile.show_social_links), so no connection has a permission for it.
 */
export const SHARE_CATEGORIES = ['contact', 'social'] as const;
export const SHARE_STATUSES = ['requested', 'granted', 'declined', 'withdrawn'] as const;
export const REPORT_CATEGORIES = [
  'explicit_content',
  'minor_safety',
  'threat',
  'scam',
  'harassment',
  'false_identity',
  'consent_concern',
  'other',
] as const;
/** §7: these hide the content after 1 report; all others after 3 from different verified members. */
export const SERIOUS_REPORT_CATEGORIES = ['explicit_content', 'minor_safety', 'threat', 'scam'] as const;
export const REPORT_STATUSES = ['open', 'upheld', 'dismissed'] as const;

// --- Plans and payments -------------------------------------------------------

export const PLAN_TIERS = ['starter', 'premium'] as const;
/** §2: local members pay in LKR, diaspora members in USD. */
export const RESIDENCE_BANDS = ['local', 'diaspora'] as const;
export const CURRENCIES = ['LKR', 'USD'] as const;
/** The payer's country of residence (pricing v1.1): declared by them, confirmed by the owner, changed only by the owner. */
export const RESIDENCE_STATUSES = ['declared', 'confirmed', 'change_requested'] as const;
/** §9: LKR bank transfer; diaspora SWIFT into a USD account, or Wise/PayPal-style with proof. */
export const PAYMENT_CHANNELS = ['lkr_bank_transfer', 'usd_swift', 'wise', 'paypal'] as const;
/** `held`: the owner asked the payer for more (a clearer receipt); `cancelled`: the payer stopped before sending a receipt. */
export const PAYMENT_STATUSES = ['awaiting_proof', 'pending_review', 'approved', 'rejected', 'held', 'refunded', 'cancelled'] as const;
/**
 * What a payment buys (owner, 2 Dec 2026): a plan, a Boost (owner-set price and length). `ownership`: the fee a
 * candidate paid to take a profile over until pricing v1.1 made that free; kept for the payments on record.
 */
export const PAYMENT_PRODUCTS = ['plan', 'boost', 'ownership'] as const;
/** Paid Boost, or Featured chosen by the owner for 7 days (owner, 2 Dec 2026). */
export const PROMOTION_KINDS = ['boost', 'featured'] as const;
/** Where a Boost came from (pricing v1.1): bought, or one of the Boosts a Premium term includes. Featured has none. */
export const BOOST_SOURCES = ['paid', 'included'] as const;
/** Why a promotion ended before its time. */
export const PROMOTION_END_REASONS = ['owner', 'refund', 'engaged_or_married', 'violation', 'plan_ended'] as const;
export const FEATURED_DAYS = 7;
/**
 * Getting a profile back: after removing the manager, or when the candidate asks after withdrawing consent, a request is
 * open until the candidate's phone, selfie and identity document are approved; the profile is then theirs, for free (v1.1).
 */
export const OWNERSHIP_REASONS = ['manager_removed', 'consent_withdrawn'] as const;
export const OWNERSHIP_STATUSES = ['open', 'approved', 'cancelled'] as const;
/** §9: the only refund exceptions, and `fee_removed` for an ownership fee sent before taking over became free (v1.1). */
export const REFUND_REASONS = ['duplicate_payment', 'mistaken_payment', 'our_failure', 'fee_removed'] as const;
export const ENTITLEMENT_KINDS = ['grant', 'replace', 'forfeit', 'refund', 'revoke', 'renewal'] as const;

// --- Operations -----------------------------------------------------------------

export const NOTIFICATION_CHANNELS = ['email', 'sms'] as const;
export const NOTIFICATION_STATUSES = ['queued', 'sending', 'sent', 'failed', 'cancelled'] as const;
/**
 * §10: the owner can pause new signups or document submissions when the queue is overwhelmed, and choose whether a
 * document submission must include a selfie holding the document (owner, 5 Nov 2026).
 */
export const OPERATIONS_FLAGS = ['signups_paused', 'document_submissions_paused', 'selfie_required'] as const;
