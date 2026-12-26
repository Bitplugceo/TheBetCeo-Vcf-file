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
export async function onRequest(ctx){
  const url=new URL(ctx.request.url);
  const ownerPath=url.pathname==="/owner"||url.pathname==="/owner/"||
                  url.pathname==="/admin"||url.pathname==="/admin/";
  if(!ownerPath||url.searchParams.get("install")==="1")return ctx.next();
  if(!ctx.env.ASSETS)return ctx.next();
  const asset=await ctx.env.ASSETS.fetch(new URL("/",url.origin));
  if(!asset.ok)return ctx.next();
  let html=await asset.text();
  html=html
    .replace('<link rel="manifest" href="manifest.json" id="app-manifest">',
             '<link rel="manifest" href="/manifest-admin.json" id="app-manifest">')
    .replace('<meta name="apple-mobile-web-app-title" content="TheBetCeo 📲">',
             '<meta name="apple-mobile-web-app-title" content="TheBetCeo ⭐ Admin">')
    .replace("<title>TheBetCeo 📲</title>","<title>TheBetCeo ⭐ Admin</title>")
    .replace('<meta property="og:url" content="https://thebetceo-vcf-file.pages.dev/">',
             '<meta property="og:url" content="https://thebetceo-vcf-file.pages.dev/owner">');
  return new Response(html,{headers:{
    "content-type":"text/html; charset=utf-8",
    "cache-control":"no-store",
    "x-robots-tag":"noindex, nofollow",
    "x-content-type-options":"nosniff",
  }});
}
