/**
 * The five setup steps and their addresses (owner, 20 Nov 2026: every step has its own URL, and a step opens only once
 * the ones before it are done):
 *   /profiles/new                 1 Your role (creates the profile)
 *   /profiles/:id/role            1 Your role, once created (the role is fixed; a manager's name and the candidate's email)
 *   /profiles/:id/essentials      2 The essentials
 *   /profiles/:id/story           3 Your story
 *   /profiles/:id/privacy         4 Privacy (contacts, social handles, the account holder's checks)
 *   /profiles/:id/review          5 Review and finish
 * The addresses used before (details, verify, publish, photos) lead to their step.
 */
import { setupMissing, type ProfileView } from '@fh/shared';
import { WIZARD_STEPS, type WizardStep } from './Onboarding';

/** Slugs of the wizard steps, and the older section slugs that now lead to them. */
export const LEGACY_STEP: Record<string, WizardStep> = { details: 'essentials', verify: 'privacy', publish: 'review' };

export function stepFromSlug(slug: string | undefined): WizardStep | null {
  if (!slug) return null;
  if ((WIZARD_STEPS as readonly string[]).includes(slug)) return slug as WizardStep;
  return LEGACY_STEP[slug] ?? null;
}

/** Being set up: a draft whose setup is not finished (step 5), that this member may edit. */
export const inSetup = (profile: ProfileView) => profile.status === 'draft' && !profile.setupCompletedAt && profile.me.canEdit;

const missing = (profile: ProfileView) => setupMissing(profile.fields as unknown as Record<string, unknown>);

/** Step 2's required details are all there. */
export const essentialsDone = (profile: ProfileView) => missing(profile).essentials.length === 0;

/** Step 4: a phone among the contacts; and, if this member publishes, a verified phone and a document sent. */
export function privacyDone(profile: ProfileView): boolean {
  if (!profile.contacts.some((contact) => contact.kind === 'phone')) return false;
  const publisher = profile.publisher;
  if (!publisher?.isMe) return true;
  return publisher.phoneVerified && (publisher.documentStatus === 'pending' || publisher.documentStatus === 'approved');
}

export function stepDone(profile: ProfileView, step: WizardStep): boolean {
  switch (step) {
    case 'role':
      return true;
    case 'essentials':
      return essentialsDone(profile);
    case 'story':
      return missing(profile).story.length === 0;
    case 'privacy':
      return privacyDone(profile);
    case 'review':
      return Boolean(profile.setupCompletedAt);
  }
}

/** A step opens once every step before it is done. While editing a finished profile, every step is open. */
export function stepOpen(profile: ProfileView, step: WizardStep): boolean {
  if (!inSetup(profile)) return true;
  const index = WIZARD_STEPS.indexOf(step);
  return WIZARD_STEPS.slice(0, index).every((before) => stepDone(profile, before));
}

/** Where to go when no step (or a step not open yet) is asked for: the first step still to do. */
export function firstOpenStep(profile: ProfileView): WizardStep {
  return WIZARD_STEPS.find((step) => step !== 'role' && !stepDone(profile, step)) ?? 'review';
}

/**
 * The profile that Profile in the menu, and the app's front page, open directly (owner, 24 Dec 2026): the account's one
 * profile once it is set up. None while it is a draft, whose setup steps leave to the "Your profiles" page.
 */
export function homeProfile(profiles: ProfileView[] | undefined): ProfileView | null {
  const live = (profiles ?? []).filter((profile) => profile.status !== 'deleted');
  return live.length === 1 && !inSetup(live[0]!) ? live[0]! : null;
}
