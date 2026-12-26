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
    location: { search, pathname },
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

// /owner and /admin always open full site owner mode (install page only on ?install=1)
assert.match(owner, /if\(!install\)\{\s*location\.replace\("\/\?owner=1"/);
assert.match(owner, /install.*==="1"/);
assert.match(admin, /location\.replace\("\/\?owner=1"/);
assert.doesNotMatch(admin, /location\.replace\("\/owner"/);
// Installed app launches straight into owner mode
assert.equal(manifest.start_url, '/?owner=1');
console.log('owner-link.test.mjs OK');
