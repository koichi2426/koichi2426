// node render.mjs fetch                                   (needs GITHUB_TOKEN and GITHUB_USER)
// node render.mjs render <desktop|mobile> [shard/shards]   e.g. render mobile 2/3
// node render.mjs encode <desktop|mobile>
// node render.mjs stills <desktop|mobile> 1,4.5,9
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';
import { fetchStack } from './stack.mjs';

const ROOT = import.meta.dirname, DIST = join(ROOT, 'dist');
const FPS = 25, QUALITY = { desktop: '20', mobile: '20' };
const [stage, variant = 'desktop', arg] = process.argv.slice(2);
if (!QUALITY[variant]) throw new Error(`unknown variant ${variant}`);
const FRAMES = join(DIST, `frames-${variant}`), suffix = variant === 'desktop' ? '' : `-${variant}`;
await mkdir(FRAMES, { recursive: true });

// The graph shown on the profile itself. A token only counts what it may see (organisations behind SSO
// go missing), so the API total can be lower than what visitors read on the page.
async function publicCalendar(user) {
  const res = await fetch(`https://github.com/users/${encodeURIComponent(user)}/contributions`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text(), counts = new Map(), weeks = [];
  for (const [, id, text] of html.matchAll(/<tool-tip[^>]*\bfor="([^"]+)"[^>]*>([^<]*)</g)) counts.set(id, text.trim());
  const days = [...html.matchAll(/<td[^>]*\bdata-date="[^>]*>/g)].map(([tag]) => {
    const date = /data-date="([\d-]+)"/.exec(tag)[1], text = counts.get(/\bid="([^"]+)"/.exec(tag)?.[1]) ?? '';
    const n = /^No contributions/.test(text) ? 0 : parseInt(text.replace(/,/g, ''), 10);
    if (Number.isNaN(n)) throw new Error(`no count for ${date}`);
    return { date, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), contributionCount: n };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (days.length < 360) throw new Error(`only ${days.length} days`);
  for (const d of days) { if (d.weekday === 0 || !weeks.length) weeks.push({ contributionDays: [] }); weeks.at(-1).contributionDays.push(d); }
  return { totalContributions: days.reduce((s, d) => s + d.contributionCount, 0), weeks };
}

async function fetchData() {
  const { GITHUB_TOKEN, GITHUB_USER } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_USER) throw new Error('GITHUB_TOKEN and GITHUB_USER are required');
  async function gql(query, variables) {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { authorization: `bearer ${GITHUB_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json();
    if (!json.data?.user && !json.data?.node) throw new Error(`GitHub API ${res.status}: ${json.errors?.map(e => e.type).join() ?? json.message}`);
    return json.data;
  }
  const [{ user }, stack] = await Promise.all([
    gql('query($u:String!){user(login:$u){contributionsCollection{contributionCalendar{totalContributions weeks{contributionDays{date weekday contributionCount contributionLevel}}}}}}', { u: GITHUB_USER }),
    fetchStack(gql, GITHUB_USER),
  ]);
  const api = user.contributionsCollection.contributionCalendar;
  const calendar = await publicCalendar(GITHUB_USER).catch(e => { console.warn(`::warning::public graph unavailable (${e.message}); using the API`); return api; });
  console.log(`${calendar.totalContributions} contributions over ${calendar.weeks.length} weeks (API sees ${api.totalContributions})`);
  console.log(`${stack.repositories} repositories; ${stack.languages.slice(0, 8).map(l => `${l.name} ${(l.share * 100).toFixed(1)}%`).join(', ')}; ${stack.tech.map(t => t.name).join(', ')}`);
  await writeFile(join(DIST, 'calendar.json'), JSON.stringify(calendar));
  await writeFile(join(DIST, 'stack.json'), JSON.stringify(stack));
}

async function withPage(work) {
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff' };
  const server = createServer(async (req, rep) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try {
      const body = await readFile(join(ROOT, path === '/' ? 'index.html' : path));
      rep.writeHead(200, { 'content-type': MIME[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body);
    } catch { rep.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));

  const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
  if (!chrome) throw new Error('Chrome not found; set CHROME_PATH');
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: true, protocolTimeout: 600_000,
    args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(process.env.SOFTWARE || process.env.CI ? ['--use-angle=swiftshader', '--no-sandbox'] : [])],
  });
  try {
    const page = await browser.newPage();
    page.on('console', m => m.type() === 'error' && console.error('[page]', m.text()));
    page.on('pageerror', e => console.error('[page]', e));
    await page.goto(`http://127.0.0.1:${server.address().port}/?variant=${variant}`);
    await page.waitForFunction('window.ready', { timeout: 120_000 });
    await work(page, async (file, t, dt, n) => writeFile(file, Buffer.from(await page.evaluate((...a) => window.frame(...a), t, dt, n), 'base64')));
  } finally { await browser.close(); server.close(); }
}

if (stage === 'fetch') await fetchData();
else if (stage === 'stills') await withPage(async (_, shot) => {
  for (const t of arg.split(',')) await shot(join(DIST, `still-${t}.png`), +t, 1 / FPS, 14);
});
else if (stage === 'render') await withPage(async (page, shot) => {
  const [shard, shards] = (arg ?? '1/1').split('/').map(Number), total = Math.round(await page.evaluate('window.duration') * FPS), t0 = Date.now();
  for (let f = shard - 1, n = 0; f < total; f += shards, n++) {
    await shot(join(FRAMES, `${String(f).padStart(4, '0')}.png`), f / FPS, 1 / FPS, 14);
    if (n % 25 === 0) console.log(`${variant} ${arg ?? ''} frame ${f}/${total} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  }
  if (shard === 1) await shot(join(DIST, `contrib-run${suffix}-still.png`), 0, 0, 16);
  await writeFile(join(FRAMES, 'total'), String(total));
});
else if (stage === 'encode') {
  const files = (await readdir(FRAMES)).filter(f => f.endsWith('.png')).sort(), total = +await readFile(join(FRAMES, 'total'), 'utf8');
  const wanted = Array.from({ length: total }, (_, f) => `${String(f).padStart(4, '0')}.png`), missing = wanted.filter(f => !files.includes(f));
  if (missing.length) throw new Error(`${missing.length} of ${total} ${variant} frames are missing`);
  // Every frame is a keyframe: otherwise "nearly unchanged" pixels are reused, and slow fades leave stale blocks behind.
  execFileSync('img2webp', ['-loop', '0', '-kmin', '0', '-kmax', '1', '-lossy', '-q', process.env.QUALITY ?? QUALITY[variant], '-m', '4', '-d', String(1000 / FPS), ...wanted.map(f => join(FRAMES, f)), '-o', join(DIST, `contrib-run${suffix}.webp`)], { stdio: 'inherit' });
} else throw new Error('stage must be fetch, render, encode or stills');
