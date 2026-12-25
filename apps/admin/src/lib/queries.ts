/** The admin site's server state, through TanStack Query: who is signed in, and the staff and owner lists. */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  OperationsFlagView,
  OwnerPaymentDetail,
  OwnerPaymentItem,
  OwnerResidenceView,
  ResidenceRequestItem,
  OwnerPlanView,
  OwnerProfilePlan,
  OwnerPromotionView,
  ProductPriceView,
  Permission,
  PaymentSettingView,
  StaffRole,
} from '@fh/shared';
import { api, ApiError } from './api';
import { queryClient } from './query-client';

/** GET /api/admin/me (apps/api/src/middleware/admin-session.ts). */
export type AdminMe = {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  enrolment: boolean;
  twoFactorEnabled: boolean;
  factor: string | null;
  stepUpFresh: boolean;
  sessionExpiresAt: string;
  idleMinutes: number;
  permissions: Permission[];
};

export const keys = {
  me: ['admin', 'me'] as const,
  staffQueue: (status: string) => ['staff', 'verification', status] as const,
  staffReports: (status: string) => ['staff', 'reports', status] as const,
  ownerPlans: ['owner', 'plans'] as const,
  ownerSettings: ['owner', 'settings'] as const,
  residenceRequests: ['owner', 'residence'] as const,
  ownerPayments: (status: string, query: string) => ['owner', 'payments', status, query] as const,
  ownerPayment: (id: string) => ['owner', 'payment', id] as const,
  ownerProfilePlan: (profileId: string) => ['owner', 'profile-plan', profileId] as const,
  ownerOperations: ['owner', 'operations'] as const,
  productPrices: ['owner', 'product-prices'] as const,
  promotions: ['owner', 'promotions'] as const,
  passkeys: ['admin', 'passkeys'] as const,
  sessions: ['admin', 'sessions'] as const,
  team: ['team'] as const,
  teamSessions: (userId: string) => ['team', 'sessions', userId] as const,
  audit: (filters: AuditFilters) => ['audit', filters] as const,
  auditChain: ['audit', 'chain'] as const,
  memberSearch: (q: string) => ['members', 'search', q] as const,
  member: (userId: string) => ['members', 'one', userId] as const,
  photos: (show: string) => ['moderation', 'photos', show] as const,
  overview: ['overview'] as const,
  messages: (status: string) => ['messages', status] as const,
  system: ['system'] as const,
  settings: ['settings'] as const,
};

export type RuleSetting = {
  key: string;
  label: string;
  help: string;
  unit: string;
  min: number;
  max: number;
  default: number;
  source: string;
  /** On (1) or off (0) instead of a number. */
  onOff: boolean;
  value: number;
  updatedAt: string | null;
  updatedBy: string | null;
};
export type RuleChange = { key: string; at: string; reason: string | null; before: number | null; after: number | null; by: string | null };

export type QueueStat = { count: number; oldestAt: string | null };
export type OverviewView = {
  promiseHours: number;
  queues: { documents: QueueStat; reports: QueueStat; hiddenProfiles: QueueStat; hiddenPhotos: QueueStat; payments?: QueueStat; residence?: QueueStat };
  suspendedAccounts: number;
  switches: { key: string; enabled: boolean; reason: string | null; updatedAt: string | null }[];
  alerts?: { kind: string; staffName: string | null; status: string; at: string }[];
  problems?: { emailsFailed: number; fileDeletionsFailing: number; jobsFailedToday: number; migrationsBehind: boolean };
  chain?: ChainCheck | null;
};
export type OutboxMessage = {
  id: string;
  template: string;
  channel: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  to: { kind: 'security_mailbox'; address: string } | { kind: 'member'; name: string | null; address: string | null };
};
type JobRunView = { startedAt: string; finishedAt: string | null; ok: boolean | null; summary: Record<string, unknown> | null; error: string | null };
export type SystemView = {
  migrations: { applied: number | null; expected: number };
  jobs: { name: string; does: string; every: string; last: JobRunView | null; lastFailure: JobRunView | null; runs24h: number; failures24h: number }[];
  fileDeletions: { queued: number; failing: { bucket: string; attempts: number; lastError: string | null; createdAt: string }[] };
  chain: ChainCheck | null;
};

export type MemberHit = { userId: string; name: string | null; email: string | null; phone: string | null; status: string; createdAt: string; profiles: number };
export type MemberDetail = {
  account: {
    userId: string;
    name: string | null;
    email: string | null;
    emailVerified: boolean;
    phone: string | null;
    phoneVerified: boolean;
    status: 'active' | 'suspended' | 'deleted';
    locale: string;
    /** The owner's alone, as payments are. */
    residence: OwnerResidenceView | null;
    suspendedAt: string | null;
    suspensionReason: string | null;
    createdAt: string;
    activeSessions: number;
    blocksMade: number;
    dismissedReports: number;
  };
  profiles: {
    id: string;
    displayName: string | null;
    status: string;
    management: string;
    role: 'candidate' | 'manager';
    hidden: boolean;
    suspendedFrom: string | null;
    suspendedAt: string | null;
    suspensionReason: string | null;
    suspendedWithAccount: boolean;
    firstPublishedAt: string | null;
    photos: number;
    hiddenPhotos: number;
    openReports: number;
    plan: { planId: string; endsAt: string | null; renewalEndsAt: string | null } | null;
  }[];
  verification: { id: string; documentType: string; status: string; submittedAt: string; reviewedAt: string | null; decisionReason: string | null }[];
  reports: { id: string; category: string; status: string; createdAt: string; made: boolean; targetProfileId: string | null }[];
  payments: { id: string; reference: string; status: string; planName: string | null; createdAt: string }[] | null;
};
export type ModerationPhoto = {
  id: string;
  profileId: string;
  profileName: string | null;
  slot: number;
  isCover: boolean;
  hidden: boolean;
  staffHidden: boolean;
  openReports: number;
  upheldReports: number;
  categories: string[];
  firstReportedAt: string | null;
  url: string;
};

export type TeamMember = {
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  grantedAt: string;
  revokedAt: string | null;
  twoFactorEnabled: boolean;
  passkeys: number;
  activeSessions: number;
  lastSignInAt: string | null;
  you: boolean;
};
export type TeamInvite = { id: string; email: string; name: string; role: StaffRole; createdAt: string; expiresAt: string };
export type StaffSession = { id: string; createdAt: string; lastActiveAt: string; expiresAt: string; factor: string | null; network: string | null; browser: string | null };

export type AuditFilters = { actor?: string; action?: string; entity?: string; from?: string; to?: string };
export type AuditRow = {
  seq: number;
  at: string;
  actor: { kind: 'staff'; id: string; name: string; role: string | null } | { kind: 'member' | 'account'; id: string } | { kind: 'system' };
  action: string;
  entityType: string;
  entityId: string | null;
  reason: string | null;
  metadata: Record<string, unknown> | null;
  network: string | null;
  browser: string | null;
  requestId: string | null;
};
export type ChainCheck = { ok: boolean; rows: number; edited: number[]; broken: number[]; forked: number[]; headFound: boolean; previousHeadFound: boolean; checkedAt: string };

export const auditQuery = (filters: AuditFilters, before?: number) => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value);
  if (before) params.set('before', String(before));
  return params.toString();
};

/** Null when signed out (or signed out by the 30-minute idle limit). */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      try {
        return await api<AdminMe>('/me');
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    // Re-checked now and then, so an idle or expired session shows the sign-in again without a click.
    refetchInterval: 60_000,
  });
}

/** After signing in or out: forget everything the previous session loaded. */
export async function resetSession() {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'admin' || query.queryKey[1] !== 'me' });
  await queryClient.refetchQueries({ queryKey: keys.me });
}

export function useOwnerPlans() {
  return useQuery({ queryKey: keys.ownerPlans, queryFn: async () => (await api<{ plans: OwnerPlanView[] }>('/owner/plans')).plans });
}

export function useOwnerSettings() {
  return useQuery({
    queryKey: keys.ownerSettings,
    queryFn: async () => (await api<{ settings: PaymentSettingView[] }>('/owner/payment-settings')).settings,
  });
}

export function useResidenceRequests() {
  return useQuery({
    queryKey: keys.residenceRequests,
    queryFn: async () => (await api<{ requests: ResidenceRequestItem[] }>('/owner/residence-requests')).requests,
  });
}

export function useOwnerPayments(status: string, query: string) {
  return useQuery({
    queryKey: keys.ownerPayments(status, query),
    queryFn: async () => {
      const params = new URLSearchParams();
      if (status !== 'all') params.set('status', status);
      if (query) params.set('q', query);
      return (await api<{ payments: OwnerPaymentItem[] }>(`/owner/payments?${params}`)).payments;
    },
  });
}

export function useOwnerPayment(id: string) {
  return useQuery({ queryKey: keys.ownerPayment(id), queryFn: () => api<OwnerPaymentDetail>(`/owner/payments/${id}`) });
}

export function useOwnerProfilePlan(profileId: string) {
  return useQuery({ queryKey: keys.ownerProfilePlan(profileId), queryFn: () => api<OwnerProfilePlan>(`/owner/profiles/${profileId}/plan`) });
}

/** Boost and ownership fee prices, and the promotions running now (owner, 2 Dec 2026). */
export function useProductPrices() {
  return useQuery({ queryKey: keys.productPrices, queryFn: async () => (await api<{ prices: ProductPriceView[] }>('/owner/product-prices')).prices });
}

export function usePromotions() {
  return useQuery({ queryKey: keys.promotions, queryFn: async () => (await api<{ promotions: OwnerPromotionView[] }>('/owner/promotions')).promotions });
}

export function useOwnerOperations() {
  return useQuery({ queryKey: keys.ownerOperations, queryFn: async () => (await api<{ flags: OperationsFlagView[] }>('/owner/operations')).flags });
}

export function useTeam() {
  return useQuery({ queryKey: keys.team, queryFn: () => api<{ staff: TeamMember[]; invites: TeamInvite[] }>('/team') });
}

export function useTeamSessions(userId: string) {
  return useQuery({ queryKey: keys.teamSessions(userId), queryFn: async () => (await api<{ sessions: StaffSession[] }>(`/team/${userId}/sessions`)).sessions });
}

/** Newest first, 50 at a time. */
export function useAudit(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: keys.audit(filters),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api<{ events: AuditRow[]; next: number | null }>(`/audit?${auditQuery(filters, pageParam)}`),
    getNextPageParam: (last) => last.next ?? undefined,
  });
}

export function useAuditChain(enabled: boolean) {
  return useQuery({ queryKey: keys.auditChain, queryFn: async () => (await api<{ latest: ChainCheck | null }>('/audit/chain')).latest, enabled });
}

export function useMemberSearch(q: string) {
  return useQuery({
    queryKey: keys.memberSearch(q),
    queryFn: async () => (await api<{ members: MemberHit[] }>(`/members?q=${encodeURIComponent(q)}`)).members,
    enabled: q.trim().length >= 3,
    staleTime: 0,
  });
}

export function useMember(userId: string) {
  return useQuery({ queryKey: keys.member(userId), queryFn: () => api<MemberDetail>(`/members/${encodeURIComponent(userId)}`), staleTime: 0 });
}

export function useModerationPhotos(show: 'attention' | 'hidden') {
  return useQuery({ queryKey: keys.photos(show), queryFn: async () => (await api<{ photos: ModerationPhoto[] }>(`/moderation/photos?show=${show}`)).photos });
}

export function useOverview() {
  return useQuery({ queryKey: keys.overview, queryFn: () => api<OverviewView>('/overview'), refetchInterval: 60_000 });
}

export function useMessages(status: string) {
  return useQuery({ queryKey: keys.messages(status), queryFn: async () => (await api<{ messages: OutboxMessage[] }>(`/messages?status=${status}`)).messages });
}

export function useSystem() {
  return useQuery({ queryKey: keys.system, queryFn: () => api<SystemView>('/system') });
}

export function useSettings() {
  return useQuery({ queryKey: keys.settings, queryFn: () => api<{ settings: RuleSetting[]; changes: RuleChange[] }>('/settings') });
}
