// Owner home-screen fix (permanent): /owner and /admin serve the full
// site DIRECTLY at that address — no redirect to /?owner=1.
// Why: iOS Add to Home Screen saves the current page URL + the
// apple-mobile-web-app-title/manifest it sees on THAT page, and the
// installed app has separate storage from Safari. The old redirect
// landed on the normal page (normal manifest, start_url "/"), so the
// saved icon opened the normal site with no star. Now the saved URL is
// /owner itself, the HTML already carries the ⭐ Admin title + admin
// manifest from the server, and pathname /owner = owner mode on every
// launch, storage or no storage.
// Audit fix (Issue 105): rewriting is pattern-based (attribute order /
// quoting changes in index.html no longer silently break the owner
// manifest+title), only GET/HEAD are served, and the
// x-owner-rewrite header reports ok/partial so a deployment check can
// catch a rewrite that stopped matching.
// Round-2 Issue 99: ok means ALL FOUR rewrites landed (a missing og:url
// used to pass at 3/4); og:url is derived from the request origin so
// preview deployments share their own /owner, not production's.
// /owner?install=1 intentionally passes through to owner.html, the
// install-instructions page (it tells Diana to install FROM /owner,
// never from the instructions page) — that bypass is by design.
import {isSignedAdminSessionToken,sha256} from "./api/security.js";
// APK review-only (owner 2026-12-29): the Android app is NOT public yet.
// The file stays in the deployment for Diana's review, but this gate
// serves it (and its version file) only to a request carrying a valid
// Admin session (the x-admin-token header the Admin panel sends after
// PIN unlock, or the admin session cookie). Everybody else gets 404,
// exactly as if the APK was not there. Remove this gate only when
// Diana says the APK goes public.
async function adminOk(ctx){
  const h=ctx.request.headers.get("x-admin-token")||"";
  const c=(ctx.request.headers.get("cookie")||"").match(/(?:^|;\s*)tbc-admin-session=([0-9a-f]{64})(?:;|$)/);
  const token=h||(c?c[1]:"");
  if(!/^[0-9a-f]{64}$/.test(token))return false;
  if(await isSignedAdminSessionToken(ctx.env,token))return true;
  try{
    const row=await ctx.env.DB.prepare("SELECT expires_at FROM admin_sessions WHERE token_hash=?").bind(await sha256(token)).first();
    return !!row&&new Date(String(row.expires_at).replace(" ","T")+"Z")>new Date();
  }catch(e){return false;}
}
export async function onRequest(ctx){
  const url=new URL(ctx.request.url);
  // Notes, tests and job files are for the code, not for visitors.
  if(/^\/(tests|\.github|migrations|data)(\/|$)|^\/(LOCKED-NOTES\.md|README\.md|wrangler\.toml|CLAUDE\.md)$/i.test(url.pathname))
    return new Response("Not found",{status:404,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"}});
  if(/^\/app(\/|$)/i.test(url.pathname)||url.pathname.toLowerCase()==="/app-version.json"){
    if(!(await adminOk(ctx)))
      return new Response("Not found",{status:404,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store","x-robots-tag":"noindex, nofollow"}});
    const res=await ctx.next();
    const headers=new Headers(res.headers);
    headers.set("cache-control","no-store");
    headers.set("x-robots-tag","noindex, nofollow");
    return new Response(res.body,{status:res.status,headers});
  }
  const path=url.pathname.toLowerCase().replace(/\/$/,""); // /Owner is /owner too
  const ownerPath=path==="/owner"||path==="/admin";
  if(!ownerPath)return ctx.next();
  // The page itself reads the address, so an odd spelling goes to the real one.
  if(url.pathname!==url.pathname.toLowerCase())return Response.redirect(url.origin+path+url.search,302);
  // The install page belongs to /owner alone.
  if(path==="/owner"&&url.searchParams.get("install")==="1")return ctx.next();
  if(ctx.request.method!=="GET"&&ctx.request.method!=="HEAD")
    return new Response("method not allowed",{status:405,headers:{allow:"GET, HEAD"}});
  if(!ctx.env.ASSETS)return ctx.next();
  const asset=await ctx.env.ASSETS.fetch(new URL("/",url.origin));
  if(!asset.ok)return ctx.next();
  let html=await asset.text();
  let rewrites=0;
  const sub=(re,replacement)=>{const next=html.replace(re,replacement);
    if(next!==html){rewrites++;html=next;}};
  sub(/<link\b[^>]*\brel\s*=\s*(["'])manifest\1[^>]*>/i,
      '<link rel="manifest" href="/manifest-admin.json" id="app-manifest">');
  sub(/<meta\b[^>]*\bname\s*=\s*(["'])apple-mobile-web-app-title\1[^>]*>/i,
      '<meta name="apple-mobile-web-app-title" content="TheBetCeo ⭐ Admin">');
  sub(/<title\b[^>]*>[^<]*<\/title>/i,"<title>TheBetCeo ⭐ Admin</title>");
  sub(/(<meta\b[^>]*\bproperty\s*=\s*(["'])og:url\2[^>]*\bcontent\s*=\s*(["']))[^"']*(\3)/i,
      "$1"+url.origin+"/owner$4");
  const headers={
    "content-type":"text/html; charset=utf-8",
    "cache-control":"no-store",
    "x-robots-tag":"noindex, nofollow",
    "x-content-type-options":"nosniff",
    "x-owner-rewrite":rewrites===4?"ok":"partial:"+rewrites,
  };
  return new Response(ctx.request.method==="HEAD"?null:html,{headers});
}
