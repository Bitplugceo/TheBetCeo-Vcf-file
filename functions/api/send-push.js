// POST (header x-send-secret: env.SEND_SECRET) -> send Web Push to all subs
// POST {dry:true} (no auth) -> {dry:true, configured, subscriptions} only, sends nothing
// Env secrets (Pages): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SEND_SECRET, VAPID_SUBJECT(optional)
const json=(o,s=200)=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}});
const b64uToBytes=s=>{s=s.replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";const b=atob(s);return Uint8Array.from(b,c=>c.charCodeAt(0));};
const bytesToB64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
async function hkdf(salt,ikm,info,len){
  const key=await crypto.subtle.importKey("raw",ikm,"HKDF",false,["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name:"HKDF",hash:"SHA-256",salt,info},key,len*8));
}
async function vapidJwt(endpoint,env){
  const pub=b64uToBytes(env.VAPID_PUBLIC_KEY);
  const jwk={kty:"EC",crv:"P-256",x:bytesToB64u(pub.slice(1,33)),y:bytesToB64u(pub.slice(33,65)),d:env.VAPID_PRIVATE_KEY};
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const enc=o=>bytesToB64u(new TextEncoder().encode(JSON.stringify(o)));
  const aud=new URL(endpoint).origin;
  const unsigned=enc({typ:"JWT",alg:"ES256"})+"."+enc({aud,exp:Math.floor(Date.now()/1000)+12*3600,sub:env.VAPID_SUBJECT||"https://thebetceo-vcf-file.pages.dev"});
  const sig=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,new TextEncoder().encode(unsigned));
  return unsigned+"."+bytesToB64u(sig);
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
// Push to ONE user's own subscribed phone(s), tagged with their WhatsApp
// number when they turned notifications on. Used for the immediate
// "You have been verified ✅" message the moment Diana approves them.
export async function sendUserPush(env,phone,{title,body,url,tag}){
  if(!env.DB||!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY||!phone)return 0;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
  const {results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE phone=?").bind(phone).all();
  const payload=JSON.stringify({title,body,url:url||"/#premium",tag:tag||undefined});
  let sent=0;
  for(const sub of results){
    try{
      const jwt=await vapidJwt(sub.endpoint,env);
      const r=await fetch(sub.endpoint,{method:"POST",headers:{
        "content-type":"application/octet-stream","content-encoding":"aes128gcm",ttl:"86400",urgency:"high",
        authorization:"vapid t="+jwt+", k="+env.VAPID_PUBLIC_KEY},body:await encryptPayload(sub,payload)});
      if(r.status===404||r.status===410)await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(sub.endpoint).run();
      else if(r.ok||r.status===201)sent++;
    }catch(e){}
  }
  return sent;
}
// Security alerts go ONLY to Diana's own subscription (tagged with her number
// when she logs into admin), never to normal users.
export async function sendOwnerPush(env,{title,body,url}){
  return sendUserPush(env,"+2347069260719",{title,body,url:url||"/admin"});
}

// Broadcast to everyone (audience "all") or Premium members only
// (audience "premium"). Returns {sent,failed,removed,subscriptions}.
export async function sendBroadcastPush(env,{audience="all",title,body,url,tag}={}){
  if(!env.DB||!env.VAPID_PUBLIC_KEY||!env.VAPID_PRIVATE_KEY)return {sent:0,failed:0,removed:0,subscriptions:0,configured:false};
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  try{await env.DB.prepare("ALTER TABLE push_subscriptions ADD COLUMN phone TEXT").run();}catch(e){}
  let results;
  if(audience==="premium"){
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS premium (phone TEXT PRIMARY KEY, hidden INTEGER NOT NULL DEFAULT 0, method TEXT, activated_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
    ({results}=await env.DB.prepare("SELECT s.endpoint,s.p256dh,s.auth FROM push_subscriptions s JOIN premium p ON p.phone=s.phone").all());
  }else{
    ({results}=await env.DB.prepare("SELECT endpoint,p256dh,auth FROM push_subscriptions").all());
  }
  const payload=JSON.stringify({title:title||"TheBetCeo 📲",body,url:url||"/",tag:tag||undefined});
  let sent=0,failed=0,removed=0;const statuses=[];
  for(const sub of results){
    const host=(()=>{try{return new URL(sub.endpoint).host}catch{return "bad"}})();
    try{
      const jwt=await vapidJwt(sub.endpoint,env);
      const bodyBytes=await encryptPayload(sub,payload);
      const r=await fetch(sub.endpoint,{method:"POST",headers:{
        "content-type":"application/octet-stream","content-encoding":"aes128gcm",ttl:"86400",urgency:"high",
        authorization:"vapid t="+jwt+", k="+env.VAPID_PUBLIC_KEY},body:bodyBytes});
      const respText=(await r.text().catch(()=>"")).slice(0,200);
      statuses.push({host,status:r.status,resp:respText});
      if(r.status===404||r.status===410){await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(sub.endpoint).run();removed++;}
      else if(r.ok||r.status===201)sent++;else failed++;
    }catch(e){failed++;statuses.push({host,status:0,resp:String(e).slice(0,200)});}
  }
  return {sent,failed,removed,subscriptions:results.length,statuses,configured:true};
}
export async function onRequest({request,env}){
  if(request.method!=="POST") return json({error:"method not allowed"},405);
  if(!env.DB) return json({error:"database not bound yet"},503);
  let body={}; try{body=await request.json();}catch{}
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  const cnt=await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
  const configured=Boolean(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.SEND_SECRET);
  if(body.dry) return json({dry:true,configured,subscriptions:cnt?.n??0});
  if(!configured) return json({error:"push secrets not set yet",configured:false,subscriptions:cnt?.n??0},503);
  if(request.headers.get("x-send-secret")!==env.SEND_SECRET) return json({error:"unauthorized"},401);
  const r=await sendBroadcastPush(env,{audience:body.premiumOnly?"premium":"all",
    title:body.title||"TheBetCeo 📲",
    body:body.body||"New contacts are ready\nDownload is now available for everyone",
    url:body.url||"/#download",tag:body.tag});
  return json({ok:true,sent:r.sent,failed:r.failed,removed:r.removed,subscriptions:r.subscriptions,statuses:r.statuses});
}
