// Real collected money only. A premium/ad approval is NOT revenue unless
// Diana ticks "Payment collected" (or Paystack confirms it). Existing
// approvals from before this ledger therefore count as ₦0.
export async function ensureRevenueTables(db){
  await db.prepare(`CREATE TABLE IF NOT EXISTS revenue_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE,
    kind TEXT NOT NULL, method TEXT, phone TEXT, ad_id INTEGER,
    amount_ngn INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
}
export function paymentFrom(body,defaultAmount){
  const collected=body?.paymentCollected===true||body?.paymentCollected===1||body?.paymentCollected==="yes";
  if(!collected)return{collected:false,amountNgn:0};
  const amount=Math.round(+body.amountNgn||+defaultAmount||0);
  return{collected:amount>0,amountNgn:amount>0?amount:0};
}
export async function recordRevenue(db,{ref,kind,method,phone=null,adId=null,amountNgn}){
  const amount=Math.round(+amountNgn||0);
  if(!amount||amount<0)return false;
  await ensureRevenueTables(db);
  const r=await db.prepare(
    "INSERT OR IGNORE INTO revenue_events (ref,kind,method,phone,ad_id,amount_ngn) VALUES (?,?,?,?,?,?)")
    .bind(ref||null,kind,method||null,phone,adId,amount).run();
  return !!(r.meta&&r.meta.changes>0);
}
