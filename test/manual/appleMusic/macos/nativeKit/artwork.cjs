const {execFile}=require('node:child_process')
const {nativeImage}=require('electron')
const script=`on run argv
tell application "Music"
  if not running then return ""
  set t to current track
  if (persistent ID of t) is not (item 1 of argv) then return ""
  if (count artworks of t) is 0 then return ""
  set rawImage to raw data of artwork 1 of t
  if (persistent ID of current track) is not (item 1 of argv) then return ""
  return rawImage
end tell
end run`
// Session-only LRU. Keep the encoded payload bounded and share concurrent reads.
const cache=new Map(),loading=new Map()
const budget=8*1024*1024
let size=0
function evict(pid){
    const old=cache.get(pid)
    if(old){size-=old.url.length;cache.delete(pid)}
}
module.exports=function artwork(pid){
    if(!/^[0-9a-f]{16}$/i.test(pid))return null
    const hit=cache.get(pid)
    if(hit&&hit.expires>Date.now()){
        cache.delete(pid);cache.set(pid,hit)
        return hit.url
    }
    evict(pid)
    if(loading.has(pid))return loading.get(pid)
    const request=readArtwork(pid).finally(()=>loading.delete(pid))
    loading.set(pid,request)
    return request
}
function readArtwork(pid){
    return new Promise(resolve=>execFile('/usr/bin/osascript',['-e',script,pid],{maxBuffer:22*1024*1024,timeout:3500,killSignal:'SIGKILL'},(err,raw)=>{
        try{
            if(err)throw err
            const hex=raw.trim().match(/^«data ....([a-fA-F0-9]+)»$/)?.[1]
            if(!hex)return resolve(null)
            let img=nativeImage.createFromBuffer(Buffer.from(hex,'hex'))
            if(img.isEmpty())return resolve(null)
            if(img.getSize().width>720)img=img.resize({width:720,quality:'best'})
            const url='data:image/jpeg;base64,'+img.toJPEG(89).toString('base64')
            if(url.length<=budget){
                while(cache.size>=32||size+url.length>budget)evict(cache.keys().next().value)
                cache.set(pid,{url,expires:Date.now()+30*60*1000})
                size+=url.length
            }
            console.info('[MacMusic] local artwork',img.getSize().width,url.length)
            resolve(url)
        }catch(e){console.warn('[MacMusic] missing artwork',e.code);resolve(null)}
    }))
}
