// Activation codes (Diana 2026-12-26): short key = "TBC" + 5 characters
// (e.g. TBCXCH7K). SINGLE-USE: the moment it verifies an account it
// expires forever — it can never activate anyone again, not even the
// same number. Diana can always generate a code: 31^5 ≈ 28.6M keys,
// generation retries on collision, and if a generated key happens to
// equal an old used/expired one, that row is reset to a FRESH unused
// code (the old account keeps Premium + gets a replacement long proof
// code server-side, so nobody loses ownership proof). Diana can also
// verify directly in Admin with no code at all.
const ALPHABET="ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I/L/O/0/1 lookalikes
export function newActivationCode(){
  return "TBC"+[...crypto.getRandomValues(new Uint8Array(5))]
    .map(b=>ALPHABET[b%31]).join("");
}
function longProofCode(){
  return "TBC-"+[...crypto.getRandomValues(new Uint8Array(10))]
    .map(b=>ALPHABET[b%31]).join("");
}
// Insert a fresh unused activation code bound to boundPhone (or null).
// extraStmts(code) may add statements (e.g. revenue) batched with the
// insert/reset so code + money commit together. Always returns a code.
export async function insertFreshActivationCode(db,boundPhone,extraStmts){
  for(let attempt=0;attempt<60;attempt++){
    const code=newActivationCode();
    const extra=extraStmts?extraStmts(code):[];
    try{
      await db.batch([
        db.prepare("INSERT INTO premium_codes (code,bound_phone) VALUES (?,?)")
          .bind(code,boundPhone),
        ...extra]);
      return code;
    }catch(e){
      // Collision: only an UNUSED live code blocks reuse — pick another.
      // A used/expired/revoked row with the same key becomes fresh again.
      const row=await db.prepare(
        "SELECT used_by,revoked FROM premium_codes WHERE code=?")
        .bind(code).first().catch(()=>null);
      if(!row)throw e;
      if(!row.used_by&&!row.revoked)continue;
      const stmts=[];
      if(row.used_by&&!row.revoked){
        // Preserve that member's ownership proof under a new long code
        // before their old key is recycled as somebody's fresh code.
        stmts.push(db.prepare(
          "INSERT OR IGNORE INTO premium_codes (code,used_by) VALUES (?,?)")
          .bind(longProofCode(),row.used_by));
      }
      stmts.push(db.prepare(
        `UPDATE premium_codes SET used_by=NULL,revoked=0,bound_phone=?,
         created_at=datetime('now') WHERE code=?`).bind(boundPhone,code));
      await db.batch([...stmts,...extra]);
      return code;
    }
  }
  throw new Error("could not generate a fresh activation code");
}
// Normalise what the user typed: case/spaces/hyphen-insensitive, and
// old long TBC-XXXXXXXXXX codes still resolve to their stored row.
export function activationCodeCandidates(raw){
  const up=String(raw||"").trim().toUpperCase();
  const flat=up.replace(/[^A-Z0-9]/g,"");
  const out=[up,flat];
  if(flat.startsWith("TBC")&&flat.length>3)out.push("TBC-"+flat.slice(3));
  return [...new Set(out.filter(Boolean))];
}
