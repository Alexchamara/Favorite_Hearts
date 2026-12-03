import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, type Location } from 'react-router';
import { ErrorBoundary } from '@/components/error-boundary';
import { AppLoading, AppShell, Loading, Notice, PageTitle } from '@/components/layout';
import { ToastLayer } from '@/components/toast-host';
import { EnglishOnly, useI18n } from '@/lib/i18n';
import { useMe, useRules } from '@/lib/queries';
import Home from '@/features/home/Home';

const ProfilePage = lazy(() => import('@/features/profile/ProfilePage'));
const NewProfilePage = lazy(() => import('@/features/profile/NewProfilePage'));
const BrowsePage = lazy(() => import('@/features/browse/BrowsePage'));
const MemberPage = lazy(() => import('@/features/browse/MemberPage'));
const MemberSheet = lazy(() => import('@/features/browse/MemberPage').then((module) => ({ default: module.MemberSheet })));
const VerifyPage = lazy(() => import('@/features/trust/VerifyPage'));
const PhoneUploadPage = lazy(() => import('@/features/trust/PhoneUploadPage'));
const InvitePage = lazy(() => import('@/features/invite/InvitePage'));
const CandidateWorkspace = lazy(() => import('@/features/invite/CandidateWorkspace'));
const RelationsPage = lazy(() => import('@/features/requests/RelationsPage'));
const ShortlistPage = lazy(() => import('@/features/browse/ShortlistPage'));
const PrivacyPage = lazy(() => import('@/features/account/PrivacyPage'));
const ContactPage = lazy(() => import('@/features/account/ContactPage'));
const ConfirmLinkPage = lazy(() => import('@/features/auth/LinkPages').then((module) => ({ default: module.ConfirmLinkPage })));
const ResetPasswordPage = lazy(() => import('@/features/auth/LinkPages').then((module) => ({ default: module.ResetPasswordPage })));

/** Member-only screens: signed-out visitors go to sign-in. (Staff cannot sign in here: they use the admin site.) */
function MemberOnly({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.isPending) return <AppLoading />;
  if (!me.data) return <Navigate to="/" replace />;
  return children;
}

/**
 * While a page's code loads: the demo's first-load page until the account is known, then the app frame with a short
 * "Loading…", so moving between pages keeps the header and dock on screen.
 */
function RouteFallback() {
  const me = useMe();
  return me.isPending ? <AppLoading /> : <AppShell><Loading /></AppShell>;
}

export default function App() {
  const location = useLocation();
  // A member's profile opened from a list arrives with that list as its background (state.background): the list stays
  // on screen and the profile opens over it as the demo's side sheet (SCREEN-055). From its own address it is a page.
  const background = (location.state as { background?: Location } | null)?.background;
  const { pathname } = background ?? location;
  const { t, rich } = useI18n();
  // The owner's live rules: once they arrive, the app renders again with them in every text.
  useRules();
  return (
    <>
      <ToastLayer position="top-center" containerAriaLabel={t('common.notifications')} />
      <ErrorBoundary key={pathname}>
        <Suspense fallback={<RouteFallback />}>
          <Routes location={background ?? location}>
            <Route path="/" element={<Home />} />
            <Route path="/profiles/new" element={<MemberOnly><NewProfilePage /></MemberOnly>} />
            <Route path="/profiles/:id/:section?" element={<MemberOnly><ProfilePage /></MemberOnly>} />
            <Route path="/verify" element={<MemberOnly><VerifyPage /></MemberOnly>} />
            {/* A document QR code's page on a phone: its link token, not a session (no sign-in). */}
            <Route path="/verify/phone" element={<PhoneUploadPage />} />
            <Route path="/browse" element={<MemberOnly><BrowsePage /></MemberOnly>} />
            <Route path="/members/:id" element={<MemberOnly><MemberPage /></MemberOnly>} />
            <Route path="/requests" element={<MemberOnly><RelationsPage kind="requests" /></MemberOnly>} />
            <Route path="/connections" element={<MemberOnly><RelationsPage kind="connections" /></MemberOnly>} />
            <Route path="/shortlist" element={<MemberOnly><ShortlistPage /></MemberOnly>} />
            <Route path="/privacy" element={<MemberOnly><PrivacyPage /></MemberOnly>} />
            <Route path="/contact" element={<MemberOnly><ContactPage /></MemberOnly>} />
            <Route path="/invite" element={<InvitePage />} />
            {/* The candidate's verification workspace, where an accepted invitation leads (owner, 2 Dec 2026). */}
            <Route path="/candidate/:id" element={<MemberOnly><CandidateWorkspace /></MemberOnly>} />
            {/* The sign-up email's one-step button and the reset email's link (the code or token after "#"). */}
            <Route path="/confirm" element={<ConfirmLinkPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            {/* Staff moved to the admin site (docs/ADMIN-PANEL-PLAN.md, phase admin-2); an old bookmark says where. */}
            <Route
              path="/staff"
              element={
                <EnglishOnly>
                  <AppShell>
                    <PageTitle kicker="Favorite Hearts staff" title="Staff work is on the admin site now" />
                    <Notice>Staff sign in on the admin site with their own account. Members keep using this app.</Notice>
                  </AppShell>
                </EnglishOnly>
              }
            />
            <Route
              path="*"
              element={
                <AppShell>
                  <PageTitle title={t('notFound.title')} />
                  <Notice>
                    {rich('notFound.body', {
                      link: (words) => (
                        <a className="underline" href="/app/">
                          {words}
                        </a>
                      ),
                    })}
                  </Notice>
                </AppShell>
              }
            />
          </Routes>
          {background && (
            <Routes>
              <Route path="/members/:id" element={<MemberOnly><MemberSheet /></MemberOnly>} />
            </Routes>
          )}
        </Suspense>
      </ErrorBoundary>
    </>
  );
}
