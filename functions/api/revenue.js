// Real collected money only. A premium/ad approval is NOT revenue unless
// Diana ticks "Payment collected" (or Paystack confirms it). Existing
// approvals from before this ledger therefore count as ₦0.
export async function ensureRevenueTables(db){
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
  const cleaned=String(body.amountNgn).replace(/[₦,\s]/g,"");
  if(!/^-?\d+(\.\d+)?$/.test(cleaned))
    return{collected:false,amountNgn:0,error:"amount is not a number"};
  const amount=Math.round(+cleaned);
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
// ref and kind containing "refund".
export async function recordRevenue(db,{ref,kind,method,phone=null,adId=null,amountNgn}){
  const amount=Math.round(+amountNgn||0);
  const cleanRef=String(ref||"").trim().slice(0,200);
  if(!cleanRef||!amount)return false;
  if(Math.abs(amount)>MAX_AMOUNT_NGN)return false;
  if(amount<0&&!/refund/i.test(String(kind||"")))return false;
  await ensureRevenueTables(db);
  const r=await db.prepare(
    "INSERT OR IGNORE INTO revenue_events (ref,kind,method,phone,ad_id,amount_ngn) VALUES (?,?,?,?,?,?)")
    .bind(cleanRef,kind,method||null,phone,adId,amount).run();
  return !!(r.meta&&r.meta.changes>0);
}
