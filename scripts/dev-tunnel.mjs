// Keeps the development tunnel (app., api., admin. and www.favoritehearts.com -> this Mac) running, and explains what
// is wrong when one of those addresses fails. Cloudflare answers 530 when no tunnel is connected and 502 when the
// tunnel is up but the local server behind it is not.
//
//   npm run tunnel:install    run cloudflared as a macOS login service: it starts at login and restarts if it stops
//   npm run tunnel:check      check every link: service -> Cloudflare -> local servers -> database
//   npm run tunnel:logs       the service's latest log lines
//   npm run tunnel:uninstall  stop the service and remove it
//   (npm run dev runs `hint` first: one warning line when the tunnel is not running, nothing otherwise)
//
// The tunnel and its hostnames come from ~/.cloudflared/config.yml (TUNNEL_CONFIG to use another file).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LABEL = 'com.favoritehearts.dev-tunnel';
const home = homedir();
const configPath = process.env.TUNNEL_CONFIG ?? join(home, '.cloudflared', 'config.yml');
const plistPath = join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
const logPath = join(home, 'Library', 'Logs', 'favorite-hearts-tunnel.log');
// cloudflared's own status page, on a fixed address so the checks can find it: /ready is 200 once Cloudflare has the tunnel.
const METRICS = '127.0.0.1:20290';
const domain = `gui/${process.getuid?.() ?? 0}`;

// What runs behind each local port of the ingress, how to start it, and a page that answers when it is up.
const SERVERS = {
  8787: { name: 'API', start: 'npm run dev', path: '/health' },
  5173: { name: 'member app', start: 'npm run dev', path: '/app/' },
  4321: { name: 'website', start: 'npm run dev', path: '/' },
  5190: { name: 'admin site', start: 'npm run dev -w @fh/admin', path: '/' },
};

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
let failures = 0;
const ok = (msg) => console.log(`${green('ok  ')} ${msg}`);
const bad = (msg, fix) => {
  failures += 1;
  console.log(`${red('FAIL')} ${msg}${fix ? `\n     fix: ${fix}` : ''}`);
};
const warn = (msg, fix) => console.log(`${yellow('warn')} ${msg}${fix ? `\n     fix: ${fix}` : ''}`);

function which(cmd) {
  const found = spawnSync('/usr/bin/which', [cmd], { encoding: 'utf8' });
  return found.status === 0 ? found.stdout.trim() : null;
}

/** The tunnel ID and the hostname -> local service rules from the cloudflared config (a small, flat YAML file). */
function readConfig() {
  if (!existsSync(configPath)) return null;
  const text = readFileSync(configPath, 'utf8');
  const tunnel = text.match(/^tunnel:\s*(\S+)/m)?.[1] ?? null;
  const credentials = text.match(/^credentials-file:\s*(\S+)/m)?.[1] ?? null;
  const rules = [...text.matchAll(/-\s*hostname:\s*(\S+)\s*\n\s*service:\s*(\S+)/g)].map(([, hostname, service]) => ({
    hostname,
    service: new URL(service),
  }));
  return { tunnel, credentials, rules };
}

/** launchd's view of the service: null when it is not loaded. */
function serviceState() {
  const printed = spawnSync('launchctl', ['print', `${domain}/${LABEL}`], { encoding: 'utf8' });
  if (printed.status !== 0) return null;
  const field = (name) => printed.stdout.match(new RegExp(`^\\s*${name} = (.+)$`, 'm'))?.[1]?.trim() ?? null;
  return { state: field('state'), pid: field('pid'), lastExit: field('last exit code'), runs: field('runs') };
}

/** cloudflared processes running a tunnel, with their command lines. */
function tunnelProcesses() {
  const listed = spawnSync('pgrep', ['-lf', 'cloudflared'], { encoding: 'utf8' });
  return listed.stdout
    .split('\n')
    .filter((line) => /\btunnel\b/.test(line) && /\brun\b/.test(line))
    .map((line) => ({ pid: line.split(' ')[0], command: line.slice(line.indexOf(' ') + 1) }));
}

async function request(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, body: await res.text().catch(() => '') };
  } catch (err) {
    return { status: 0, error: err.cause?.code ?? err.name ?? String(err) };
  }
}

async function tunnelReady(timeoutMs = 2000) {
  const res = await request(`http://${METRICS}/ready`, timeoutMs);
  if (res.status === 0) return { reachable: false, connections: 0 };
  try {
    return { reachable: true, connections: Number(JSON.parse(res.body).readyConnections ?? 0) };
  } catch {
    return { reachable: true, connections: res.status === 200 ? 1 : 0 };
  }
}

function requireSetup() {
  if (process.platform !== 'darwin') {
    console.error('The tunnel service is for macOS (launchd). Elsewhere run: cloudflared tunnel run favorite-hearts-api');
    process.exit(1);
  }
  const cloudflared = which('cloudflared');
  if (!cloudflared) {
    console.error('cloudflared is not installed: brew install cloudflared');
    process.exit(1);
  }
  const config = readConfig();
  if (!config?.tunnel) {
    console.error(`No tunnel in ${configPath} (it needs "tunnel:", "credentials-file:" and the ingress rules).`);
    process.exit(1);
  }
  if (config.credentials && !existsSync(config.credentials)) {
    console.error(`The tunnel's credentials file is missing: ${config.credentials}`);
    process.exit(1);
  }
  return { cloudflared, config };
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function install() {
  const { cloudflared, config } = requireSetup();
  const args = [cloudflared, 'tunnel', '--config', configPath, '--metrics', METRICS, '--no-autoupdate', 'run'];
  // KeepAlive: launchd starts it again whenever it stops, for any reason; RunAtLoad: it starts at login.
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict>
</plist>
`;
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  mkdirSync(join(home, 'Library', 'Logs'), { recursive: true });
  if (existsSync(logPath) && statSync(logPath).size > 5_000_000) truncateSync(logPath, 0);
  writeFileSync(plistPath, plist);
  // Reinstalling restarts it (also the way to pick up a new cloudflared after `brew upgrade cloudflared`).
  spawnSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
  spawnSync('launchctl', ['enable', `${domain}/${LABEL}`], { stdio: 'ignore' });
  execFileSync('launchctl', ['bootstrap', domain, plistPath], { stdio: 'inherit' });
  console.log(`Installed ${plistPath}\nTunnel ${config.tunnel}, log ${logPath}\nWaiting for Cloudflare...`);
  for (let i = 0; i < 30; i += 1) {
    if ((await tunnelReady(1000)).connections > 0) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const others = tunnelProcesses().filter((p) => p.pid !== serviceState()?.pid);
  if (others.length) {
    console.log(`\nA tunnel you started by hand is also running (pid ${others.map((p) => p.pid).join(', ')}).`);
    console.log('It is no longer needed: stop it with Ctrl-C in its terminal. The service keeps the tunnel up.');
  }
  console.log('');
  await check();
}

function uninstall() {
  spawnSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
  if (existsSync(plistPath)) unlinkSync(plistPath);
  console.log('The tunnel service is stopped and removed. app.favoritehearts.com and the others answer 530 until a tunnel runs again.');
}

function logs() {
  if (!existsSync(logPath)) {
    console.log(`No log yet (${logPath}). Is the service installed? npm run tunnel:install`);
    return;
  }
  const lines = readFileSync(logPath, 'utf8').trimEnd().split('\n');
  console.log(lines.slice(-60).join('\n'));
  console.log(`\n(${logPath})`);
}

function versionAge(cloudflared) {
  const out = spawnSync(cloudflared, ['--version'], { encoding: 'utf8' }).stdout ?? '';
  const version = out.match(/version (\S+)/)?.[1] ?? '?';
  const built = out.match(/built (\d{4}-\d{2}-\d{2})/)?.[1];
  const days = built ? Math.floor((Date.now() - Date.parse(built)) / 86_400_000) : null;
  return { version, days };
}

async function check() {
  const { cloudflared, config } = requireSetup();
  console.log(`Tunnel ${config.tunnel} (${configPath})\n`);

  // 1. Is cloudflared running, and is it the service?
  const service = serviceState();
  const processes = tunnelProcesses();
  if (service?.state === 'running') ok(`tunnel service running (pid ${service.pid}, started ${service.runs ?? '?'} time(s) by launchd)`);
  else if (service) bad(`tunnel service loaded but ${service.state} (last exit ${service.lastExit})`, 'npm run tunnel:logs, then npm run tunnel:install');
  else if (processes.length) warn(`tunnel started by hand (pid ${processes.map((p) => p.pid).join(', ')}): it stops when its terminal closes`, 'npm run tunnel:install');
  else bad('no tunnel is running: every address answers 530', 'npm run tunnel:install');

  // 2. Has Cloudflare got the connection?
  if (service) {
    const ready = await tunnelReady();
    if (ready.connections > 0) ok(`connected to Cloudflare (${ready.connections} connections)`);
    else if (ready.reachable) bad('cloudflared is running but not connected to Cloudflare (offline? firewall?)', 'npm run tunnel:logs');
    else bad(`cloudflared's status page (${METRICS}) does not answer`, 'npm run tunnel:logs');
  }

  // 3. Each hostname: the local server behind it, then the public address.
  console.log('');
  let api = null;
  for (const { hostname, service: target } of config.rules) {
    const port = Number(target.port || 80);
    const known = SERVERS[port] ?? { name: target.host, start: '(start the server for this port)', path: '/' };
    // A generous wait: the API's /health asks the database, and a Neon database that was asleep takes a few seconds.
    const local = await request(`${target.origin}${known.path}`, 15000);
    const pub = await request(`https://${hostname}${known.path}`, 10000);
    if (port === 8787 && local.status) api = target.origin;
    const where = `https://${hostname}${known.path}`;
    if (!local.status) {
      const meaning = pub.status === 530 ? 'and the tunnel is down (530)' : `so Cloudflare answers ${pub.status || pub.error}`;
      if (port === 5190) warn(`${where}: the ${known.name} does not answer locally (${target.host}: ${local.error}), ${meaning}`, known.start);
      else bad(`${where}: the ${known.name} does not answer locally (${target.host}: ${local.error}), ${meaning}`, known.start);
    } else if (pub.status === 530) bad(`${where}: 530, Cloudflare has no tunnel connection`, 'npm run tunnel:install');
    else if (pub.status === 502 || pub.status === 504) bad(`${where}: ${pub.status}, the tunnel cannot reach ${target.host}`, 'npm run tunnel:logs');
    else if (!pub.status) bad(`${where}: no answer (${pub.error}); is this Mac online?`);
    else ok(`${where} answers (${pub.status}); local ${target.host} answers (${local.status})`);
  }

  // 4. The database behind the API: a database missing migrations answers every signed-in request with a 500.
  console.log('');
  if (api) {
    const health = await request(`${api}/health`, 8000);
    try {
      const body = JSON.parse(health.body);
      if (body.database === false) bad('the API cannot reach the database (DATABASE_URL in apps/api/.env)');
      const m = body.migrations;
      if (m && m.applied < m.expected) {
        bad(`database is ${m.expected - m.applied} migration(s) behind (${m.applied} of ${m.expected}): signed-in requests answer 500`, 'npm run db:migrate');
      } else if (m) ok(`database migrations up to date (${m.applied} of ${m.expected})`);
      if (body.ok === false && !(m && m.applied < m.expected) && body.database !== false) {
        warn(`/health reports a problem: ${health.body}`);
      }
    } catch {
      warn(`the API's /health answered ${health.status} without details`);
    }
  } else warn('database not checked: the API is not running');

  // 5. Cloudflare supports a cloudflared release for about a year.
  const { version, days } = versionAge(cloudflared);
  if (days !== null && days > 300) {
    warn(`cloudflared ${version} is ${days} days old; Cloudflare stops supporting releases after a year`, 'brew upgrade cloudflared && npm run tunnel:install');
  }

  console.log(failures ? `\n${failures} problem(s). Logs: npm run tunnel:logs` : '\nAll good.');
  process.exitCode = failures ? 1 : 0;
}

/** Before `npm run dev`: one line when the tunnel is not running, nothing otherwise. Never blocks. */
async function hint() {
  if (process.platform !== 'darwin' || !existsSync(configPath)) return;
  const service = serviceState();
  if (service?.state === 'running') {
    if ((await tunnelReady(800)).connections > 0) return;
    console.log(yellow('! The tunnel service is running but not connected to Cloudflare. Details: npm run tunnel:check'));
    return;
  }
  if (tunnelProcesses().length) return;
  console.log(yellow('! No tunnel is running: app.favoritehearts.com and the others answer 530. Fix for good: npm run tunnel:install'));
}

const commands = { install, uninstall, logs, check, hint };
const command = commands[process.argv[2]];
if (!command) {
  console.error('Usage: node scripts/dev-tunnel.mjs install | check | logs | uninstall');
  process.exit(1);
}
await command();
