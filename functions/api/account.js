// /api/account: the ONE login of the site (owner 2026-12-27).
// A WhatsApp number and a 4-digit PIN. Logged in = this phone holds a key
// (device_tokens) for that number; nothing else gives a key any more. So
// everything done on an account is done by the person with the PIN.
// POST {action:"check",phone}                      -> {hasLogin}
//      {action:"create",phone,pin,name,city,gender} -> saves the number too
//      {action:"login",phone,pin}
//      {action:"me"} | {action:"logout"}
//      {action:"app"}  the Home Screen app says that it was opened
// Every answer to a logged-in phone says app:true when the member has opened
// the Home Screen app at least once, or the owner let them in without it (the
// site is closed in a browser before).
import {normalizePhone,looksReal,ensureTables,cleanNameBase,contactName,STATES} from "./contacts.js";
import {rateLimited,writeGuard,sha256,clientIp} from "./security.js";
import {parseJsonCapped} from "./paystack-init.js";
import {issueDeviceToken,ensureDeviceTokens,revokeDeviceTokens,deviceCookie,presentedTokens,phoneOfToken,loggedIn} from "./device-token.js";
import {ensureOnce} from "./ensure-cache.js";
import {notifyOwner} from "./notify.js";
const OWNER="+2347069260719";
const json=(o,s=200,headers={})=>new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store",...headers}});
const WRONG_PER_HOUR=100; // one connection (a whole street can share one)

const accountsReady=new WeakMap();
export const ensureAccounts=db=>ensureOnce(accountsReady,db,async d=>{
  await d.prepare(`CREATE TABLE IF NOT EXISTS login_accounts (
    phone TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
    old_name TEXT, old_city TEXT, old_gender TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), last_login_at TEXT)`).run();
  try{await d.prepare("ALTER TABLE login_accounts ADD COLUMN app_at TEXT").run();}catch(e){} // first time in the Home Screen app
  // LOCKED (owner 2026-12-28): the count in the Admin began again at 0 that evening.
  // It goes by this column; app_at stays, so nobody who has the app sees the guide again.
  try{await d.prepare("ALTER TABLE login_accounts ADD COLUMN app_counted_at TEXT").run();}catch(e){}
  try{await d.prepare("ALTER TABLE login_accounts ADD COLUMN no_app_at TEXT").run();}catch(e){} // the owner let this one in without it
});
const hasApp=async(db,phone)=>{
  await ensureAccounts(db);
  // app = has the app, or was let in (pages from before 2026-12-28 evening know only this one).
  const r=await db.prepare("SELECT app_at,no_app_at FROM login_accounts WHERE phone=?").bind(phone).first();
  return {app:!!(r?.app_at||r?.no_app_at),letIn:!!r?.no_app_at};
};
// The owner has seen that this phone can not add the app: downloads open
// in its browser. on=false takes that back.
export async function letInWithoutApp(db,phone,on){
  await ensureAccounts(db);
  return !!(await db.prepare("UPDATE login_accounts SET no_app_at=CASE WHEN ? THEN COALESCE(no_app_at,datetime('now')) END WHERE phone=? RETURNING phone").bind(on?1:0,phone).first());
}
// LOCKED (owner 2026-12-27): the day the login came, everybody except the
// owner was put out and starts again with a PIN. Once, for ever: the first
// line can be written only one time, and all lines count together or not at
// all. Who was verified is kept in premium_before_login.
export async function startLogin(db){
  await ensureAccounts(db);
  await ensureDeviceTokens(db);
  await db.prepare("CREATE TABLE IF NOT EXISTS once_only (k TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS premium_before_login (phone TEXT PRIMARY KEY, method TEXT, activated_at TEXT)").run();
  const done=()=>db.prepare("SELECT k FROM once_only WHERE k='login-start'").first();
  if(await done())return;
  const has=new Set((await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('push_subscriptions','verify_pass')").all()).results.map(r=>r.name));
  const lines=["INSERT INTO once_only (k) VALUES ('login-start')",
    `INSERT OR IGNORE INTO premium_before_login (phone,method,activated_at) SELECT phone,method,activated_at FROM premium WHERE phone<>'${OWNER}'`,
    `DELETE FROM premium WHERE phone<>'${OWNER}'`,
    `DELETE FROM device_tokens WHERE phone<>'${OWNER}'`];
  if(has.has("verify_pass"))lines.push("DELETE FROM verify_pass");
  if(has.has("push_subscriptions"))lines.push(`UPDATE push_subscriptions SET phone=NULL WHERE phone IS NOT NULL AND phone<>'${OWNER}'`);
  try{await db.batch(lines.map(l=>db.prepare(l)));}
  catch(e){if(!(await done()))throw e;} // another server copy did it at the same moment
}
export async function hasLogin(db,phone){
  await ensureAccounts(db);
  return !!(await db.prepare("SELECT 1 AS y FROM login_accounts WHERE phone=?").bind(phone).first());
}
const PIN=/^\d{4}$/;
// Four equal numbers, a counting row, or the end of the own number.
export const easyPin=(pin,phone)=>/^(\d)\1{3}$/.test(pin)||["0123","1234","4321","3210"].includes(pin)||String(phone).endsWith(pin);
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");
async function hashPin(pin,salt){
  const enc=new TextEncoder(),key=await crypto.subtle.importKey("raw",enc.encode(pin),"PBKDF2",false,["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:enc.encode(salt),iterations:5000},key,256));
}
const newSalt=()=>hex(crypto.getRandomValues(new Uint8Array(16)));
// A new PIN from the owner, for somebody who forgot it. Every phone of that
// number is put out, so a stranger who took the number is out too.
export async function resetPin(db,phone){
  if(!(await hasLogin(db,phone)))return null;
  let pin;
  do{pin=String(crypto.getRandomValues(new Uint32Array(1))[0]%10000).padStart(4,"0");}while(easyPin(pin,phone));
  const salt=newSalt();
  await db.prepare("UPDATE login_accounts SET salt=?,hash=?,tries=0,locked_until=NULL WHERE phone=?").bind(salt,await hashPin(pin,salt),phone).run();
  await revokeDeviceTokens(db,phone);
  await db.prepare("UPDATE push_subscriptions SET phone=NULL WHERE phone=?").bind(phone).run().catch(()=>{}); // the table may not exist yet
  return pin;
}
async function profileOf(db,phone){
  const c=await db.prepare("SELECT name,city,gender FROM contacts WHERE phone=?").bind(phone).first();
  return {name:c?cleanNameBase(c.name):"",city:c&&STATES.includes(c.city)?c.city:"",gender:c?.gender||""};
}
async function welcome(db,phone,extra={}){
  const deviceToken=await issueDeviceToken(db,phone);
  return json({ok:true,loggedIn:true,phone,deviceToken,me:await profileOf(db,phone),...await hasApp(db,phone),...extra},200,{"set-cookie":deviceCookie(deviceToken)});
}
// "2026-12-27 12:00:00" -> how long that is from now, in words.
function waitWords(until){
  const min=Math.max(1,Math.ceil((new Date(until.replace(" ","T")+"Z")-Date.now())/60000));
  return min>60?Math.ceil(min/60)+" hours":min===60?"1 hour":min+(min===1?" minute":" minutes");
}
const lockedAnswer=until=>json({error:"locked",locked:true,until,triesLeft:0,
  message:"Too many wrong PINs. Wait "+waitWords(until)+", or message TheBetCeo on WhatsApp."},429);
async function tooManyWrong(env,request){
  const row=await env.DB.prepare("SELECT fails FROM security_attempts WHERE kind='pin-wrong' AND key_hash=? AND window_started_at>datetime('now','-1 hour')")
    .bind(await sha256("ip:"+clientIp(request))).first();
  return (row?.fails||0)>=WRONG_PER_HOUR;
}
// The owner hears it when 500 or more new accounts came within one hour: a
// big day, or somebody making false ones. Looked at once per 50 accounts and
// with one row read, told once per hour, and it never stops a login.
export const MANY_NEW=500;
async function manyNew(env,row){
  if(!row||row%50)return;
  try{
    const back=await env.DB.prepare("SELECT created_at>datetime('now','-1 hour') AS fresh FROM login_accounts WHERE rowid<=? ORDER BY rowid DESC LIMIT 1").bind(row-MANY_NEW+1).first();
    if(back?.fresh)await notifyOwner(env,{key:"many-new:"+new Date().toISOString().slice(0,13),url:"/owner",
      body:"More than "+MANY_NEW+" new accounts in one hour 🔥 If you did not post the link, open the Admin and look at Members."});
  }catch(e){console.error("many-new",e);}
}
const busy=()=>json({error:"too many",message:"Too many tries from this connection. Wait a little, then try again."},429);

export async function onRequest({request,env}){
  if(request.method!=="POST")return json({error:"method not allowed"},405);
  if(!env.DB)return json({error:"database not bound yet"},503);
  try{
    const got=await parseJsonCapped(request);
    if(got.error)return json({error:got.error},got.status);
    const body=got.body;
    if(!body||typeof body!=="object"||Array.isArray(body))return json({error:"bad json"},400);
    const db=env.DB;
    await ensureTables(db);
    if(body.action==="me"||body.action==="app"){
      // Asked for one number: that number. Otherwise whoever this phone is.
      const want=normalizePhone(body.phone);
      const phone=want?(await loggedIn(db,request,want,body)?want:""):await phoneOfToken(db,presentedTokens(request,body));
      if(!phone)return json({ok:true,loggedIn:false});
      if(body.action==="app"){
        await ensureAccounts(db);
        await db.prepare("UPDATE login_accounts SET app_at=COALESCE(app_at,datetime('now')),app_counted_at=datetime('now') WHERE phone=? AND app_counted_at IS NULL").bind(phone).run();
        return json({ok:true,loggedIn:true,phone,app:true});
      }
      return json({ok:true,loggedIn:true,phone,me:await profileOf(db,phone),...await hasApp(db,phone)});
    }
    if(body.action==="logout"){
      const phone=normalizePhone(body.phone);
      if(phone&&phone!==OWNER)for(const t of presentedTokens(request,body))
        await db.prepare("DELETE FROM device_tokens WHERE phone=? AND token_hash=?").bind(phone,await sha256(t)).run();
      return json({ok:true},200,{"set-cookie":deviceCookie("").replace("Max-Age=31536000","Max-Age=0")});
    }
    if(!["check","create","login"].includes(body.action))return json({error:"bad action"},400);
    const phone=normalizePhone(body.phone);
    if(!phone||(phone!==OWNER&&!looksReal(phone)))
      return json({error:"bad phone",message:"Check your number, e.g. 08031234567."},400);
    if(phone===OWNER)return json({error:"owner",owner:true,message:"This is TheBetCeo's number. Open the Admin page and use the Admin PIN."},403);
    if(body.action==="check"){
      if(await rateLimited(env,request,"account-check",6000,3600))return busy();
      return json({ok:true,phone,hasLogin:await hasLogin(db,phone)});
    }
    const pin=String(body.pin??"");
    if(!PIN.test(pin))return json({error:"bad pin",message:"Your PIN is 4 numbers."},400);
    if(body.action==="create"){
      if(await rateLimited(env,request,"account-create",3000,3600))return busy();
      const base=cleanNameBase(body.name),city=String(body.city||"").trim(),gender=String(body.gender||"").toLowerCase();
      if(!base)return json({error:"bad name",message:"Write your name with letters. Emojis are not saved."},400);
      if(!STATES.includes(city))return json({error:"bad state",message:"Choose your state."},400);
      if(!["male","female"].includes(gender))return json({error:"bad gender",message:"Choose Female or Male."},400);
      if(easyPin(pin,phone))return json({error:"easy pin",message:"That PIN is too easy to guess. Choose another one."},400);
      const taken=()=>json({error:"exists",hasLogin:true,message:"This number already has an account. Enter its PIN."},409);
      if(await hasLogin(db,phone))return taken();
      const old=await db.prepare("SELECT name,city,gender FROM contacts WHERE phone=?").bind(phone).first();
      if(!old){const paused=await writeGuard(env,"registration");if(paused)return json({error:paused,message:paused},403);}
      const salt=newSalt(),hash=await hashPin(pin,salt);
      // The account and the saved number come together, or neither does.
      // What stood there before is kept: Admin shows it, to check the person.
      let made;try{made=await db.batch([
        db.prepare("INSERT INTO login_accounts (phone,salt,hash,old_name,old_city,old_gender,last_login_at) VALUES (?,?,?,?,?,?,datetime('now'))")
          .bind(phone,salt,hash,old?.name??null,old?.city??null,old?.gender??null),
        db.prepare("INSERT INTO contacts (name,phone,city,gender) VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name,city=excluded.city,gender=excluded.gender")
          .bind(contactName(base,phone,false),phone,city,gender)]);}
      catch(e){if(await hasLogin(db,phone))return taken();throw e;}
      await manyNew(env,made?.[0]?.meta?.last_row_id);
      return await welcome(db,phone,{created:true});
    }
    // login. The try is counted BEFORE the PIN is looked at, in one command,
    // so a hundred tries at the same moment are still only three.
    if(await tooManyWrong(env,request))return busy();
    const row=await db.prepare(
      `UPDATE login_accounts SET tries=tries+1,
         locked_until=CASE WHEN (tries+1)%3=0 THEN datetime('now',CASE WHEN tries+1<=3 THEN '+15 minutes' WHEN tries+1<=6 THEN '+1 hour' ELSE '+24 hours' END) END
       WHERE phone=? AND (locked_until IS NULL OR locked_until<=datetime('now'))
       RETURNING salt,hash,tries,locked_until`).bind(phone).first();
    if(!row){
      const cur=await db.prepare("SELECT locked_until FROM login_accounts WHERE phone=?").bind(phone).first();
      if(cur&&!cur.locked_until)return busy(); // opened again this very moment
      return cur?lockedAnswer(cur.locked_until):json({error:"no account",hasLogin:false,message:"This number has no account yet."},404);
    }
    if(await hashPin(pin,row.salt)!==row.hash){
      await rateLimited(env,request,"pin-wrong",WRONG_PER_HOUR,3600);
      if(row.locked_until)return lockedAnswer(row.locked_until);
      const left=3-row.tries%3;
      return json({error:"wrong pin",triesLeft:left,message:"Wrong PIN. "+left+(left===1?" trial left.":" trials left.")},403);
    }
    await db.prepare("UPDATE login_accounts SET tries=0,locked_until=NULL,last_login_at=datetime('now') WHERE phone=?").bind(phone).run();
    return await welcome(db,phone);
  }catch(e){console.error("account",e);return json({error:"server error"},500);}
}
