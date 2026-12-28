// /api/video?os=iphone|android: the guide video (owner 2026-12-28).
// The files lie in /guide. The plain file server never sends only a part of a
// file, and an iPhone plays no video without that (Range -> 206), so this does.
const FILES={iphone:"/guide/iphone.mp4",android:"/guide/android.mp4"};
// Not more than this in one answer; the player asks for the next part itself.
export const PART=1024*1024;
const kept=new Map(); // one copy for each file while this server lives
async function bytesOf(env,url,path){
  if(!kept.has(path)){
    const load=env.ASSETS.fetch(new URL(path,url.origin)).then(async r=>{
      if(!r.ok||/text\/html/.test(r.headers.get("content-type")||""))throw new Error("no video");
      return new Uint8Array(await r.arrayBuffer());});
    kept.set(path,load);load.catch(()=>kept.delete(path)); // a failed load is not remembered
  }
  return await kept.get(path);
}
export async function onRequest({request,env}){
  const plain=(t,status,h={})=>new Response(t,{status,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store",...h}});
  if(request.method!=="GET"&&request.method!=="HEAD")return plain("method not allowed",405,{allow:"GET, HEAD"});
  const url=new URL(request.url),os=url.searchParams.get("os");
  const path=Object.hasOwn(FILES,os)?FILES[os]:"";
  if(!path)return plain("os must be iphone or android",400);
  let all;try{all=await bytesOf(env,url,path);}catch(e){return plain("The video is not there. Try again.",503);}
  const size=all.length,head=request.method==="HEAD";
  const headers={"content-type":"video/mp4","accept-ranges":"bytes","cache-control":"public, max-age=604800","x-content-type-options":"nosniff"};
  const m=/^bytes=(\d*)-(\d*)$/.exec((request.headers.get("range")||"").trim());
  if(!m||(!m[1]&&!m[2]))return new Response(head?null:all,{headers:{...headers,"content-length":String(size)}});
  // "bytes=-500" = the last 500, "bytes=500-" = from there on.
  const from=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
  let to=m[1]&&m[2]?Math.min(Number(m[2]),size-1):size-1;
  if(from>=size||to<from)return plain("",416,{"content-range":"bytes */"+size});
  to=Math.min(to,from+PART-1);
  return new Response(head?null:all.subarray(from,to+1),{status:206,headers:{...headers,"content-length":String(to-from+1),"content-range":`bytes ${from}-${to}/${size}`}});
}
