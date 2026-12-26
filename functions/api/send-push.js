// POST (header x-send-secret: env.SEND_SECRET) -> send Web Push to all subs
// POST {dry:true} -> configured only; subscription count needs the secret too.
// Env secrets (Pages): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SEND_SECRET, VAPID_SUBJECT(optional)
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const b64uToBytes=s=>{s=s.replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";const b=atob(s);return Uint8Array.from(b,c=>c.charCodeAt(0));};
const bytesToB64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const sha256Hex=async s=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(String(s))))]
  .map(x=>x.toString(16).padStart(2,"0")).join("");
// Issue 137: constant-time secret compare (hash both sides first).
export async function secretMatches(given,expected){
  if(!expected||!given)return false;
  const[a,b]=await Promise.all([sha256Hex(given),sha256Hex(expected)]);
  let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
// Issue 137: throttle failed secret guesses per IP (additive table).
async function secretGuessLimited(env,request){
  try{
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS send_secret_attempts (
      key_hash TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
    const ip=request.headers.get("cf-connecting-ip")||request.headers.get("x-forwarded-for")||"unknown";
    const key=await sha256Hex("ip:"+ip);
    const r=await env.DB.prepare("SELECT fails,updated_at FROM send_secret_attempts WHERE key_hash=?").bind(key).first();
    const fresh=r&&r.updated_at&&new Date(String(r.updated_at).replace(" ","T")+"Z")>new Date(Date.now()-3600e3);
    const n=fresh?(r.fails||0)+1:1;
    await env.DB.prepare(`INSERT INTO send_secret_attempts (key_hash,fails,updated_at) VALUES (?,?,datetime('now'))
      ON CONFLICT(key_hash) DO UPDATE SET fails=excluded.fails,updated_at=datetime('now')`).bind(key,n).run();
    return n>10;
  }catch(e){return false;}
}
async function hkdf(salt,ikm,info,len){
  const key=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},key,len*8));
}
// Issue 135: one JWT per push-service origin per broadcast, not per sub.
const jwtCache=new Map();
async function vapidJwt(endpoint,env){
  const aud=new URL(endpoint).origin;
  const cached=jwtCache.get(aud);
  if(cached&&cached.exp>Date.now()+600e3)return cached.jwt;
  const pub=b64uToBytes(env.VAPID_PUBLIC_KEY);
  const jwk={kty:"EC",crv:"P-256",x:bytesToB64u(pub.slice(1,33)),y:bytesToB64u(pub.slice(33,65)),d:env.VAPID_PRIVATE_KEY};
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const enc=o=>bytesToB64u(new TextEncoder().encode(JSON.stringify(o)));
  const exp=Math.floor(Date.now()/1000)+12*3600;
  const unsigned=enc({typ:"JWT",alg:"ES256"})+"."+enc({aud,exp,sub:env.VAPID_SUBJECT||"https://thebetceo-vcf-file.pages.dev"});
  const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,new TextEncoder().encode(unsigned));
  const jwt=unsigned+"."+bytesToB64u(sig);
  if(jwtCache.size>50)jwtCache.clear();
  jwtCache.set(aud,{jwt,exp:exp*1000});
  return jwt;
}
export async function encryptPayload(sub,payload){
  const receiverPub=b64uToBytes(sub.p256dh), auth=b64uToBytes(sub.auth);
  const eph=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const senderPub=new Uint8Array(await crypto.subtle.exportKey("raw",eph.publicKey));
  const recvKey=await crypto.subtle.importKey("raw",receiverPub,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:recvKey},eph.privateKey,256));
  const info=new Uint8Array([...new TextEncoder().encode("WebPush: info\0"),...receiverPub,...senderPub]);
  const ikm=await hkdf(auth,shared,info,32);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  const cek=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: aes128gcm\0"),16);
  const nonce=await hkdf(salt,ikm,new TextEncoder().encode("Content-Encoding: nonce\0"),12);
  const plain=new Uint8Array([...new TextEncoder().encode(payload),2]);
  const aes=await crypto.subtle.importKey("raw",cek,"AES-GCM",false,["encrypt"]);
  const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},aes,plain));
  const header=new Uint8Array(16+4+1+65);
  header.set(salt,0); new DataView(header.buffer).setUint32(16,4096); header[20]=65; header.set(senderPub,21);
  return new Uint8Array([...header,...cipher]);
}
// Issue 136: payload is capped well under the ~4KB push limit; TTL is
// per-event (urgent = 1-2h, owner/private = up to 24h), never blanket 24h.
export const PUSH_LIMITS={title:120,body:1000,url:500,tag:100};
export function buildPayload({title,body,url,tag}){
  const t=String(title||"TheBetCeo 📲").slice(0,PUSH_LIMITS.title);
  let b=String(body||"").slice(0,PUSH_LIMITS.body);
  const u=String(url||"/").slice(0,PUSH_LIMITS.url);
  const tg=tag?String(tag).slice(0,PUSH_LIMITS.tag):undefined;
  let payload=JSON.stringify({title:t,body:b,url:u,tag:tg});
  while(new TextEncoder().encode(payload).length>3500&&b.length>0){
    b=b.slice(0,Math.floor(b.length*0.8));
    payload=JSON.stringify({title:t,body:b,url:u,tag:tg});
  }
  return payload;
}
const clampTtl=(ttl,fallback)=>Math.min(86400,Math.max(60,Math.round(+ttl)||fallback));
async function ensureSubsTable(env){
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
}
// Issue 135: bounded concurrency (20) + 10s per-endpoint timeout, so one
// hung push service can never stall the whole broadcast.
async function deliverAll(env,subs,payload,ttlSeconds){
  let sent=0,failed=0,removed=0;const statuses=[];const statusCounts={};
  let next=0;
  async function worker(){
    while(next<subs.length){
      const sub=subs[next++];
      const host=(()=>{try{return new URL(sub.endpoint).host}catch{return "bad"}})();
      try{
        const jwt=await vapidJwt(sub.endpoint,env);
        const bodyBytes=await encryptPayload(sub,payload);
        const r=await fetch(sub.endpoint,{method:"POST",
          signal:AbortSignal.timeout(10000),
          headers:{"content-type":"application/octet-stream","content-encoding":"aes128gcm",
            ttl:String(ttlSeconds),urgency:"high",
            authorization:"vapid t="+jwt+", k="+env.VAPID_PUBLIC_KEY},body:bodyBytes});
        const respText=(await r.text().catch(()=>"")).slice(0,200);
        statusCounts[r.status]=(statusCounts[r.status]||0)+1;
        if(statuses.length<20)statuses.push({host,status:r.status,resp:respText});
        if(r.status===404||r.status===410){
          await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(sub.endpoint).run();removed++;
        }else if(r.ok||r.status===201)sent++;else failed++;
      }catch(e){
        failed++;statusCounts[0]=(statusCounts[0]||0)+1;
        if(statuses.length<20)statuses.push({host,status:0,resp:String(e).slice(0,200)});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(20,subs.length)},worker));
  return {sent,failed,removed,subscriptions:subs.length,statuses,statusCounts};
}
// Push to ONE user's own subscribed phone(s), tagged with their WhatsApp
// number when they turned notifications on.
export async function sendUserPushDetailed(env,phone,{title,body,url,tag,ttlSeconds}={}){
  const empty={sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:false};
  if(!env.DB||!phone)return empty;
  if(!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return empty;
  await ensureSubsTable(env);
  const {results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE phone=?").bind(phone).all();
  const payload=buildPayload({title,body,url:url||"/#premium",tag});
  return {...(await deliverAll(env,results,payload,clampTtl(ttlSeconds,86400))),configured:true};
}
export async function sendUserPush(env,phone,opts={}){
  return (await sendUserPushDetailed(env,phone,opts)).sent;
}
// Security alerts go ONLY to Diana's own subscription (tagged with her number
// when she logs into admin), never to normal users.
export async function sendOwnerPush(env,{title,body,url,ttlSeconds}={}){
  return sendUserPush(env,"+2347069260719",{title,body,url:url||"/admin",ttlSeconds:ttlSeconds??86400});
}
export async function sendOwnerPushDetailed(env,{title,body,url,ttlSeconds}={}){
  return sendUserPushDetailed(env,"+2347069260719",{title,body,url:url||"/admin",ttlSeconds:ttlSeconds??86400});
}
// Broadcast to everyone (audience "all") or Premium members only
// (audience "premium"). Returns {sent,failed,removed,subscriptions,...}.
export async function sendBroadcastPush(env,{audience="all",title,body,url,tag,ttlSeconds}={}){
  if(!env.DB||!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)
    return {sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:false};
  await ensureSubsTable(env);
  let results;
  if(audience==="premium"){
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    ({results}=await env.DB.prepare("SELECT s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN premium p ON p.phone=s.phone").all());
  }else{
    ({results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions").all());
  }
  const payload=buildPayload({title,body,url,tag});
  return {...(await deliverAll(env,results,payload,clampTtl(ttlSeconds,7200))),configured:true};
}
export async function onRequest({request,env}){
  if(request.method!=="POST") return json({error:"method not allowed"},405);
  if(!env.DB) return json({error:"database not bound yet"},503);
  // Issue 138: explicit JSON null/array/string is a 400, not a 500.
  // (An empty body still means "send the default drop message".)
  let body={};
  const text=await request.text().catch(()=>"");
  if(text.trim()){
    try{body=JSON.parse(text);}catch{return json({error:"bad json"},400);}
    if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
  }
  await ensureSubsTable(env);
  const configured=Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.SEND_SECRET);
  const authed=await secretMatches(request.headers.get("x-send-secret"),env.SEND_SECRET);
  if(body.dry){ // Issue 137: counts only with the secret.
    if(!authed)return json({dry:true,configured});
    const cnt=await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
    return json({dry:true,configured,subscriptions:cnt?.n??0});
  }
  if(!configured) return json({error:"push secrets not set yet",configured:false},503);
  if(!authed){
    if(await secretGuessLimited(env,request))return json({error:"too many attempts"},429);
    return json({error:"unauthorized"},401);
  }
  // Issue 136: oversize manual broadcasts get a clear error up front.
  if(String(body.title||"").length>PUSH_LIMITS.title||String(body.body||"").length>PUSH_LIMITS.body)
    return json({error:"title max "+PUSH_LIMITS.title+" chars, body max "+PUSH_LIMITS.body+" chars"},400);
  const r=await sendBroadcastPush(env,{audience:body.premiumOnly?"premium":"all",
    title:body.title||"TheBetCeo 📲",
    body:body.body||"New contacts are ready\nDownload is now available for everyone",
    url:body.url||"/#download",tag:body.tag,ttlSeconds:body.ttlSeconds});
  return json({ok:true,sent:r.sent,failed:r.failed,removed:r.removed,
    subscriptions:r.subscriptions,statuses:r.statuses,statusCounts:r.statusCounts});
}
