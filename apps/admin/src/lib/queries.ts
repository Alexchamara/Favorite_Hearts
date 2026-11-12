/** The admin site's server state, through TanStack Query: who is signed in, and the staff and owner lists. */
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type {
  OperationsFlagView,
  OwnerPaymentDetail,
  OwnerPaymentItem,
  OwnerPlanView,
  OwnerProfilePlan,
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
  ownerPayments: (status: string, query: string) => ['owner', 'payments', status, query] as const,
  ownerPayment: (id: string) => ['owner', 'payment', id] as const,
  ownerProfilePlan: (profileId: string) => ['owner', 'profile-plan', profileId] as const,
  ownerOperations: ['owner', 'operations'] as const,
  passkeys: ['admin', 'passkeys'] as const,
  sessions: ['admin', 'sessions'] as const,
  team: ['team'] as const,
  teamSessions: (userId: string) => ['team', 'sessions', userId] as const,
  audit: (filters: AuditFilters) => ['audit', filters] as const,
  auditChain: ['audit', 'chain'] as const,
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
