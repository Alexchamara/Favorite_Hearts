/**
 * Every admin route and what it needs (docs/ADMIN-PANEL-PLAN.md, layers 6 and 8): one permission, whether it needs a
 * passkey or code from the last 5 minutes (step-up), whether opening it is audited, and whether it alerts the owner.
 * A route that is not listed is refused (default deny), so a new route cannot go live without a decision here.
 * The route files' own guards (requireStaff) and the database's rules still apply underneath.
 */
import type { Permission } from '@fh/shared';
import type { SecurityAlertKind } from '../lib/security-alerts.ts';

export type RoutePolicy = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path under /api/admin. */
  path: RegExp;
  permission: Permission;
  stepUp?: boolean;
  /** Audit action written when a GET succeeds (opening lists or details with personal data). */
  viewed?: { action: string; entityType: string };
  alert?: SecurityAlertKind;
};

const ID = '[^/]+';
const r = (pattern: string) => new RegExp(`^${pattern.replaceAll(':id', ID)}$`);

export const ADMIN_ROUTES: RoutePolicy[] = [
  // Who is signed in (also answers an enrolment session, middleware/admin-session.ts).
  { method: 'GET', path: r('/me'), permission: 'self.manage' },

  // Identity documents and reports: the owner and the backup reviewer (routes/staff.ts).
  { method: 'GET', path: r('/staff/verification'), permission: 'documents.review', viewed: { action: 'verification.queue_viewed', entityType: 'verification_case' } },
  { method: 'GET', path: r('/staff/verification/:id/document'), permission: 'documents.review' },
  { method: 'POST', path: r('/staff/verification/:id/decision'), permission: 'documents.review' },
  { method: 'GET', path: r('/staff/reports'), permission: 'reports.review', viewed: { action: 'report.queue_viewed', entityType: 'report' } },
  { method: 'POST', path: r('/staff/reports/:id/decision'), permission: 'reports.review' },
  { method: 'GET', path: r('/staff/reports/:id/content'), permission: 'reports.review' },

  // The owner alone (routes/owner.ts): plans and prices.
  { method: 'GET', path: r('/owner/plans'), permission: 'plans.manage' },
  { method: 'POST', path: r('/owner/plans'), permission: 'plans.manage', stepUp: true },
  { method: 'PATCH', path: r('/owner/plans/:id'), permission: 'plans.manage', stepUp: true },
  { method: 'DELETE', path: r('/owner/plans/:id'), permission: 'plans.manage', stepUp: true },
  { method: 'POST', path: r('/owner/plans/:id/prices'), permission: 'plans.manage', stepUp: true },

  // Payment details and service switches.
  { method: 'GET', path: r('/owner/payment-settings'), permission: 'payment_details.manage' },
  { method: 'PUT', path: r('/owner/payment-settings/:id'), permission: 'payment_details.manage', stepUp: true, alert: 'payment_details_changed' },
  { method: 'GET', path: r('/owner/operations'), permission: 'operations.manage' },
  { method: 'PUT', path: r('/owner/operations/:id'), permission: 'operations.manage', stepUp: true },

  // Payments.
  { method: 'GET', path: r('/owner/payments'), permission: 'payments.manage', viewed: { action: 'payment.queue_viewed', entityType: 'payment_submission' } },
  { method: 'GET', path: r('/owner/payments/:id'), permission: 'payments.manage', viewed: { action: 'payment.viewed', entityType: 'payment_submission' } },
  { method: 'GET', path: r('/owner/payments/:id/proofs/:id'), permission: 'payments.manage' },
  { method: 'POST', path: r('/owner/payments/:id/approve'), permission: 'payments.manage', stepUp: true },
  { method: 'POST', path: r('/owner/payments/:id/reject'), permission: 'payments.manage' },
  { method: 'POST', path: r('/owner/payments/:id/hold'), permission: 'payments.manage' },
  { method: 'POST', path: r('/owner/payments/:id/refund'), permission: 'payments.manage', stepUp: true },
  { method: 'PATCH', path: r('/owner/payments/:id'), permission: 'payments.manage' },
  { method: 'POST', path: r('/owner/payments/:id/settlement'), permission: 'payments.manage', stepUp: true },
  { method: 'DELETE', path: r('/owner/payments/:id'), permission: 'payments.manage', stepUp: true },

  // Where the payer lives, which decides the currency (pricing v1.1).
  { method: 'GET', path: r('/owner/residence-requests'), permission: 'payments.manage' },
  { method: 'POST', path: r('/owner/members/:id/residence'), permission: 'payments.manage', stepUp: true },
  { method: 'POST', path: r('/owner/members/:id/residence/decline'), permission: 'payments.manage' },

  // A profile's plan.
  { method: 'GET', path: r('/owner/profiles/:id/plan'), permission: 'entitlements.manage', viewed: { action: 'plan.viewed', entityType: 'profile' } },
  { method: 'POST', path: r('/owner/profiles/:id/plan/grant'), permission: 'entitlements.manage', stepUp: true },
  { method: 'POST', path: r('/owner/profiles/:id/plan/revoke'), permission: 'entitlements.manage', stepUp: true },

  // Boost and ownership fee prices, and Featured profiles (owner, 2 Dec 2026): prices with the plans; promotions with
  // a profile's plan.
  { method: 'GET', path: r('/owner/product-prices'), permission: 'plans.manage' },
  { method: 'PUT', path: r('/owner/product-prices/:id/:id'), permission: 'plans.manage', stepUp: true },
  { method: 'GET', path: r('/owner/promotions'), permission: 'entitlements.manage' },
  { method: 'POST', path: r('/owner/profiles/:id/feature'), permission: 'entitlements.manage', stepUp: true },
  { method: 'POST', path: r('/owner/promotions/:id/end'), permission: 'entitlements.manage', stepUp: true },

  // Staff accounts (routes/admin/team.ts): the owner's alone; every change needs step-up.
  { method: 'GET', path: r('/team'), permission: 'staff.manage' },
  { method: 'POST', path: r('/team/invites'), permission: 'staff.manage', stepUp: true },
  { method: 'DELETE', path: r('/team/invites/:id'), permission: 'staff.manage', stepUp: true },
  { method: 'POST', path: r('/team/:id/revoke'), permission: 'staff.manage', stepUp: true },
  { method: 'POST', path: r('/team/:id/reset'), permission: 'staff.manage', stepUp: true },
  { method: 'GET', path: r('/team/:id/sessions'), permission: 'staff.manage' },
  { method: 'POST', path: r('/team/:id/sessions/end'), permission: 'staff.manage', stepUp: true },

  // The audit trail (routes/admin/audit.ts): both read (the backup reviewer only their own); export and the chain
  // check are the owner's, and an export needs step-up.
  { method: 'GET', path: r('/audit'), permission: 'audit.read' },
  { method: 'GET', path: r('/audit/export'), permission: 'audit.manage', stepUp: true },
  { method: 'GET', path: r('/audit/chain'), permission: 'audit.manage' },
  { method: 'POST', path: r('/audit/chain/check'), permission: 'audit.manage' },

  // Members (routes/admin/members.ts). Looking is logged in the routes themselves; suspending, lifting and the ban
  // need step-up.
  { method: 'GET', path: r('/members'), permission: 'members.read' },
  { method: 'GET', path: r('/members/:id'), permission: 'members.read' },
  { method: 'POST', path: r('/members/:id/reveal'), permission: 'members.read' },
  { method: 'POST', path: r('/members/:id/suspend'), permission: 'members.moderate', stepUp: true },
  { method: 'POST', path: r('/members/:id/unsuspend'), permission: 'members.moderate', stepUp: true },
  { method: 'POST', path: r('/members/:id/sign-out'), permission: 'members.moderate' },
  { method: 'POST', path: r('/members/:id/ban'), permission: 'members.ban', stepUp: true },

  // Content (routes/admin/moderation.ts).
  { method: 'GET', path: r('/moderation/photos'), permission: 'members.moderate', viewed: { action: 'photo.queue_viewed', entityType: 'photo' } },
  { method: 'POST', path: r('/moderation/photos/:id/hide'), permission: 'members.moderate' },
  { method: 'POST', path: r('/moderation/photos/:id/restore'), permission: 'members.moderate' },
  { method: 'POST', path: r('/moderation/profiles/:id/restore'), permission: 'members.moderate' },
  { method: 'POST', path: r('/moderation/profiles/:id/suspend'), permission: 'members.moderate', stepUp: true },
  { method: 'POST', path: r('/moderation/profiles/:id/unsuspend'), permission: 'members.moderate', stepUp: true },

  // Overview, the email outbox and the system screen (routes/admin/operations.ts).
  { method: 'GET', path: r('/overview'), permission: 'overview.read' },
  { method: 'GET', path: r('/messages'), permission: 'messages.manage' },
  { method: 'POST', path: r('/messages/:id/retry'), permission: 'messages.manage' },
  { method: 'POST', path: r('/messages/:id/cancel'), permission: 'messages.manage' },
  { method: 'GET', path: r('/system'), permission: 'system.read' },

  // The owner's rules (routes/admin/settings.ts).
  { method: 'GET', path: r('/settings'), permission: 'settings.manage' },
  { method: 'PUT', path: r('/settings/:id'), permission: 'settings.manage', stepUp: true },
];

export function routePolicy(method: string, path: string): RoutePolicy | null {
  return ADMIN_ROUTES.find((route) => route.method === method && route.path.test(path)) ?? null;
}
