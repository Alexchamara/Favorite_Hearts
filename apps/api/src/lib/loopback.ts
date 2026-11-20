/**
 * Development only: `localhost` and `127.0.0.1` are the same machine, but a browser treats them as different origins,
 * and Better-Auth refuses a signed-in request from an origin it does not trust ("Invalid origin", 403). Opening the
 * app at http://127.0.0.1:4321 while ALLOWED_ORIGINS lists http://localhost:4321 made every password step after
 * sign-in fail (confirming the password before deleting a profile, 20 Nov 2026). Each loopback origin is trusted
 * under both names. Never used in production, where origins are real domains.
 */
const TWINS: Record<string, string> = { localhost: '127.0.0.1', '127.0.0.1': 'localhost' };

export function withLoopbackTwins(origins: readonly string[]): string[] {
  const all = new Set(origins);
  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      continue;
    }
    const twin = TWINS[url.hostname];
    if (!twin) continue;
    url.hostname = twin;
    all.add(url.origin);
  }
  return [...all];
}
