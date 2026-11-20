/**
 * The setup wizard for a profile that exists (owner, 20 Nov 2026), in the demo's shell (Onboarding.tsx). Every step is
 * an address (wizard-steps.ts) and opens only once the steps before it are done; a step asked for too early goes to
 * the first step still to do, and a reload stays where it is. Continue saves the step, then opens the next one; Finish
 * on step 5 confirms the profile and goes into the platform.
 *
 * A finished profile opens the same steps to edit them (from "Edit profile"); there, Review is the profile page itself.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import type { FinishSetupResult, ProfileView } from '@fh/shared';
import { api, errorMessage, post } from '@/lib/api';
import { keys, storeProfile } from '@/lib/queries';
import { queryClient } from '@/lib/query-client';
import { say, useI18n } from '@/lib/i18n';
import { DocumentCheck, PhoneCheck } from '@/features/trust/VerifyPage';
import { ContactsPanel, SocialHandles } from './ContactsPanel';
import { DetailsForm, type Save } from './DetailsForm';
import { RoleSummary } from './NewProfilePage';
import { Onboarding, WIZARD_STEPS, type WizardStep } from './Onboarding';
import { ReviewStep } from './ReviewStep';
import { firstOpenStep, inSetup, stepDone, stepFromSlug, stepOpen } from './wizard-steps';

export function SetupWizard({ profile }: { profile: ProfileView }) {
  const { section: slug } = useParams();
  const navigate = useNavigate();
  const { t } = useI18n();
  const setup = inSetup(profile);
  const saves = useRef<Save | null>(null);
  const roleSaves = useRef<Save | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [confirmError, setConfirmError] = useState<string | undefined>();

  // Which step: the one asked for if it is open; otherwise the first one still to do. Editing a finished profile has
  // no Review step (its profile page is the review), so that goes to The essentials.
  const asked = stepFromSlug(slug);
  const step: WizardStep = setup
    ? asked && stepOpen(profile, asked)
      ? asked
      : firstOpenStep(profile)
    : asked && asked !== 'review'
      ? asked
      : 'essentials';
  useEffect(() => {
    if (slug !== step) navigate(`/profiles/${profile.id}/${step}`, { replace: true });
  }, [slug, step, profile.id, navigate]);

  const go = (next: WizardStep) => {
    setError(null);
    navigate(`/profiles/${profile.id}/${next}`, { state: { stepChanged: true } });
  };
  // A step opened from the wizard (not a fresh page load): back to the top and focus on its title, so keyboard and
  // screen-reader users follow. The page remounts on every address (App's error boundary is keyed by it).
  const { state } = useLocation();
  const stepChanged = Boolean((state as { stepChanged?: boolean } | null)?.stepChanged);
  useEffect(() => {
    if (!stepChanged) return;
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.getElementById('onboard-title')?.focus({ preventScroll: true });
  }, [step, stepChanged]);

  const latest = () => queryClient.getQueryData<ProfileView>(keys.profile(profile.id)) ?? profile;
  /** Saved: on to `next`, or say what is still missing instead of staying silently. */
  const onwards = (from: WizardStep, next: WizardStep, current = latest()) =>
    stepDone(current, from) ? go(next) : setError(t(from === 'privacy' ? 'onboard.privacy.notDone' : 'onboard.notOpen'));
  const save = (after: () => void) => (saves.current ? saves.current(after) : after());
  const home = setup ? '/' : `/profiles/${profile.id}`;

  const finish = useMutation({
    mutationFn: () => post<FinishSetupResult>(`/profiles/${profile.id}/finish-setup`, { confirm: true }),
    onSuccess: async (result) => {
      await storeProfile(result.profile);
      toast.success(say(result.published ? 'onboard.finish.published' : 'onboard.finish.pending'));
      if (result.invitation === 'sent') toast.success(say('onboard.finish.invited'));
      if (result.invitation === 'failed') toast.error(say('onboard.finish.inviteFailed'));
      navigate('/browse');
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const heads: Record<WizardStep, { kicker: string; title: string; lead?: string }> = {
    role: { kicker: t('onboard.role.kicker'), title: t('create.who.title') },
    essentials: { kicker: t('onboard.essentials.kicker'), title: t('onboard.essentials.title'), lead: t('details.essentials.intro') },
    story: { kicker: t('onboard.story.kicker'), title: t('onboard.story.title'), lead: t('details.about.intro') },
    privacy: { kicker: t('onboard.privacy.kicker'), title: t('onboard.privacy.title'), lead: t('onboard.privacy.lead') },
    review: { kicker: t('onboard.review.kicker'), title: t('onboard.review.title'), lead: t('onboard.review.lead') },
  };
  const back: Record<WizardStep, () => void> = {
    role: () => navigate(home),
    essentials: () => (setup ? go('role') : navigate(home)),
    story: () => go('essentials'),
    privacy: () => go('story'),
    review: () => go('privacy'),
  };
  const next: Record<WizardStep, () => void> = {
    role: () => (roleSaves.current ? roleSaves.current(() => go('essentials')) : go('essentials')),
    essentials: () => save(() => onwards('essentials', 'story')),
    story: () => save(() => onwards('story', 'privacy')),
    // Contacts and checks save as they are made; the document may have been sent a moment ago, so ask again first.
    privacy: () => {
      if (!setup) return navigate(home);
      void queryClient
        .fetchQuery({ queryKey: keys.profile(profile.id), queryFn: () => api<ProfileView>(`/profiles/${profile.id}`), staleTime: 0 })
        .then((fresh) => onwards('privacy', 'review', fresh))
        .catch((err: unknown) => setError(errorMessage(err)));
    },
    review: () => {
      if (!confirmed) return setConfirmError(t('validation.confirmDetails'));
      setConfirmError(undefined);
      finish.mutate();
    },
  };
  saves.current = null;
  roleSaves.current = null;
  return (
    <Onboarding
      step={step}
      isOpen={(option) => (setup ? stepOpen(profile, option) : option !== 'review')}
      onStep={go}
      {...heads[step]}
      error={error}
      back={back[step]}
      next={next[step]}
      nextLabel={step === 'review' ? t('onboard.review.finish') : !setup && step === 'privacy' ? t('onboard.done') : undefined}
      busy={finish.isPending}
      onSaveLater={step === 'review' ? undefined : () => (step === 'essentials' || step === 'story' ? save(() => navigate(home)) : navigate(home))}
      steps={setup ? WIZARD_STEPS : WIZARD_STEPS.filter((option) => option !== 'review')}
    >
      {step === 'role' && <RoleSummary profile={profile} saves={roleSaves} />}
      {step === 'essentials' && <DetailsForm profile={profile} part="essentials" saves={saves} />}
      {step === 'story' && <DetailsForm profile={profile} part="story" saves={saves} />}
      {step === 'privacy' && (
        <>
          <ContactsPanel profile={profile}>
            {profile.publisher?.isMe && <PhoneCheck embedded suggested={profile.contacts.find((c) => c.kind === 'phone' && c.person === profile.me.role)?.value} />}
          </ContactsPanel>
          <SocialHandles profile={profile} />
          {profile.publisher?.isMe && <DocumentCheck />}
        </>
      )}
      {step === 'review' && (
        <ReviewStep profile={profile} confirmed={confirmed} onConfirm={setConfirmed} confirmError={confirmError} onEdit={go} />
      )}
    </Onboarding>
  );
}
