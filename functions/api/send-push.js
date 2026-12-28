// POST (header x-send-secret: env.SEND_SECRET) -> send Web Push to all subs
// POST {dry:true} -> configured only; subscription count needs the secret too.
// Env secrets (Pages): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SEND_SECRET, VAPID_SUBJECT(optional)
import {ensureOnce} from "./ensure-cache.js";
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
// Issue 137 + round-2 121/132: throttle failed secret guesses per IP on
// EVERY branch that checks the secret (send-push dry/POST, notify-cron
// GET/POST share this one budget). The increment is a single atomic
// upsert with a FIXED window start: concurrent guesses cannot overwrite
// each other's count, and spaced guesses cannot slide the window forever.
export async function secretGuessLimited(env,request){
  try{
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS send_secret_attempts (
      key_hash TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      window_started_at TEXT)`).run();
    try{await env.DB.prepare(
      "ALTER TABLE send_secret_attempts ADD COLUMN window_started_at TEXT").run();}catch(e){}
    const ip=request.headers.get("cf-connecting-ip")||"unknown";
    const key=await sha256Hex("ip:"+ip);
    const nowS=new Date().toISOString().slice(0,19).replace("T"," ");
    const windowStartS=new Date(Date.now()-3600e3).toISOString().slice(0,19).replace("T"," ");
    const row=await env.DB.prepare(
      `INSERT INTO send_secret_attempts (key_hash,fails,updated_at,window_started_at)
       VALUES (?,1,?,?)
       ON CONFLICT(key_hash) DO UPDATE SET
         fails=CASE WHEN COALESCE(window_started_at,updated_at)<=? THEN 1 ELSE fails+1 END,
         window_started_at=CASE WHEN COALESCE(window_started_at,updated_at)<=?
           THEN ? ELSE COALESCE(window_started_at,updated_at) END,
         updated_at=?
       RETURNING fails`)
      .bind(key,nowS,nowS,windowStartS,windowStartS,nowS,nowS).first();
    return (row?.fails||0)>10;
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
  // Round-2 134: the cache is keyed by origin AND a fingerprint of the
  // current VAPID public key + subject, so rotating keys in a warm
  // isolate can never pair an old signature with the new public key.
  const fingerprint=await sha256Hex(String(env.VAPID_PUBLIC_KEY||"")+"|"+
    String(env.VAPID_SUBJECT||"")+"|"+String(env.VAPID_PRIVATE_KEY||""));
  const cacheKey=aud+"|"+fingerprint;
  const cached=jwtCache.get(cacheKey);
  if(cached&&cached.exp>Date.now()+600e3)return cached.jwt;
  const pub=b64uToBytes(env.VAPID_PUBLIC_KEY);
  const jwk={kty:"EC",crv:"P-256",x:bytesToB64u(pub.slice(1,33)),y:bytesToB64u(pub.slice(33,65)),d:env.VAPID_PRIVATE_KEY};
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const enc=o=>bytesToB64u(new TextEncoder().encode(JSON.stringify(o)));
  const exp=Math.floor(Date.now()/1000)+3600; // 1h JWT; signing is cheap
  const unsigned=enc({typ:"JWT",alg:"ES256"})+"."+enc({aud,exp,sub:env.VAPID_SUBJECT||"https://thebetceo-vcf-file.pages.dev"});
  const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,new TextEncoder().encode(unsigned));
  const jwt=unsigned+"."+bytesToB64u(sig);
  if(jwtCache.size>50)jwtCache.clear();
  jwtCache.set(cacheKey,{jwt,exp:exp*1000});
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
// Round-2 131: slice by code points (never split an emoji into a lone
// surrogate) and strip any lone surrogates already in the input.
const cleanText=v=>String(v??"").replace(
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,"�");
const slicePoints=(v,n)=>[...cleanText(v)].slice(0,n).join("");
function tagFor(tag){
  if(!tag)return undefined;
  const t=cleanText(tag);
  if([...t].length<=PUSH_LIMITS.tag)return t;
  // Distinct long keys must not collide on a 100-char truncation (they
  // would replace each other's notification): readable prefix + hash.
  let h=1469598103934665603n;
  for(const byte of new TextEncoder().encode(t)){
    h^=BigInt(byte);h=(h*1099511628211n)&((1n<<64n)-1n);
  }
  return slicePoints(t,80)+":"+h.toString(16).padStart(16,"0");
}
export function buildPayload({title,body,url,tag}){
  const t=""; // body-only notifications: no title ever (Diana 2026-12-26)
  let b=slicePoints(body||"",PUSH_LIMITS.body);
  const u=slicePoints(url||"/",PUSH_LIMITS.url);
  const tg=tagFor(tag);
  let payload=JSON.stringify({title:t,body:b,url:u,tag:tg});
  if([...String(body||"")].length>[...b].length)b=b.replace(/\s+\S*$/u,"")+"…"; // cut at a word
  payload=JSON.stringify({title:t,body:b,url:u,tag:tg});
  while(new TextEncoder().encode(payload).length>3500&&b.length>0){
    b=slicePoints(b,Math.floor([...b].length*0.8));
    payload=JSON.stringify({title:t,body:b,url:u,tag:tg});
  }
  return payload;
}
const clampTtl=(ttl,fallback)=>Math.min(86400,Math.max(60,Math.round(+ttl)||fallback));
// The owner's own phones carry their own mark (owner=1). It is not the
// number on the phone: a member who logs in on it can not wipe the mark.
const pushTableEnsured=new WeakMap();
export function ensurePushTable(db){return ensureOnce(pushTableEnsured,db,ensurePushTableOnce);}
async function ensurePushTableOnce(db){
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  for(const col of ["phone TEXT","last_seen TEXT","owner INTEGER NOT NULL DEFAULT 0"])
    try{await db.prepare("ALTER TABLE push_subscriptions ADD COLUMN "+col).run();}catch(e){}
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_phone ON push_subscriptions(phone)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_last_seen ON push_subscriptions(last_seen)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_owner ON push_subscriptions(owner) WHERE owner=1").run();
  await db.prepare("UPDATE push_subscriptions SET owner=1 WHERE phone='+2347069260719' AND owner=0").run();
}
const ensureSubsTable=env=>ensurePushTable(env.DB);
// Round-2 126: canonical endpoint form (lowercase scheme/host, default
// port and fragment dropped) — the same form subscribe.js stores, so
// legacy variant rows can never double-notify one device.
export function canonicalEndpoint(raw){
  try{
    const u=new URL(String(raw||""));
    if(u.protocol!=="https:"||u.username||u.password)return null;
    u.hash="";
    return u.toString();
  }catch(e){return null;}
}
// Issue 135: bounded concurrency (20) + 10s per-endpoint timeout, so one
// hung push service can never stall the whole broadcast.
// LOCKED (owner 2026-12-27): one message reaches a phone ONCE. Who has it is
// written down in groups of 25 while sending, so a repeat after a fault (or
// after the server's own limit per run) goes only to the phones that still
// miss it. "left" says how many were not tried in this run.
const PUSH_HOSTS=new Set(["web.push.apple.com","fcm.googleapis.com",
  "android.googleapis.com","updates.push.services.mozilla.com"]);
export const pushHostOk=h=>PUSH_HOSTS.has(h)||h.endsWith(".notify.windows.com");
const deliveriesReady=new WeakMap();
const ensureDeliveries=db=>ensureOnce(deliveriesReady,db,async d=>{await d.prepare(
  "CREATE TABLE IF NOT EXISTS notify_deliveries (event_key TEXT NOT NULL, endpoint TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (event_key,endpoint))").run();});
async function deliverAll(env,rawSubs,payload,ttlSeconds,eventKey){
  // Dedupe variant rows of one endpoint before sending (126).
  const seen=new Set(),subs=[];
  if(eventKey){
    await ensureDeliveries(env.DB);
    const {results}=await env.DB.prepare("SELECT endpoint FROM notify_deliveries WHERE event_key=?").bind(eventKey).all();
    for(const r of results)seen.add(r.endpoint);
  }
  const before=seen.size;
  for(const sub of rawSubs||[]){
    const key=canonicalEndpoint(sub.endpoint);
    if(!key){ // legacy non-https/credentialed endpoint: prune, never fetch
      await env.DB.prepare(
        "DELETE FROM push_subscriptions WHERE endpoint=? AND p256dh=? AND auth=?")
        .bind(sub.endpoint,sub.p256dh,sub.auth).run().catch(()=>{});
      continue;
    }
    if(seen.has(key)||(!env.DB._db&&!pushHostOk(new URL(key).hostname)))continue;
    seen.add(key);subs.push({...sub,endpoint:key,_rawEndpoint:sub.endpoint});
  }
  let sent=0,failed=0,removed=0;const statuses=[];const statusCounts={};
  let next=0,left=0,stopped=false,got=[];const refused=[];
  const remember=async()=>{const part=got;got=[];
    if(eventKey&&part.length)await env.DB.prepare("INSERT OR IGNORE INTO notify_deliveries (event_key,endpoint) SELECT ?,value FROM json_each(?)")
      .bind(eventKey,JSON.stringify(part)).run().catch(e=>console.error("delivery list failed",e));};
  // Round-2 133: cleanup deletes ONLY the exact row that was attempted
  // (endpoint+keys) — a fresh re-subscription of the same endpoint with
  // new keys during the broadcast survives. The stored row may still be
  // a legacy variant form, so match on keys + canonical equivalence in
  // SQL is impossible; delete by keys with either endpoint form.
  const pruneAttempted=async(sub,rawEndpoint)=>{
    const r=await env.DB.prepare(
      "DELETE FROM push_subscriptions WHERE endpoint IN (?,?) AND p256dh=? AND auth=?")
      .bind(sub.endpoint,rawEndpoint||sub.endpoint,sub.p256dh,sub.auth).run()
      .catch(()=>null);
    return !!(r?.meta?.changes);
  };
  async function worker(){
    while(next<subs.length&&!stopped){
      const sub=subs[next++];
      const host=(()=>{try{return new URL(sub.endpoint).host}catch{return "bad"}})();
      let jwt;
      try{jwt=await vapidJwt(sub.endpoint,env);}
      catch(e){ // config/signing failure: not this subscription's fault
        failed++;statusCounts[0]=(statusCounts[0]||0)+1;
        if(statuses.length<20)statuses.push({host,status:0,resp:String(e).slice(0,200)});
        continue;
      }
      let bodyBytes;
      try{bodyBytes=await encryptPayload(sub,payload);}
      catch(e){
        // Round-2 127: keys that cannot encrypt (invalid P-256 point)
        // are pruned once instead of failing every broadcast forever.
        if(await pruneAttempted(sub,sub._rawEndpoint))removed++;
        else failed++;
        statusCounts[0]=(statusCounts[0]||0)+1;
        if(statuses.length<20)statuses.push({host,status:0,resp:"invalid subscription keys — pruned"});
        continue;
      }
      try{
        const r=await fetch(sub.endpoint,{method:"POST",redirect:"manual",
          signal:AbortSignal.timeout(10000),
          headers:{"content-type":"application/octet-stream","content-encoding":"aes128gcm",
            ttl:String(ttlSeconds),urgency:"high",
            authorization:"vapid t="+jwt+", k="+env.VAPID_PUBLIC_KEY},body:bodyBytes});
        const respText=(await r.text().catch(()=>"")).slice(0,200);
        statusCounts[r.status]=(statusCounts[r.status]||0)+1;
        if(statuses.length<20)statuses.push({host,status:r.status,resp:respText});
        if(r.status===404||r.status===410){
          if(await pruneAttempted(sub,sub._rawEndpoint))removed++;
        }else if(r.ok||r.status===201){sent++;got.push(sub.endpoint);if(got.length>=25)await remember();}else{failed++;if(r.status===400||r.status===403)refused.push(sub.endpoint);}
      }catch(e){
        // The server may only open so many connections in one run: stop here,
        // the rest goes out in the next run. That is no fault of a phone.
        if(/too many subrequests/i.test(String(e))){stopped=true;left++;continue;}
        failed++;statusCounts[0]=(statusCounts[0]||0)+1;
        if(statuses.length<20)statuses.push({host,status:0,resp:String(e).slice(0,200)});
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(20,subs.length)},worker));
  await remember();
  // A phone that refuses on 3 different days is gone. Only when other phones
  // took the same message: a fault of our own keys must delete nobody.
  if(refused.length&&sent){try{
    try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN bad INTEGER NOT NULL DEFAULT 0").run();
      await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN bad_at TEXT").run();}catch(e){}
    await env.DB.prepare("UPDATE push_subscriptions SET bad=CASE WHEN COALESCE(last_seen,'')>COALESCE(bad_at,'') THEN 1 ELSE bad+1 END,bad_at=datetime('now') WHERE endpoint IN (SELECT value FROM json_each(?)) AND COALESCE(bad_at,'')<datetime('now','-20 hours')").bind(JSON.stringify(refused)).run();
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE bad>=3").run();
  }catch(e){}}
  left+=subs.length-next;
  return {sent,failed,removed,left,already:before,subscriptions:subs.length+before,statuses,statusCounts};
}
// Push to ONE user's own subscribed phone(s), tagged with their WhatsApp
// number when they turned notifications on.
export async function sendUserPushDetailed(env,phone,{title,body,url,tag,ttlSeconds,eventKey}={}){
  const empty={sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:false};
  if(!env.DB||!phone)return empty;
  if(!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return empty;
  await ensureSubsTable(env);
  const {results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE phone=?").bind(phone).all();
  const payload=buildPayload({title,body,url:url||"/#premium",tag});
  return {...(await deliverAll(env,results,payload,clampTtl(ttlSeconds,86400),eventKey)),configured:true};
}
export async function sendUserPush(env,phone,opts={}){
  return (await sendUserPushDetailed(env,phone,opts)).sent;
}
// LOCKED (owner 2026-12-27): payments, tasks, reviews, ads and security
// alerts go ONLY to the owner's own phones, never to a normal user.
export async function sendOwnerPush(env,{title,body,url,ttlSeconds}={}){
  return (await sendOwnerPushDetailed(env,{title,body,url,ttlSeconds})).sent;
}
export async function sendOwnerPushDetailed(env,{title,body,url,tag,ttlSeconds,eventKey,only}={}){
  const empty={sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:false};
  if(!env.DB||!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return empty;
  await ensureSubsTable(env);
  const {results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE owner=1 OR phone='+2347069260719'").all();
  return {...(await deliverAll(env,only?results.filter(r=>r.endpoint===only):results,
    buildPayload({title,body,url:url||"/admin",tag}),clampTtl(ttlSeconds,86400),eventKey)),configured:true};
}
// Who is in a group. The owner's own phones are never "not Premium".
export const PUSH_GROUPS={premium:"JOIN premium p ON p.phone=s.phone",
  free:"LEFT JOIN premium p ON p.phone=s.phone WHERE p.phone IS NULL AND s.phone IS NOT NULL AND s.phone<>'+2347069260719' AND s.owner=0"};
// Broadcast to everyone (audience "all"), Premium members only ("premium"),
// logged-in people who are not Premium ("free"), or the people of one save
// reminder ("save:<time>", see save-reminder.js). Returns {sent,failed,removed,subscriptions,...}.
export async function sendBroadcastPush(env,{audience="all",title,body,url,tag,ttlSeconds,eventKey}={}){
  if(!env.DB||!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)
    return {sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:false};
  const save=/^save:(.+)$/.exec(audience)?.[1];
  if(!save&&!["all","premium","free"].includes(audience))
    return {sent:0,failed:0,removed:0,subscriptions:0,statuses:[],statusCounts:{},configured:true,error:"unknown audience"};
  await ensureSubsTable(env);
  let results;
  if(save){
    ({results}=await env.DB.prepare("SELECT s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN save_reminders r ON r.phone=s.phone WHERE r.told_at=? AND (r.saved_at IS NULL OR r.saved_at<r.told_at) ORDER BY s.rowid DESC").bind(save).all());
  }else if(audience!=="all"){
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    ({results}=await env.DB.prepare("SELECT s.endpoint,s.p256dh,s.auth FROM push_subscriptions s "+PUSH_GROUPS[audience]+" ORDER BY s.rowid DESC").all());
  }else{
    ({results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions ORDER BY rowid DESC").all());
  }
  const payload=buildPayload({title,body,url,tag});
  return {...(await deliverAll(env,results,payload,clampTtl(ttlSeconds,7200),eventKey)),configured:true};
}
// Round-2 130: strict boolean parsing — "false"/"0" mean false, junk is
// a 400, never a truthy-string audience switch.
function parseStrictBool(v){
  if(v===undefined||v===null)return false;
  if(v===true||v===1||v==="1"||v==="true")return true;
  if(v===false||v===0||v==="0"||v==="false")return false;
  return null;
}
export async function onRequest({request,env}){
  // Round-2 135: every branch answers JSON, even on DB failure.
  try{
    if(request.method!=="POST") return json({error:"method not allowed"},405);
    if(!env.DB) return json({error:"database not bound yet"},503);
    // Issue 138: explicit JSON null/array/string is a 400, not a 500.
    let body={};
    const text=await request.text().catch(()=>"");
    if(text.trim()){
      try{body=JSON.parse(text);}catch{return json({error:"bad json"},400);}
      if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
    }
    await ensureSubsTable(env);
    const configured=Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.SEND_SECRET);
    const givenSecret=request.headers.get("x-send-secret");
    const authed=await secretMatches(givenSecret,env.SEND_SECRET);
    // Round-2 121: a presented-but-wrong secret counts toward the same
    // 10/hour/IP budget on dry-run too (no unthrottled guessing oracle).
    const guessThrottled=async()=>
      !authed&&!!givenSecret&&!!env.SEND_SECRET&&
      await secretGuessLimited(env,request);
    const dry=parseStrictBool(body.dry);
    if(dry===null)return json({error:"dry must be true or false"},400);
    if(dry){ // Issue 137: counts only with the secret.
      if(!authed){
        if(await guessThrottled())return json({error:"too many attempts"},429);
        return json({dry:true,configured});
      }
      const cnt=await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
      return json({dry:true,configured,subscriptions:cnt?.n??0});
    }
    if(!configured) return json({error:"push secrets not set yet",configured:false},503);
    if(!authed){
      if(await secretGuessLimited(env,request))return json({error:"too many attempts"},429);
      return json({error:"unauthorized"},401);
    }
    const premiumOnly=parseStrictBool(body.premiumOnly);
    if(premiumOnly===null)return json({error:"premiumOnly must be true or false"},400);
    for(const k of ["title","body","url","tag"])
      if(body[k]!==undefined&&body[k]!==null&&typeof body[k]!=="string")
        return json({error:k+" must be text"},400);
    if(body.ttlSeconds!==undefined&&body.ttlSeconds!==null&&
       !(typeof body.ttlSeconds==="number"&&Number.isFinite(body.ttlSeconds)))
      return json({error:"ttlSeconds must be a number"},400);
    // Issue 136: oversize manual broadcasts get a clear error up front.
    if(String(body.title||"").length>PUSH_LIMITS.title||String(body.body||"").length>PUSH_LIMITS.body)
      return json({error:"title max "+PUSH_LIMITS.title+" chars, body max "+PUSH_LIMITS.body+" chars"},400);
    // An empty call must never message everybody by accident.
    if(!String(body.body||"").trim()&&body.default!==true)return json({error:"body is required"},400);
    const audience=premiumOnly?"premium":"all";
    const r=await sendBroadcastPush(env,{audience,
      title:"",
      body:body.body||"New contacts are ready\nDownload is now available for everyone",
      url:body.url||"/#download",tag:body.tag,ttlSeconds:body.ttlSeconds});
    return json({ok:true,audience,sent:r.sent,failed:r.failed,removed:r.removed,
      subscriptions:r.subscriptions,statuses:r.statuses,statusCounts:r.statusCounts});
  }catch(e){
    console.error("send-push error",String(e).slice(0,200));
    return json({error:"server error"},500);
  }
}
