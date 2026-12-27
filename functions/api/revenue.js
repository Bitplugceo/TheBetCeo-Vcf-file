import {ensureOnce} from "./ensure-cache.js";
// Real collected money only. A premium/ad approval is NOT revenue unless
// Diana ticks "Payment collected" (or Paystack confirms it). Existing
// approvals from before this ledger therefore count as ₦0.
const ensureRevenueTablesCache=new WeakMap();
export function ensureRevenueTables(db){
  return ensureOnce(ensureRevenueTablesCache,db,ensureRevenueTablesOnce);
}
async function ensureRevenueTablesOnce(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS revenue_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE,
    kind TEXT NOT NULL, method TEXT, phone TEXT, ad_id INTEGER,
    amount_ngn INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  // Additive index only (issue 130 improvement).
  try{await db.prepare("CREATE INDEX IF NOT EXISTS idx_revenue_kind_created ON revenue_events(kind,created_at)").run();}catch(e){}
}
const MAX_AMOUNT_NGN=1000000;
// Issue 129: absent amount -> default; PRESENT amount must parse cleanly.
// Explicit 0 / invalid / negative is an error, never silently the default.
export function paymentFrom(body,defaultAmount){
  const raw=body?.paymentCollected;
  const collected=raw===true||raw===1||raw==="1"||
    (typeof raw==="string"&&["true","yes"].includes(raw.trim().toLowerCase()));
  if(!collected)return{collected:false,amountNgn:0};
  const present=body.amountNgn!=null&&String(body.amountNgn).trim()!=="";
  if(!present){
    const d=Math.round(+defaultAmount||0);
    return d>0?{collected:true,amountNgn:d}
      :{collected:false,amountNgn:0,error:"no amount and no default price"};
  }
  if(typeof body.amountNgn!=="number"&&typeof body.amountNgn!=="string")
    return{collected:false,amountNgn:0,error:"amount is not a number"};
  // Commas only where thousands have them: "1,000" yes, "1,00" no.
  const typed=String(body.amountNgn).replace(/[₦\s]/g,"");
  const cleaned=/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(typed)?typed.replace(/,/g,""):typed;
  if(!/^-?\d+(\.\d+)?$/.test(cleaned))
    return{collected:false,amountNgn:0,error:"amount is not a number"};
  // Round-2 123: fractional naira are rejected, never rounded into a
  // phantom collection (₦0.50 must not become ₦1 collected). A trailing
  // ".00" is a whole amount and stays accepted.
  if(!Number.isInteger(+cleaned))
    return{collected:false,amountNgn:0,error:"amount must be whole naira"};
  const amount=+cleaned;
  if(amount===0)return{collected:false,amountNgn:0,error:"amount is zero — not collected"};
  if(amount<0)return{collected:false,amountNgn:0,error:"amount is negative — use a refund entry"};
  // Issue 130: cap typos (e.g. ₦20,000 for a ₦2,000 ad) instead of
  // trusting them into the ledger.
  const cap=Math.min(MAX_AMOUNT_NGN,Math.max(5*Math.round(+defaultAmount||0),10000));
  if(amount>cap)return{collected:false,amountNgn:0,error:"amount over cap ₦"+cap+" — check for a typo"};
  return{collected:true,amountNgn:amount};
}
// Issue 130: a ref is REQUIRED (null refs never dedupe in SQLite, so a
// retry would double-count). Refunds are negative entries with their own
// ref and an exact refund kind.
// Round-2 123: negative entries only for an exact refund kind —
// "nonrefundable" (or any kind merely containing "refund") is refused.
const REFUND_KINDS=new Set(["refund","refunded","premium-refund","sponsored-refund",
  "premium_refund","sponsored_refund"]);
export async function recordRevenue(db,{ref,kind,method,phone=null,adId=null,amountNgn}){
  // Whole naira only, as a real number or numeric string (no []/true/0.5).
  const amount=(typeof amountNgn==="number"||
    (typeof amountNgn==="string"&&/^-?\d+$/.test(amountNgn.trim())))
    ?+amountNgn:NaN;
  if(!Number.isInteger(amount)||!amount)return false;
  const rawRef=String(ref||"").trim();
  if(!rawRef)return false;
  // Round-2 122: over-long refs are hashed, never truncated — two refs
  // sharing a 200-char prefix are two payments, not one deduped row.
  let cleanRef=rawRef;
  if(rawRef.length>200){
    const hash=[...new Uint8Array(await crypto.subtle.digest(
      "SHA-256",new TextEncoder().encode(rawRef)))]
      .map(x=>x.toString(16).padStart(2,"0")).join("");
    cleanRef=rawRef.slice(0,120)+":"+hash;
  }
  if(Math.abs(amount)>MAX_AMOUNT_NGN)return false;
  const cleanKind=String(kind||"").trim().toLowerCase();
  if(!cleanKind)return false;
  if(amount<0&&!REFUND_KINDS.has(cleanKind))return false;
  await ensureRevenueTables(db);
  const r=await db.prepare(
    "INSERT OR IGNORE INTO revenue_events (ref,kind,method,phone,ad_id,amount_ngn) VALUES (?,?,?,?,?,?)")
    .bind(cleanRef,cleanKind,method||null,phone,adId,amount).run();
  return !!(r.meta&&r.meta.changes>0);
}
