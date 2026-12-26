import assert from 'node:assert';
import fs from 'node:fs';
import vm from 'node:vm';
const base = new URL('../', import.meta.url);
const read = f => fs.readFileSync(new URL(f, base), 'utf8');
const index = read('index.html'), owner = read('owner.html'), admin = read('admin.html');
const manifest = JSON.parse(read('manifest-admin.json'));

// Head owner-detection script = first script that sets __tbcOwner
const headScript = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(m => m[1]).find(s => s.includes('__tbcOwner') && s.includes('tbc-owner-mode'));
assert.ok(headScript, 'head owner script exists');
// Inline header swap must sit right after </header>, before sponsored section
const swapAt = index.indexOf('a.textContent="⭐ Admin"');
assert.ok(swapAt > 0 && swapAt < index.indexOf('id="sponsored"'), 'star swap is immediate, not end-of-page');

function run({ search = '', pathname = '/', standalone = false, stored = false, cookie = '' }) {
  const store = stored ? { 'tbc-owner-mode': '1' } : {};
  const classes = new Set();
  const manifestEl = { href: 'manifest.json' };
  const titleEl = { content: '' };
  const ctx = {
    URLSearchParams, console,
    location: { search, pathname }, history:{replaceState:(a,b,u)=>{ctx.__replaced=u;}},
    navigator: { standalone },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    document: {
      cookie, title: '',
      documentElement: { classList: { add: c => classes.add(c) } },
      getElementById: id => id === 'app-manifest' ? manifestEl : null,
      querySelector: () => titleEl,
    },
  };
  ctx.window = { matchMedia: () => ({ matches: standalone }) };
  vm.createContext(ctx); vm.runInContext(headScript, ctx);
  return { owner: ctx.window.__tbcOwner, store, manifestEl, title: ctx.document.title, classes };
}
// Fresh device via /owner or /admin redirect target
assert.equal(run({ search: '?owner=1' }).owner, true, 'fresh ?owner=1 shows star');
assert.equal(run({ pathname: '/owner' }).owner, true);
assert.equal(run({ pathname: '/admin' }).owner, true);
// Installed owner app: query dropped by navigation, stored flag rescues it
assert.equal(run({ standalone: true, stored: true }).owner, true, 'installed owner app persistent');
assert.equal(run({ standalone: true, cookie: 'tbc-owner=1' }).owner, true, 'cookie flag rescues');
// Normal users never get the star
assert.equal(run({}).owner, false, 'normal browser no star');
assert.equal(run({ standalone: true }).owner, false, 'normal installed app no star');
assert.equal(run({ stored: true }).owner, false, 'browser / after owner visit stays normal');
// Owner run persists flag + admin manifest/title
const r = run({ search: '?owner=1' });
assert.equal(r.store['tbc-owner-mode'], '1');
assert.equal(r.manifestEl.href, 'manifest-admin.json');
assert.match(r.title, /⭐ Admin/);

// PERMANENT home-screen fix: /owner serves the site directly (middleware,
// no redirect), so iOS saves /owner + admin title/manifest. Installed app
// storage is separate from Safari, so pathname itself must carry owner mode.
const mw = read('functions/_middleware.js');
assert.match(mw, /url\.pathname==="\/owner"/);
assert.match(mw, /manifest-admin\.json/);
assert.match(mw, /apple-mobile-web-app-title" content="TheBetCeo ⭐ Admin"/);
assert.doesNotMatch(owner, /location\.replace/, 'owner install page never redirects');
assert.match(owner, /href="\/owner"/);
assert.match(admin, /location\.replace\("\/owner"/);
// ?owner=1 rewrites address bar to /owner before Add to Home Screen
assert.match(index, /history\.replaceState\(null,"","\/owner"/);
// Installed app launches /owner itself; distinct id from normal app
assert.equal(manifest.start_url, '/owner');
assert.equal(manifest.id, '/owner');
assert.equal(manifest.scope, '/');
const normal = JSON.parse(read('manifest.json'));
assert.equal(normal.start_url, '/');assert.notEqual(normal.id, manifest.id);
// README link + install steps
const readme = read('README.md');
assert.match(readme, /thebetceo-vcf-file\.pages\.dev\/owner/);
assert.match(readme, /delete any old TheBetCeo icon/i);
console.log('owner-link.test.mjs OK');
