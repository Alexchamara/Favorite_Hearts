/**
 * Response shapes of the API (/api/v1). The API annotates its responses with these types and the
 * member app reads them, so both sides compile against one contract. Dates arrive as ISO strings.
 */
import type { BOOST_BLOCKS, INCLUDED_BOOST_BLOCKS, PLAN_BLOCK_REASONS, PLAN_CHANGE_KINDS } from './billing.ts';
import type {
  CONTACT_KINDS,
  CONTACT_PERSONS,
  CURRENCIES,
  DOCUMENT_TYPES,
  DocumentSide,
  ENTITLEMENT_KINDS,
  INTEREST_STATUSES,
  CONNECTION_END_REASONS,
  INVITATION_CHANNELS,
  LOCALES,
  MANAGER_RELATIONSHIPS,
  OPERATIONS_FLAGS,
  OWNERSHIP_REASONS,
  PAYMENT_CHANNELS,
  PAYMENT_PRODUCTS,
  PAYMENT_STATUSES,
  PLAN_TIERS,
  BOOST_SOURCES,
  PROMOTION_END_REASONS,
  PROMOTION_KINDS,
  PROFILE_MANAGEMENT,
  PROFILE_STATUSES,
  PROFILE_VALUES,
  REFUND_REASONS,
  RESIDENCE_STATUSES,
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  SHARE_STATUSES,
  SOCIAL_PLATFORMS,
  VERIFICATION_STATUSES,
} from './domain.ts';
import type { StaffRole } from './login-channels.ts';
import type { profileFieldsSchema } from './profile.ts';
import type { DELETION_OUTCOMES } from './safety.ts';
import type { z } from 'zod';

type ApiDate = string | Date;

export type ApiErrorBody = { code: string; message: string; fields?: Record<string, string> };

export type MeView = {
  id: string;
  name: string;
  email: string | null;
  emailVerified: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  staffRole: StaffRole | null;
  twoFactorEnabled: boolean;
  /** One profile per account since 20 Nov 2026 (owner), so there is no per-account profile limit any more. */
  memberAccount: { status: string; locale: (typeof LOCALES)[number] } | null;
};

/**
 * The badges (owner, 2 Dec 2026), each meaning one thing: Manager verified (the manager's phone and identity document);
 * Candidate consent verified (the candidate accepted and checked their phone); Candidate verified and Candidate identity
 * verified (the candidate's phone, selfie and identity document). Badges never say "government verified".
 */
export const BADGE_KEYS = ['managerVerified', 'candidateConsentVerified', 'candidateVerified', 'candidateIdentityVerified'] as const;
export type BadgeKey = (typeof BADGE_KEYS)[number];
export type Badges = Record<BadgeKey, boolean>;
/** For the profile's own people: earned; pending (sent, waiting for review or for the candidate); not submitted. */
export type BadgeState = 'earned' | 'pending' | 'not_submitted' | 'not_applicable';

export type ContactView = {
  id: string;
  person: (typeof CONTACT_PERSONS)[number];
  kind: (typeof CONTACT_KINDS)[number];
  platform: (typeof SOCIAL_PLATFORMS)[number] | null;
  value: string;
  verified: boolean;
  notVerifiedByCandidate: boolean;
  shareWithConnections: boolean;
};

type ProfileFieldValues = Required<Omit<z.output<typeof profileFieldsSchema>, 'caste' | 'adultDeclared' | 'age'>>;
/** Every editable field as stored: empty ones are null. */
export type ProfileFields = { [K in keyof ProfileFieldValues]: ProfileFieldValues[K] | null } & {
  caste: { value: string; consentedAt: ApiDate | null } | null;
  adultDeclaredAt: ApiDate | null;
};

export type InvitationState = 'waiting' | 'used' | 'replaced' | 'expired';

export type ProfileView = {
  id: string;
  management: (typeof PROFILE_MANAGEMENT)[number];
  status: (typeof PROFILE_STATUSES)[number];
  version: number;
  firstPublishedAt: ApiDate | null;
  /** Section 7: whether other members see the cover photo unblurred. */
  coverPublic: boolean;
  /** "Show my social media links to mutual connections" (pricing v1.1): one switch for all of them, now and later. */
  showSocialLinks: boolean;
  fields: ProfileFields;
  me: { role: 'candidate' | 'manager'; canEdit: boolean; canManageInterests: boolean; canUploadPhotos: boolean };
  candidate: { joined: boolean; confirmedAt: ApiDate | null; objectedAt: ApiDate | null };
  manager: {
    name: string;
    relationship: (typeof MANAGER_RELATIONSHIPS)[number];
    canEdit: boolean;
    canManageInterests: boolean;
    canViewPrivateDetails: boolean;
    /** The one right the candidate switches (owner, 2 Dec 2026). */
    canUploadPhotos: boolean;
    since: ApiDate;
  } | null;
  /**
   * The account whose checks publishing relies on. documentStatus is its latest review ('none' if it
   * has not sent a document); null when that account is someone else, whose checks stay private.
   */
  publisher: { isMe: boolean; phoneVerified: boolean; documentStatus: (typeof VERIFICATION_STATUSES)[number] | 'none' | null } | null;
  badges: Badges;
  badgeStates: Record<BadgeKey, BadgeState>;
  contacts: ContactView[];
  invitation: {
    state: InvitationState;
    channel: (typeof INVITATION_CHANNELS)[number];
    contact: string;
    sentAt: ApiDate;
    expiresAt: ApiDate;
  } | null;
  /** Field names still needed before publishing ("contactPhone" = a phone contact). */
  missing: string[];
  /** When the member finished the setup steps (step 5); null while setting up. */
  setupCompletedAt: ApiDate | null;
  /** Finished, but waiting for the publisher's checks: it publishes by itself once they are done. */
  publishPending: boolean;
};

/** Step 5's answer: the profile, whether it is live now, and what happened to the candidate's invitation. */
export type FinishSetupResult = { profile: ProfileView; published: boolean; invitation: 'sent' | 'skipped' | 'failed' };

export type InvitationSent = { channel: (typeof INVITATION_CHANNELS)[number]; contact: string; expiresAt: ApiDate };

export type InvitationPreview = {
  candidateName: string | null;
  managerName: string | null;
  relationship: (typeof MANAGER_RELATIONSHIPS)[number] | null;
  channel: (typeof INVITATION_CHANNELS)[number];
  contactHint: string;
  expiresAt: ApiDate;
};

export type VerificationCaseView = {
  id: string;
  documentType: (typeof DOCUMENT_TYPES)[number];
  status: (typeof VERIFICATION_STATUSES)[number];
  /** Sent with a selfie. A candidate's checks need one; documents from before 2 Dec 2026 can lack it. */
  withSelfie: boolean;
  submittedAt: ApiDate;
  reviewedAt: ApiDate | null;
  decisionReason: string | null;
};

/** A document photo chosen but not yet sent for review; only its uploader sees it, until it is sent or expires. */
export type VerificationDraftView = { id: string; side: DocumentSide; via: 'device' | 'phone'; createdAt: ApiDate; expiresAt: ApiDate };

export type VerificationDraftsView = {
  drafts: VerificationDraftView[];
  /** The phone link (QR code) that is open now, if any. */
  phoneLink: { expiresAt: ApiDate } | null;
  selfieRequired: boolean;
};

/** A new phone link: `url` is what the QR code shows (its token is never stored by us). */
export type PhoneLinkView = { url: string; expiresAt: ApiDate };

/** What the phone page may know: when its link ends and which photos are in, never who the member is. */
export type PhoneUploadStatus = { expiresAt: ApiDate; selfieRequired: boolean; uploaded: DocumentSide[] };

export type StaffQueueItem = VerificationCaseView & {
  evidenceAvailable: boolean;
  /** The photos of this submission, each shown on its own audited request. */
  sides: DocumentSide[];
  subject: {
    name: string | null;
    email: string | null;
    phone: string | null;
    phoneVerified: boolean;
    /** The member deleted the account: only the decision is kept, until the retention sweep. */
    accountDeleted: boolean;
    profiles: { displayName: string | null; role: 'candidate' | 'manager' }[];
  };
};

// --- Discovery, requests and connections (Stage 3) ---------------------------------------------------

/** A photo as this viewer may see it: the original, or the separate blurred copy (section 7). */
export type PhotoView = { id: string; slot: number; isCover: boolean; url: string; blurred: boolean; hidden: boolean };

/** What every member who may browse sees: an allowlist, never the stored row (spec 4.4). */
export type MemberCard = {
  id: string;
  displayName: string | null;
  age: number | null;
  gender: ProfileFields['gender'];
  city: string | null;
  region: string | null;
  countryCode: string | null;
  occupation: string | null;
  education: string | null;
  heightCm: number | null;
  maritalStatus: ProfileFields['maritalStatus'];
  religion: ProfileFields['religion'];
  management: (typeof PROFILE_MANAGEMENT)[number];
  managerRelationship: (typeof MANAGER_RELATIONSHIPS)[number] | null;
  badges: Badges;
  cover: PhotoView | null;
  photoCount: number;
  /** Owner, 2 Dec 2026: the Featured or Boosted badge in the card's corner; standard cards show none. */
  tier: 'featured' | 'boosted' | 'standard';
  /** "Online", "Newly joined" or "Recently active"; never the time itself. */
  activity: 'online' | 'new' | 'recent' | null;
  values: (typeof PROFILE_VALUES)[number][];
};

export type DiscoverPage = { profiles: MemberCard[]; nextCursor: string | null };

/** A contact as a connection sees it: only what the profile shares (section 4). */
export type SharedContact = Pick<ContactView, 'person' | 'kind' | 'platform' | 'value' | 'notVerifiedByCandidate'>;

/**
 * Why contact details are not shown: no connection; the viewer's own plan is not active (section 3); or a
 * manager whose candidate turned off "see the contact details connections share".
 */
export type ContactsHidden = 'not_connected' | 'plan_needed' | 'not_allowed';

/** Where the acting profile stands with another profile. Without a plan: an open connection, and nothing about requests. */
export type RelationView = {
  actingProfileId: string;
  connectionId: string | null;
  latestInterest: {
    id: string;
    direction: 'sent' | 'received';
    status: (typeof INTEREST_STATUSES)[number];
    createdAt: ApiDate;
  } | null;
  cooldownUntil: ApiDate | null;
  canSend: boolean;
  /** Why a request cannot be sent now. */
  reason: 'no_plan' | 'not_published' | 'not_allowed' | 'pending' | 'connected' | 'cooldown' | null;
};

type AboutFields = Pick<
  ProfileFields,
  | 'languages'
  | 'motherTongue'
  | 'bio'
  | 'values'
  | 'hobbies'
  | 'timeline'
  | 'relocation'
  | 'incomeRange'
  | 'communityOpenness'
  | 'diet'
  | 'smoking'
  | 'drinking'
  | 'childrenPlan'
  | 'horoscopeImportance'
  | 'openToHoroscope'
>;

export type MemberProfileView = MemberCard &
  AboutFields & {
    /** Shown only when the profile consented (section 6). */
    caste: string | null;
    family: Pick<ProfileFields, 'familyStory' | 'motherOccupation' | 'fatherOccupation' | 'sisters' | 'brothers' | 'familyInvolvement'> & {
      /** Parents' names only after both accept (owner decision 29 Oct 2026). */
      motherName: string | null;
      fatherName: string | null;
      namesShown: boolean;
    };
    photos: PhotoView[];
    contacts: SharedContact[] | null;
    contactsHidden: ContactsHidden | null;
    relation: RelationView | null;
    /** While connected: the contact details permission both ways (owner, 2 Dec 2026). */
    shares: ConnectionShares | null;
  };

/** Without an active plan the receiver learns how many are waiting and nothing else (pricing v1.1). */
export type ReceivedInterests =
  | { identified: true; interests: { id: string; receivedAt: ApiDate; sender: MemberCard | null }[] }
  | { identified: false; count: number };

export type SentInterestView = {
  id: string;
  status: (typeof INTEREST_STATUSES)[number];
  createdAt: ApiDate;
  respondedAt: ApiDate | null;
  receiver: MemberCard | null;
  connectionId: string | null;
  cooldownUntil: ApiDate | null;
};

/** A connection in the list. Contact details are never in it: opening the profile shows them, and that is logged. */
export type ConnectionView = {
  id: string;
  acceptedAt: ApiDate;
  profileId: string;
  profile: MemberCard | null;
  /** Why opening the profile will not show contact details; null when it will show what is shared. */
  contactsHidden: ContactsHidden | null;
  shares: ConnectionShares;
};

/** Where contact details stand in a connection (owner, 2 Dec 2026); "none" until someone asks or shares. */
export type ShareState = (typeof SHARE_STATUSES)[number] | 'none';
/**
 * Contact details in one connection: `theirs` is what the other side shares with the acting profile, `mine` what the
 * acting profile shares with them. `canAsk` / `canGrant`: whether this member may ask for theirs or decide on mine (the
 * candidate once joined, otherwise the manager). `mySocialLinks`: the acting profile's one switch for social links.
 */
export type ConnectionShares = {
  connectionId: string;
  theirs: ShareState;
  mine: ShareState;
  mySocialLinks: boolean;
  canAsk: boolean;
  canGrant: boolean;
};

/**
 * One closed introduction in the History tab (decision B5, 9 Nov 2026): a request declined or withdrawn (sent or
 * received), or a connection that ended, newest first. `profile` is null when that member is no longer shown, and for
 * a received request while the acting profile has no plan (its sender stays anonymous, as in the Received tab).
 */
export type HistoryItem = {
  kind: 'interest' | 'connection';
  id: string;
  direction: 'sent' | 'received' | null;
  status: (typeof INTEREST_STATUSES)[number] | 'ended';
  endReason: (typeof CONNECTION_END_REASONS)[number] | null;
  at: ApiDate;
  profile: MemberCard | null;
};

/** A profile this profile blocked; age and place for the card's small text (owner's review notes, 7 Dec 2026). */
export type BlockView = {
  id: string;
  profileId: string | null;
  displayName: string | null;
  blockedAt: ApiDate;
  age: number | null;
  city: string | null;
  region: string | null;
  countryCode: string | null;
};

/**
 * A report filed from one of the member's profiles (owner, 2 Dec 2026: "Your reports"). Only whether staff have looked
 * at it, never the outcome; no name once the reported profile is deleted.
 */
export type MyReportView = {
  id: string;
  profileId: string | null;
  displayName: string | null;
  category: (typeof REPORT_CATEGORIES)[number];
  photo: boolean;
  reviewed: boolean;
  reportedAt: ApiDate;
};

/** One saved profile; `profile` is null once it is no longer shown to this member (hidden, paused, blocked or gone). */
export type ShortlistItem = { profileId: string; savedAt: ApiDate; profile: MemberCard | null };

/** A profile's shortlist, newest first; `limit` is null while the profile has an active plan (N03). */
export type ShortlistView = { items: ShortlistItem[]; limit: number | null };

/** Section 2: the active plan and what is left of its request limits. */
export type PlanUsage = {
  active: boolean;
  planId: string | null;
  planName: string | null;
  /** When the term in force ends. Not active: the plan that ran out last, and when it ended. */
  endsAt: ApiDate | null;
  /** The plan has ended but a renewal receipt sent before that is waiting for review (up to 72 hours). */
  inGrace: boolean;
  graceEndsAt: ApiDate | null;
  renewal: WaitingRenewal | null;
  daily: { used: number; cap: number } | null;
  monthly: { used: number; cap: number } | null;
  /** When the profile's last Boost ends (the one that runs, or the one behind it): pausing and marking engaged warn with it. */
  boostEndsAt: ApiDate | null;
};

export type StaffReportItem = {
  id: string;
  category: (typeof REPORT_CATEGORIES)[number];
  detail: string | null;
  status: (typeof REPORT_STATUSES)[number];
  createdAt: ApiDate;
  target: { profileId: string | null; displayName: string | null; photoId: string | null; hidden: boolean; boosted: boolean };
  reporter: { profileId: string | null; displayName: string | null; dismissedBefore: number };
};

/** What staff see when deciding a report: the profile as members see it, with every photo (hidden ones too). */
export type StaffReportContent = {
  profile: Omit<MemberProfileView, 'relation' | 'contactsHidden' | 'shares'>;
  reportedPhotoId: string | null;
};

// --- Plans and payments (Stage 4) ---------------------------------------------------------------------------

type Currency = (typeof CURRENCIES)[number];
type PaymentChannel = (typeof PAYMENT_CHANNELS)[number];
type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export type PlanPrice = { currency: Currency; amountMinor: number; priceVersionId: string };

/** A plan as members see it: the owner's current name, limits and prices. */
export type PlanView = {
  id: string;
  name: string;
  description: string | null;
  tier: (typeof PLAN_TIERS)[number];
  level: number;
  /** Exact 24-hour days (pricing v1.1). */
  termDays: number;
  dailyRequestCap: number;
  monthlyRequestCap: number | null;
  /** Null: no limit. */
  shortlistLimit: number | null;
  includedBoosts: number;
  prices: PlanPrice[];
};

/** What the website's pricing page shows (public): the plans on sale, and beside them what is free and the Boost. */
export type PublicCatalogue = {
  plans: PlanView[];
  /** Profiles a member without a plan can save. */
  freeShortlistLimit: number;
  /** Null while Boosts are not on sale. */
  boost: { prices: { currency: Currency; amountMinor: number; durationHours: number }[] } | null;
};

/** Money per currency, in minor units. */
export type MoneyAmount = { currency: Currency; amountMinor: number };

/**
 * What buying the plan would do now (pricing v1.1). An upgrade starts on approval, so the unused days of the current plan
 * and of a waiting renewal are lost; a renewal starts when the current term ends, so nothing is lost.
 */
export type PlanChange = {
  kind: (typeof PLAN_CHANGE_KINDS)[number];
  reason: (typeof PLAN_BLOCK_REASONS)[number] | null;
  lostDays: number;
  /** Price paid × time left ÷ term. Empty when the time was granted without a payment. */
  lostValues: MoneyAmount[];
  renewalOpensAt: ApiDate | null;
  /** When a renewal's term starts; null: on approval. */
  startsAt: ApiDate | null;
};

/** A renewal already paid for and approved, waiting for the current term to end. At most one waits. */
export type WaitingRenewal = { planId: string | null; planName: string | null; startsAt: ApiDate; endsAt: ApiDate };

export type PlanOption = PlanView & { change: PlanChange };

export type CurrentPlan = {
  planId: string | null;
  planName: string | null;
  level: number | null;
  startsAt: ApiDate;
  endsAt: ApiDate;
  inGrace: boolean;
  graceEndsAt: ApiDate | null;
  renewal: WaitingRenewal | null;
};

/** A member's own payment. `instructions` (the owner's account details) only while it is still open. */
export type PaymentView = {
  id: string;
  profileId: string | null;
  /** What it buys (owner, 2 Dec 2026): a plan or a Boost; `ownership` is the old fee for taking a profile over. */
  product: (typeof PAYMENT_PRODUCTS)[number];
  /** A Boost's length, in hours. */
  durationHours: number | null;
  reference: string;
  status: PaymentStatus;
  planId: string | null;
  planName: string | null;
  /** Empty on a payment quoted in months, before pricing v1.1. */
  termDays: number | null;
  currency: Currency;
  amountMinor: number;
  channel: PaymentChannel;
  residenceCountry: string | null;
  changeKind: string | null;
  /** What the member confirmed losing when the payment was started. */
  lostDays: number | null;
  lostValues: MoneyAmount[];
  /** The owner's message: why it was rejected, or what is needed. */
  message: string | null;
  refundReason: (typeof REFUND_REASONS)[number] | null;
  proofCount: number;
  createdAt: ApiDate;
  proofSubmittedAt: ApiDate | null;
  reviewedAt: ApiDate | null;
  /** Rejected, but a new receipt for the same reference and price is still accepted. */
  canResubmit: boolean;
  instructions: string | null;
};

export type ChannelAvailability = { channel: PaymentChannel; currency: Currency; available: boolean };

/** Where the payer lives, which decides the currency (pricing v1.1). Null until they declare it. */
export type ResidenceView = {
  country: string;
  status: (typeof RESIDENCE_STATUSES)[number];
  requestedCountry: string | null;
  requestedAt: ApiDate | null;
  /** Why the last change they asked for was declined. */
  declineReason: string | null;
};

export type BillingOverview = {
  profileId: string;
  current: CurrentPlan | null;
  openPayment: PaymentView | null;
  options: PlanOption[];
  channels: ChannelAvailability[];
  /** The payer's own payments for this profile (never another payer's, e.g. a former manager's). */
  history: PaymentView[];
  residence: ResidenceView | null;
  refundTermsVersion: string;
  boost: BoostOverview;
  /** The candidate's request for the profile, while it waits for their checks (free, pricing v1.1); null when there is none open. */
  ownership: OwnershipOverview | null;
};

export type OwnershipOverview = {
  requestId: string;
  reason: (typeof OWNERSHIP_REASONS)[number];
  requestedAt: ApiDate;
};

/** A promotion's dates (owner, 2 Dec 2026). */
export type PromotionView = {
  id: string;
  kind: (typeof PROMOTION_KINDS)[number];
  /** A Boost: paid for, or included in the plan. Null for Featured. */
  source: (typeof BOOST_SOURCES)[number] | null;
  startsAt: ApiDate;
  endsAt: ApiDate;
};

/** The Boosts the plan term in force includes (pricing v1.1). */
export type IncludedBoosts = {
  total: number;
  left: number;
  /** The end of the plan term: one not started by then is lost. */
  useBy: ApiDate;
  /** When one started now would run from: now, or the end of the Boost that runs. */
  startsAt: ApiDate;
  /** Why one cannot start now; null when it can. */
  blocked: (typeof INCLUDED_BOOST_BLOCKS)[number] | null;
};

/** The owner's product prices and the promotions running now (admin site). */
export type ProductPriceView = {
  product: 'boost';
  currency: Currency;
  amountMinor: number;
  durationHours: number | null;
  updatedAt: ApiDate;
};
export type OwnerPromotionView = PromotionView & {
  profileId: string;
  displayName: string | null;
  paymentReference: string | null;
};

/** The Boost card on Membership: its price, whether it can be bought, what is running and what is being paid. */
export type BoostOverview = {
  prices: { currency: Currency; amountMinor: number; durationHours: number }[];
  /** Why it cannot be bought now; null when it can. */
  blocked: (typeof BOOST_BLOCKS)[number] | null;
  /** The one that runs, then the one that waits for it to end. */
  promotions: PromotionView[];
  /** Null when the profile has no plan in force, or one that includes none. */
  included: IncludedBoosts | null;
  openPayment: PaymentView | null;
};

// --- Owner ---------------------------------------------------------------------------------------------------

export type PriceHistoryItem = {
  id: string;
  currency: Currency;
  amountMinor: number;
  effectiveFrom: ApiDate;
  effectiveTo: ApiDate | null;
};

export type OwnerPlanView = PlanView & {
  active: boolean;
  sortOrder: number;
  createdAt: ApiDate;
  priceHistory: PriceHistoryItem[];
  /** A plan that was ever bought or granted cannot be deleted, only retired. */
  usage: { payments: number; grants: number };
};

export type PaymentSettingView = {
  channel: PaymentChannel;
  currency: Currency;
  enabled: boolean;
  instructions: string | null;
  /** PayPal: when the owner confirmed the account's terms and receiving route, and what they checked. */
  accountConfirmedAt: ApiDate | null;
  accountConfirmedNote: string | null;
  updatedAt: ApiDate | null;
};

/** §2: signs that the declared residence (and so the price band) may not match; for review, never automatic. */
export type ResidenceFlag = 'profile_country_differs' | 'phone_country_differs' | 'no_country_declared';

/** The payer's country of residence as the owner sees it. `country` is null for an account that has not been asked yet. */
export type OwnerResidenceView = {
  country: string | null;
  status: (typeof RESIDENCE_STATUSES)[number] | null;
  confirmedAt: ApiDate | null;
  confirmedBy: string | null;
  note: string | null;
  requestedCountry: string | null;
  requestReason: string | null;
  requestedAt: ApiDate | null;
  declineReason: string | null;
};
export type ResidenceRequestItem = { userId: string; name: string | null; residence: OwnerResidenceView };

export type OwnerPaymentItem = {
  id: string;
  /** What it buys (owner, 2 Dec 2026); a Boost has its hours and, once approved, its dates. */
  product: (typeof PAYMENT_PRODUCTS)[number];
  durationHours: number | null;
  promotion: { startsAt: ApiDate; endsAt: ApiDate; endedAt: ApiDate | null; endReason: (typeof PROMOTION_END_REASONS)[number] | null } | null;
  reference: string;
  status: PaymentStatus;
  createdAt: ApiDate;
  proofSubmittedAt: ApiDate | null;
  reviewedAt: ApiDate | null;
  /** `deleted`: the profile or the payer's account was deleted; the payment stays on record for the retention period. */
  profile: { id: string | null; displayName: string | null; countryCode: string | null; deleted: boolean };
  payer: { userId: string | null; name: string | null; email: string | null; phone: string | null; deleted: boolean };
  /** What was quoted. `termMonths` instead of `termDays`: started before pricing v1.1, so it runs calendar months. */
  plan: {
    id: string | null;
    name: string | null;
    level: number | null;
    termDays: number | null;
    termMonths: number | null;
    shortlistLimit: number | null;
    includedBoosts: number;
  };
  currency: Currency;
  amountMinor: number;
  channel: PaymentChannel;
  /** The payer's country when the payment was started. */
  residenceCountry: string | null;
  /** The account's country now; null once the account is deleted. */
  residence: OwnerResidenceView | null;
  residenceFlags: ResidenceFlag[];
  changeKind: string | null;
  /** What the member confirmed losing when the payment was started. */
  lostDays: number | null;
  lostValues: MoneyAmount[];
  proofCount: number;
  settlementRef: string | null;
  message: string | null;
  ownerNote: string | null;
  refundReason: (typeof REFUND_REASONS)[number] | null;
};

export type EntitlementView = {
  id: string;
  kind: (typeof ENTITLEMENT_KINDS)[number];
  planId: string | null;
  paymentId: string | null;
  startsAt: ApiDate | null;
  endsAt: ApiDate | null;
  reason: string | null;
  createdAt: ApiDate;
};

export type AuditView = { action: string; actorRole: string | null; reason: string | null; createdAt: ApiDate };

export type OwnerPaymentDetail = OwnerPaymentItem & {
  proofs: { id: string; uploadedAt: ApiDate }[];
  /** Recomputed now: approval re-checks the plan rules because time may have passed. Null for a Boost or ownership. */
  changeNow: PlanChange | null;
  /** A Boost waiting for approval: when it would start, and whether members can see the profile now. */
  boostNow: { startsAt: ApiDate; hidden: 'paused' | 'reports' | null } | null;
  entitlements: EntitlementView[];
  history: AuditView[];
};

export type ApprovalResult = {
  status: 'approved' | 'already_approved';
  /** A plan's grant; a Boost has `promotionId` instead (owner, 2 Dec 2026). */
  entitlementId?: string;
  promotionId?: string;
  kind?: 'grant' | 'replace' | 'renewal';
  startsAt: ApiDate;
  endsAt: ApiDate;
  lostDays?: number;
  lostValues?: MoneyAmount[];
};

export type OwnerProfilePlan = {
  profileId: string;
  current: CurrentPlan | null;
  entitlements: EntitlementView[];
  payments: OwnerPaymentItem[];
};

// --- Safety: service switches, deletion and export (Stage 5a) -----------------------------------------------

/** Public: whether the owner has paused new sign-ups or document submissions (section 10). */
export type ServiceStatus = { signupsPaused: boolean; documentSubmissionsPaused: boolean; selfieRequired: boolean };

export type OperationsFlagView = {
  key: (typeof OPERATIONS_FLAGS)[number];
  enabled: boolean;
  reason: string | null;
  updatedAt: ApiDate;
};

/** What deleting the account does to one profile it runs. */
export type DeletionOutcomeView = {
  profileId: string;
  displayName: string | null;
  outcome: (typeof DELETION_OUTCOMES)[number];
  /** The candidate who takes the profile over (outcome handed_over). */
  candidateName: string | null;
  planActive: boolean;
  planEndsAt: ApiDate | null;
};

export type AccountDeletionPreview = {
  profiles: DeletionOutcomeView[];
  /** The member's own payments with a receipt the owner has not decided yet: they stay with the owner. */
  paymentsUnderReview: number;
  /** Deleting needs a recent sign-in; false means "sign in again first". */
  recentSignIn: boolean;
  retentionMonths: number;
};

export type AccountDeletionResult = { profilesDeleted: number; profilesHandedOver: number };
