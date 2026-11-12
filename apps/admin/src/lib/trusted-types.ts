/**
 * Trusted Types for the admin site (docs/ADMIN-PANEL-PLAN.md, layer 7; the policy says
 * require-trusted-types-for 'script'). Script sinks accept only values that pass this default policy: script URLs from
 * Cloudflare's challenge host (the Turnstile bot check) and nothing else. Strings turned into script code are always
 * refused. An injected string therefore cannot become script on the admin site, even through a library bug.
 */
const ALLOWED_SCRIPT_ORIGINS = new Set(['https://challenges.cloudflare.com']);

type Factory = { createPolicy: (name: string, rules: Record<string, (value: string) => string | null>) => unknown };

export function installTrustedTypes(): void {
  const factory = (window as unknown as { trustedTypes?: Factory }).trustedTypes;
  if (!factory) return;
  try {
    factory.createPolicy('default', {
      createScriptURL: (value) => {
        const url = new URL(value, window.location.href);
        if (ALLOWED_SCRIPT_ORIGINS.has(url.origin)) return url.href;
        throw new TypeError(`Script from ${url.origin} is not allowed on the admin site.`);
      },
      // No string is ever run as script.
      createScript: () => null,
    });
  } catch {
    // A default policy already exists (only in development, with hot reload).
  }
}
