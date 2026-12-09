// Builds the site into _site/ for GitHub Pages. Runs on every push to main and once a day.
//
//  1. Checks that every tool in projects.json is online       -> status.json (green/red dots)
//  2. Reads each public repo's created/pushed dates          -> status.json (New/Updated badges)
//  3. Adds home-screen shortcuts for tools with "shortcut"   -> manifest.webmanifest
//  4. Opens or closes GitHub issues when a tool goes down or comes back,
//     and keeps one issue listing repos with a live page that aren't on the hub yet.
//
// Local dry run (no issues touched):  node scripts/build.mjs --dry
// Needs Node 18+ and no dependencies.

import { readFile, writeFile, mkdir, cp, rm, access } from 'node:fs/promises';

const OWNER = 'afonsobranco';
const SITE = `https://${OWNER}.github.io`;
const OUT = '_site';
const COPY = ['index.html', 'styles.css', 'app.js', 'projects.json', 'sw.js', 'manifest.webmanifest', 'icons', 'go', 'sync'];
const MAX_SHORTCUTS = 4; // Android shows up to 4

const TOKEN = process.env.GITHUB_TOKEN;
const REPO = process.env.GITHUB_REPOSITORY; // owner/name, set by GitHub Actions
const DRY = process.argv.includes('--dry') || !TOKEN || !REPO;
const now = new Date().toISOString();
const summary = [];
const log = (s) => { console.log(s); summary.push(s); };

const slug = (p) => p.id || String(p.name).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const norm = (u) => { try { const x = new URL(u); return (x.origin + x.pathname).replace(/\/+$/, '').toLowerCase(); } catch { return ''; } };
const exists = (p) => access(p).then(() => true, () => false);

// ---------- 1. Copy static files ----------
await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
// sync/: the shared Google Drive sync module (served at /sync/v1/…); its tests stay out of the site.
for (const f of COPY) await cp(f, `${OUT}/${f}`, { recursive: true, filter: (src) => !/(^|[\\/])sync[\\/]test([\\/]|$)/.test(src) });

const projects = JSON.parse(await readFile('projects.json', 'utf8')).filter((p) => p.name && p.url && !p.hidden);

// ---------- 2. Status checks ----------
async function check(url) {
  let last = { ok: false, code: 0 };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 5000));
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(20000),
        headers: { 'User-Agent': 'tuna-hub-status-check', Accept: 'text/html,*/*' },
      });
      const body = (await res.text()).slice(0, 20000);
      // Netlify serves this page when a site is paused (e.g. out of credits)
      const paused = /site not available|this site has been paused/i.test(body);
      last = { ok: res.status < 400 && !paused, code: res.status };
    } catch (e) {
      last = { ok: false, code: 0, error: e.name === 'TimeoutError' ? 'timeout' : 'network error' };
    }
    if (last.ok) return last;
  }
  return last;
}

async function gh(path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'tuna-hub-build',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${init.method || 'GET'} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const prev = await fetch(`${SITE}/status.json`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {}), () => ({}));
const results = await Promise.all(projects.map((p) => check(p.url)));

let repos = [];
try {
  repos = await gh(`/users/${OWNER}/repos?per_page=100&type=owner`);
} catch (e) {
  log(`Could not list repos: ${e.message}`);
}
const repoByUrl = new Map(repos.map((r) => [norm(r.html_url), r]));

const tools = {};
projects.forEach((p, i) => {
  const r = results[i];
  const before = prev.tools && prev.tools[p.url];
  const repo = p.repo && repoByUrl.get(norm(p.repo));
  tools[p.url] = {
    ok: r.ok,
    code: r.code,
    ...(r.error ? { error: r.error } : {}),
    since: before && before.ok === r.ok && before.since ? before.since : now,
    ...(repo ? { createdAt: repo.created_at, pushedAt: repo.pushed_at } : {}),
  };
});
await writeFile(`${OUT}/status.json`, JSON.stringify({ checkedAt: now, tools }, null, 2));

const down = projects.filter((p) => !tools[p.url].ok);
log(`Status: ${projects.length - down.length}/${projects.length} online` + (down.length ? ` — down: ${down.map((p) => p.name).join(', ')}` : ''));

// ---------- 3. Home-screen shortcuts ----------
const manifest = JSON.parse(await readFile('manifest.webmanifest', 'utf8'));
const flagged = projects.filter((p) => p.shortcut);
if (flagged.length > MAX_SHORTCUTS) log(`Note: ${flagged.length} tools have "shortcut": true; Android only shows the first ${MAX_SHORTCUTS}.`);
manifest.shortcuts = [];
for (const p of flagged.slice(0, MAX_SHORTCUTS)) {
  const icon = `icons/tools/${slug(p)}.png`;
  manifest.shortcuts.push({
    name: p.name,
    short_name: p.name.length > 12 ? p.name.split(' ').slice(-1)[0] : p.name,
    description: p.description,
    url: `/go/?to=${encodeURIComponent(slug(p))}`,
    ...((await exists(icon)) ? { icons: [{ src: icon, sizes: '192x192', type: 'image/png' }] } : {}),
  });
}
await writeFile(`${OUT}/manifest.webmanifest`, JSON.stringify(manifest, null, 2));
log(`Shortcuts: ${manifest.shortcuts.map((s) => s.name).join(', ') || 'none'}`);

// ---------- 4. Repos with a live page that aren't on the hub ----------
const ignore = new Set(
  (await readFile('.github/hub-ignore.txt', 'utf8').catch(() => ''))
    .split('\n').map((l) => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean)
);
const onHub = (r) => {
  const urls = [r.homepage, `${SITE}/${r.name}/`].filter(Boolean).map(norm);
  return projects.some((p) => norm(p.repo) === norm(r.html_url) || urls.includes(norm(p.url)));
};
const missing = repos.filter((r) =>
  !r.fork && !r.archived && r.name.toLowerCase() !== `${OWNER}.github.io` &&
  !ignore.has(r.name.toLowerCase()) && (r.has_pages || r.homepage) && !onHub(r)
);
log(`Not on the hub: ${missing.map((r) => r.name).join(', ') || 'none'}`);

// ---------- 5. Issues ----------
if (DRY) {
  log('Dry run: no issues opened or closed.');
} else {
  const open = (await gh(`/repos/${REPO}/issues?state=open&per_page=100`))
    .filter((i) => !i.pull_request && i.user && i.user.login === 'github-actions[bot]');
  const find = (title) => open.find((i) => i.title === title);
  const close = async (issue, comment) => {
    await gh(`/repos/${REPO}/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body: comment }) });
    await gh(`/repos/${REPO}/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: 'completed' }) });
  };

  for (const p of projects) {
    const t = tools[p.url];
    const title = `Tool down: ${p.name}`;
    const issue = find(title);
    if (!t.ok && !issue) {
      const why = t.code ? `HTTP ${t.code}` : t.error || 'no response';
      await gh(`/repos/${REPO}/issues`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          body: `**${p.name}** didn't respond properly on ${now.slice(0, 16).replace('T', ' ')} UTC (${why}, 3 tries).\n\n` +
            `- Tool: ${p.url}\n` +
            (p.url.includes('netlify.app') ? '- It\'s on Netlify: check whether the site was paused for running out of credits.\n' : '') +
            `\nThis issue closes by itself once a later check finds it back online.\n\ncc @${OWNER}`,
        }),
      });
      log(`Opened issue: ${title}`);
    } else if (t.ok && issue) {
      await close(issue, `Back online (HTTP ${t.code}) as of ${now.slice(0, 16).replace('T', ' ')} UTC.`);
      log(`Closed issue: ${title}`);
    }
  }

  const title = 'Not on the hub yet';
  const issue = find(title);
  const body = missing.length
    ? `These repos have a live page but aren't in \`projects.json\`:\n\n` +
      missing.map((r) => `- [ ] **${r.name}**: ${r.homepage || `${SITE}/${r.name}/`}${r.description ? ` — ${r.description}` : ''}`).join('\n') +
      `\n\nAdd each one to \`projects.json\`, or list its name in \`.github/hub-ignore.txt\` to stop seeing it here. ` +
      `This issue updates itself after every check and closes when the list is empty.\n\ncc @${OWNER}`
    : '';
  if (missing.length && !issue) {
    await gh(`/repos/${REPO}/issues`, { method: 'POST', body: JSON.stringify({ title, body }) });
    log(`Opened issue: ${title}`);
  } else if (missing.length && issue && issue.body !== body) {
    await gh(`/repos/${REPO}/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ body }) });
    log(`Updated issue: ${title}`);
  } else if (!missing.length && issue) {
    await close(issue, 'Everything with a live page is on the hub now.');
    log(`Closed issue: ${title}`);
  }
}

if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, summary.map((s) => `- ${s}`).join('\n') + '\n');
