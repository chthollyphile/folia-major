/* global host, searchAppleMusic, getAppleMusicTtml, isAppleMusicSongPlayable -- Provided by the pinned Folia client bundle at the insertion point in build.cjs. */
let macEpoch=0,macChecking=false,macLookup=null
async function reconnectMac(event){
    if(macChecking)return
    macChecking=true
    const epoch=macEpoch
    try{
        const track=await host().call('macReconnect',event.detail)
        if(track?.pid&&macEpoch===epoch)await followMacTrack(track,true)
    }catch{
    // Window restore and module activation can overlap. Retry on the next tick.
    }finally{macChecking=false}
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function installMacSettings(folium){
    const controller=new AbortController()
    const {signal}=controller
    folium.onDispose(()=>{
        controller.abort()
        macEpoch++
        macLookup=null
    })
    folium.rpc.on('macFollow',track=>{if(!signal.aborted)followMacTrack(track)})
    window.addEventListener('folia-mac-skip',async e=>{
        try{await folium.rpc.call('macSkip',e.detail)}catch{ /* A lost reply must not replay a skip. */ }
    },{signal})
    window.addEventListener('folia-mac-probe',reconnectMac,{signal})
    window.addEventListener('folia-mac-queue',async event=>{
        const {request,id}=event.detail||{}
        let result
        try{result=await folium.rpc.call('macQueue',request)}catch{result={error:'offline'}}
        if(!signal.aborted)window.dispatchEvent(new CustomEvent('folia-mac-queue-result',{detail:{id,result}}))
    },{signal})
    const notify=detail=>!signal.aborted&&window.dispatchEvent(new CustomEvent('folia-mac-settings',{detail}))
    let seq=0
    folium.rpc.on('macSettings',settings=>{seq++;notify(settings)})
    const sync=async event=>{
        const version=++seq
        try{
            const result=await folium.rpc.call('macConfig',event?.detail??null)
            if(version===seq)notify(result)
        }catch{if(version===seq)notify(null)}
    }
    window.addEventListener('folia-mac-config',sync,{signal})
    sync()
}
const macMatches=new Map(),macPending=new Map()
// Only strip trailing film/TV credits. Live, remix and language tags identify recordings.
function macBaseTitle(value){
    const title=String(value||'').normalize('NFKC').trim()
    const credit=title.match(/^(.+?)\s*[([【]([^()[\]【】]{1,100})[)\]】]$/u)
    if(!credit||!/(?:主[题題]曲|片[头頭尾]曲|插曲|片尾[歌曲]|片[头頭]歌|宣[传傳]曲)$/u.test(credit[2].trim())||
        /(?:live|remix|acoustic|instrumental|karaoke|demo|现场|現場|翻唱|伴奏|演唱[会會]|重[制製]|混音|版)/iu.test(credit[2]))return title
    return credit[1].trim()||title
}
function macFold(values){
    if(typeof window==='undefined'||!values.some(s=>/\p{Script=Han}/u.test(s)))return values
    const detail={values}
    window.dispatchEvent(new CustomEvent('folia-mac-fold',{detail}))
    return detail.folded||values
}
function chooseMacSong(track,items){
    const clean=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
    const names=s=>String(s||'').split(/\s*(?:、|，|,|&|＆|;|；|\s+feat\.?\s+)\s*/i).map(clean).filter(Boolean).sort().join('|')
    if(!clean(track.title)||!names(track.artist)||!(track.durationMs>0))return null
    const candidates=items.filter(s=>s.durationMs>0&&Math.abs(s.durationMs-track.durationMs)<2500)
    if(!candidates.length)return null
    const metadata=[track,...candidates.map(s=>({title:s.title,artist:s.artists?.map(a=>a.name).join('、'),album:s.album?.name}))]
    const raw=metadata.flatMap(s=>[s.title||'',s.artist||'',s.album||''])
    const select=(values,base)=>{
        const title=s=>clean(base?macBaseTitle(s):s)
        const name=title(values[0]),artist=names(values[1]),album=clean(values[2])
        if(!name||!artist)return null
        const hits=[],exact=[]
        candidates.forEach((song,i)=>{
            const j=3*(i+1)
            if(title(values[j])!==name||names(values[j+1])!==artist)return
            hits.push(song)
            if(album&&clean(values[j+2])===album)exact.push(song)
        })
        const choices=exact.length?exact:hits
        if(!choices.length)return null
        const isrc=choices[0].data?.isrc
        if(choices.length>1&&(!isrc||!choices.every(s=>s.data?.isrc===isrc)))return false
        return choices.reduce((a,b)=>Math.abs(a.durationMs-track.durationMs)<=Math.abs(b.durationMs-track.durationMs)?a:b)
    }
    const direct=select(raw,false)
    if(direct!==null)return direct||null
    const folded=macFold(raw)
    const song=select(folded,false)??select(folded,true)
    // Preserve the library's display text while using the verified catalogue ID for TTML.
    return song?{...song,title:track.title,artists:[{id:'',name:track.artist}],album:{...song.album,name:track.album}}:null
}
// A storefront can return a translated title, artist and album. Require two
// independent searches to agree on one recording at near-identical duration.
function localizedMacSong(track,first,second){
    if(!track.album||!track.artist||!track.title||!track.durationMs)return null
    const unique=list=>{
        const hits=list.filter(s=>s.data?.resourceType==='songs'&&s.id&&Math.abs(s.durationMs-track.durationMs)<900)
        if(hits.length!==1||hits[0]!==list[0])return null
        return hits[0]
    }
    const a=unique(first),b=unique(second)
    if(!a||a.id!==b?.id)return null
    const han=s=>/\p{Script=Han}/u.test(s)
    if(han(track.title)===han(a.title)&&han(track.artist)===han(a.artists?.[0]?.name))return null
    return {...a,title:track.title,artists:[{id:'',name:track.artist}],album:{...a.album,name:track.album}}
}
async function findMacSong(track){
    const key=JSON.stringify([track.pid,track.title,track.artist,track.album,track.durationMs])
    const hit=macMatches.get(key)
    if(hit&&hit.until>Date.now()){
        macMatches.delete(key);macMatches.set(key,hit)
        return hit.song
    }
    macMatches.delete(key)
    if(macPending.has(key))return macPending.get(key)
    const job=(async()=>{
        let timer
        try{
            const page=await Promise.race([searchAppleMusic(track.title+' '+track.artist,25,0),new Promise(r=>{timer=setTimeout(r,6000)})])
            let song=chooseMacSong(track,page?.items||[])
            if(!song&&track.album&&macLookup?.pid===track.pid){
                clearTimeout(timer)
                const second=await Promise.race([searchAppleMusic(macBaseTitle(track.title)+' '+track.artist+' '+track.album,25,0),new Promise(r=>{timer=setTimeout(r,3500)})])
                song=chooseMacSong(track,second?.items||[])||localizedMacSong(track,page?.items||[],second?.items||[])
            }
            if(song){
                if(macMatches.size>=48)macMatches.delete(macMatches.keys().next().value)
                macMatches.set(key,{song,until:Date.now()+15*60*1000})
            }
            return song
        }catch{return null}
        finally{if(timer)clearTimeout(timer)}
    })()
    macPending.set(key,job)
    try{return await job}finally{macPending.delete(key)}
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
async function macLyrics(song){
    if(!song.data?.macPid||!song.data.macFollow)return getAppleMusicTtml(song)
    const lookup=macLookup
    if(lookup?.pid!==song.data.macPid)return null
    const match=song.id.startsWith('i.Mac')?await lookup.result:song
    if(macLookup!==lookup||match?.data?.resourceType!=='songs')return null
    // A lyric read may finish after a second track has taken over.
    lookup.lyrics??=getAppleMusicTtml(match).catch(error=>{delete lookup.lyrics;throw error})
    const text=await lookup.lyrics
    return macLookup===lookup&&macEpoch===lookup.epoch?text:null
}
async function followMacTrack(track,automatic=false){
    if(!track?.pid||!track.title)return
    const epoch=++macEpoch
    // On reconnect, display the native track before any network or cover lookup.
    const local={id:'i.Mac'+track.pid,title:track.title,artists:[{id:'',name:track.artist}],album:{id:'',name:track.album},durationMs:track.durationMs,data:{resourceType:'library-songs'}}
    const lookup={epoch,pid:track.pid,result:Promise.resolve().then(()=>findMacSong(track))}
    macLookup=lookup
    // Never hold up the handoff for a slow catalogue. The lyric provider can still
    // use the in-flight lookup after the local song has already been published.
    let timer
    const match=automatic?null:await Promise.race([lookup.result,new Promise(r=>{timer=setTimeout(r,450)})])
    if(timer)clearTimeout(timer)
    if(epoch!==macEpoch)return
    const song=match&&isAppleMusicSongPlayable(match)?match:local
    const ref={kind:'online',providerId:'appleMusic',mediaId:song.id,providerData:{...song.data,macPid:track.pid,macFollow:true}}
    const item={id:song.id,name:song.title,artists:song.artists,album:song.album,durationMs:track.durationMs,sourceRef:ref}
    window.dispatchEvent(new CustomEvent('folia-mac-track',{detail:{item,automatic,nativeTrack:{pid:track.pid,title:track.title,artist:track.artist,album:track.album}}}))
    host().call('macArt',track.pid).then(async cover=>{
        if(!cover&&song===local)cover=(await lookup.result)?.album?.coverUrl
        if(epoch===macEpoch&&cover)window.dispatchEvent(new CustomEvent('folia-mac-art',{detail:{id:song.id,pid:track.pid,cover}}))
    }).catch(()=>{})
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function macMetadata(song){
    return {pid:song.data?.macPid,follow:song.data?.macFollow===true,adopting:song.data?.macFollow===true,
        title:song.title,album:song.album?.name,artist:song.artists.map(a=>a.name).join(', '),durationMs:song.durationMs}
}
