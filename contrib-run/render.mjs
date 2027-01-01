// Usage: GITHUB_TOKEN=... GITHUB_USER=... node render.mjs [--stills 1,4.5,9]
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import puppeteer from 'puppeteer-core';
import { fetchStack } from './stack.mjs';

const ROOT = import.meta.dirname, DIST = join(ROOT, 'dist'), FRAMES = join(DIST, 'frames');
const FPS = 25, QUALITY = process.env.QUALITY ?? '50';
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
const calendar = user.contributionsCollection.contributionCalendar;
console.log(`${stack.repositories} repositories; ${stack.languages.slice(0, 8).map(l => `${l.name} ${(l.share * 100).toFixed(1)}%`).join(', ')}; ${stack.tech.map(t => t.name).join(', ')}`);
await rm(FRAMES, { recursive: true, force: true });
await mkdir(FRAMES, { recursive: true });
await writeFile(join(DIST, 'calendar.json'), JSON.stringify(calendar));
await writeFile(join(DIST, 'stack.json'), JSON.stringify(stack));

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
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction('window.ready', { timeout: 120_000 });
  const shot = async (file, t, dt, n) => writeFile(file, Buffer.from(await page.evaluate((...a) => window.frame(...a), t, dt, n), 'base64'));

  const i = process.argv.indexOf('--stills');
  if (i > 0) {
    for (const t of process.argv[i + 1].split(',')) await shot(join(DIST, `still-${t}.png`), +t, 1 / FPS, 14);
  } else {
    const total = Math.round(await page.evaluate('window.duration') * FPS), files = [], t0 = Date.now();
    for (let f = 0; f < total; f++) {
      const file = join(FRAMES, `${String(f).padStart(4, '0')}.png`);
      await shot(file, f / FPS, 1 / FPS, 14); files.push(file);
      if (f % 50 === 0) console.log(`frame ${f}/${total} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
    await shot(join(DIST, 'contrib-run-still.png'), 0, 0, 16);
    execFileSync('img2webp', ['-loop', '0', '-lossy', '-q', QUALITY, '-m', '4', '-d', String(1000 / FPS), ...files, '-o', join(DIST, 'contrib-run.webp')], { stdio: 'inherit' });
  }
} finally { await browser.close(); server.close(); }
