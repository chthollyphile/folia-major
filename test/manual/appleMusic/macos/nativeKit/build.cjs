const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFileSync}=require('child_process')
const sha=x=>crypto.createHash('sha256').update(x).digest('hex')
const root=path.resolve(__dirname,'../Folia Native.app/Contents'),orig='/Applications/Folia.app/Contents/Resources/',mod='builtin-mods/appleMusic/'
function read(name,hash){let b=fs.readFileSync(orig+name);if(sha(b)!==hash)throw Error('Unsupported Folia version '+name);return b}
function edit(s,k,v){if(s.split(k).length!==2)throw Error('Patch mismatch '+k);return s.replace(k,()=>v)}
const pending=new Map()
const out=(name,s)=>pending.set(name,s)
const kit=n=>fs.readFileSync(path.join(__dirname,n),'utf8')
for(const file of ['menu.cjs','router.cjs','music.js','artwork.cjs','queue.cjs'])out(mod+file,kit(file))
let main=read(mod+'index.cjs','cae752a616e1fd26ef2d4c4ec9acdedd6ad03811e6661b5486bb163046b59c91').toString()
main=edit(main,'api.rpc.handle("request", (operation, params) => client.request(String(operation), params && typeof params === "object" ? params : {}));','require("./menu.cjs")(api,client);')
// Reuse Music's existing session. Only retry missing timed lyrics, never auth failures.
main=edit(main,'const result = request.operation === "personalFm" ? await readPersonalStation(call, store) : await call(path, options);',
    `let result = request.operation === "personalFm" ? await readPersonalStation(call, store) : await call(path, options);
      if(request.operation==="lyrics" && (Number(result?.status)===404 ||
        (Number(result?.status)===200 && (typeof result?.data?.data?.[0]?.attributes?.ttml!=="string" || !result.data.data[0].attributes.ttml.trim())))){
        try{
          const fallback=await call(base+"/songs/"+encodeURIComponent(p.songId)+"/lyrics",options);
          const text=fallback?.data?.data?.[0]?.attributes?.ttml;
          if(Number(fallback?.status)===200 && !fallback?.data?.errors?.length &&
             typeof text==="string" && text.trim() && text.length<=2097152)result=fallback;
        }catch{}
      }`)
out(mod+'index.cjs',main)
let c=read(mod+'client.mjs','453edaec13be4d570927cb20a92df0701070051621614fb6e110c3fcf7f2ae62').toString()
c=edit(c,'if (song.data?.playbackAvailable === false) return false;', 'if (song.data?.playbackAvailable === false && song.data?.resourceType !== "library-songs") return false;')
c=edit(c,'console.info("[AppleMusic] play started", result);',`if(result?.nativePid && !song.data?.macFollow){
 const pid=result.nativePid
 host().call("macArt",pid).then(cover=>{if(cover&&playback===attempt)window.dispatchEvent(new CustomEvent("folia-mac-art",{detail:{id:song.id,cover}}))}).catch(()=>{})
}
console.info("[AppleMusic] play started", result);`)
c=edit(c,'function activate(folium) {',kit('follow.js')+'\nfunction activate(folium) {\n installMacSettings(folium);')
c=edit(c,'await requestAppleMusic("playStation", { stationId });','macEpoch++;await requestAppleMusic("playStation", { stationId });')
c=edit(c,'result = await requestAppleMusic("playSong", {','if (!song.data?.macFollow) macEpoch++; result = await requestAppleMusic("playSong", { mac:macMetadata(song),')
c=edit(c,'nextIds: ids','nextIds: ids,macNext: ids.length&&upcoming[0]&&appleMusicPlaybackSongId(upcoming[0])===ids[0]?macMetadata(upcoming[0]):null')
c=edit(c,'let status = externalStatus(data);',`let status = externalStatus(data);
if (data.macChange && playback===attempt) {followMacTrack(data.macChange);return {...status,mediaId:attempt?.catalogId||status.mediaId,macWaiting:true}}
if (data.macFollow && attempt && attempt.catalogId!==status.mediaId) return {...status,mediaId:attempt.catalogId,macWaiting:true};`)
c=edit(c,'const ttml = await getAppleMusicTtml(song);','const ttml = await macLyrics(song);')
c=edit(c,'platform: platformOf()\n\t}));','platform: platformOf()\n\t}));\n window.dispatchEvent(new CustomEvent("folia-mac-ready"));')
out(mod+'client.mjs',c)
const archive=read('app.asar','258f4110e2f5aa08829d256dffdb8ae1b63411cd79be908235d0e3d3429a66f6')
const h=JSON.parse(archive.toString('utf8',16,16+archive.readUInt32LE(12))),base=8+archive.readUInt32LE(4)
const entry=h.files.dist.files.assets.files['bootstrap-CzRtvGi7.js'],off=Number(entry.offset)
let b=archive.toString('utf8',base+off,base+off+entry.size)
b=edit(b,'var cJ=500,',kit('renderer.js')+'\n'+kit('queue-panel.js')+'\nvar cJ=500,')
const shortcutMatch=b.match(/load:\(\)=>l\(\(\)=>import\(`\.\/QueueSurfaceView-[^)]*\),[^;]+?import\.meta\.url\)/)
if(!shortcutMatch)throw Error('Patch mismatch QueueSurfaceView')
if(!b.includes('bTe=yTe({from:`t`,to:`cn`})'))throw Error('Patch mismatch OpenCC')
const shortcut=shortcutMatch[0]
b=edit(b,shortcut,shortcut+'.then(macQueueSurface)')
b=edit(b,'buildMatches:({context:e,query:t})=>Ope(Cb(e,t),t,e)','buildMatches:({context:e,query:t})=>e.shared.currentSong?.sourceRef?.providerData?.macFollow?[]:Ope(Cb(e,t),t,e)')
b=edit(b,'let i=Cb(e,t),[a]=i.suggestions;', 'if(e.shared.currentSong?.sourceRef?.providerData?.macFollow)return null;let i=Cb(e,t),[a]=i.suggestions;')
b=edit(b,'(0,X.jsx)(sLe,{playQueue:Oe,currentSong:f,',"(0,X.jsx)(f?.sourceRef?.providerId==='appleMusic'&&f.sourceRef.providerData?.macFollow?MacQueue:sLe,{playQueue:Oe,currentSong:f,")
// Both sizes of the bottom bar use YK. Supply native titles before its
// hover animation and tooltip read the single-song transport queue.
b=edit(b,'let{displayTitle:p,previewTitle:m,shownPreview:h,enterSeq:g,slide:_,enterZone:v,leaveZone:y,beginSwitch:b}=iYe(',
    'const macNav=useMacQueueTitles(n,r);n=macNav.prev;r=macNav.next;let{displayTitle:p,previewTitle:m,shownPreview:h,enterSeq:g,slide:_,enterZone:v,leaveZone:y,beginSwitch:b}=iYe(')
b=edit(b,'className:`group/title relative min-w-0 select-none px-1`,children:', 'className:`group/title relative min-w-0 select-none px-1`,onPointerEnter:macNav.check,children:')
b=edit(b,'canPrev:e.prev.canGo&&!E,canNext:e.next.canGo&&!E,', 'canPrev:(e.prev.canGo||!!(b?.sourceRef?.providerData?.macFollow&&!re))&&!E,canNext:(e.next.canGo||!!(b?.sourceRef?.providerData?.macFollow&&!re))&&!E,')
b=edit(b,'(0,X.jsx)(AWe,{option:yW.outputDevice,onDeviceChange:a})','(0,X.jsx)(MacMusicSettings,{}),(0,X.jsx)(AWe,{option:yW.outputDevice,onDeviceChange:a})')
b=edit(b,'if(!m)return;let g=ap(m);','if(!m||m.sourceRef?.providerData?.macFollow&&await macSkipCachedSong(m))return;let g=ap(m);')
b=edit(b,'pJ=setTimeout(()=>{pJ=null,yZe()},e)','pJ=setTimeout(()=>{pJ=null,yZe()},macDelay(e,dJ,document.hidden))')
b=edit(b,'Ce.current={handleNextTrack:xe,playSong:de};',`Ce.current={handleNextTrack:xe,playSong:de};
(0,Z.useEffect)(()=>{if(e)return;
const recoverable=()=>{
 const st=J.getState(),ref=st.currentSong?.sourceRef
 if(st.isFmMode||st.isLoadingToPlay||(st.currentSong&&ref?.providerId!=='appleMusic'))return null
 const restored=ref?.providerData?.macFollow===true||(!st.currentSong&&macCachedFollow)
 if(!restored&&(st.playerState===G.PLAYING||kJ()&&dJ))return null
 return {restored,pausedPid:!st.currentSong&&typeof macCachedFollow==='string'?macCachedFollow:null,attached:!!(restored&&kJ()&&dJ?.announced&&!dJ.handedOver)}
};
const probe=()=>{if(!macMayRestore())return;const detail=recoverable();if(detail)window.dispatchEvent(new CustomEvent('folia-mac-probe',{detail}))};
const first=setTimeout(probe,120),retry=setTimeout(probe,1100),timer=setInterval(probe,3500);
window.addEventListener('folia-mac-ready',probe);
const receive=ev=>{const {item:song,automatic}=ev.detail;
if(automatic&&!recoverable())return;
if(song?.sourceRef?.providerId!=='appleMusic'||!song.sourceRef.providerData?.macFollow)return;
macQueueStore.adopt(ev.detail.nativeTrack);macCachedFollow=false;console.info('[MacMusic] player handoff');Ce.current.playSong(song,[song],false,{shouldNavigateToPlayer:!automatic})};
const art=ev=>{let {id,pid,cover}=ev.detail; if(!cover?.startsWith('data:image/jpeg;base64,')&&!(pid&&/^https:\\/\\/([a-z0-9-]+\\.)+mzstatic\\.com\\//i.test(cover)))return;
const update=()=>{const st=J.getState(),ref=st.currentSong?.sourceRef;if(ref?.providerId==='appleMusic'&&ref.mediaId===id&&(!pid||ref.providerData?.macPid===pid)&&kJ()&&st.cachedCoverUrl!==cover)st.setCachedCoverUrl(cover)};
update();setTimeout(update,650);setTimeout(update,1900)};
window.addEventListener('folia-mac-art',art);window.addEventListener('folia-mac-track',receive);return ()=>{clearTimeout(first);clearTimeout(retry);clearInterval(timer);window.removeEventListener('folia-mac-ready',probe);window.removeEventListener('folia-mac-track',receive);window.removeEventListener('folia-mac-art',art)}},[e]);`)
b=edit(b,'KJ=(e,t)=>{if(!dJ||dJ.handedOver)return;', 'KJ=(e,t)=>{if(!dJ||dJ.handedOver||e.macWaiting)return;')
b=edit(b,'if(!I&&!n?.fromSong||L.length===0)',"if(I?.sourceRef?.providerData?.macFollow&&kJ()&&!n?.fromSong){window.dispatchEvent(new CustomEvent('folia-mac-skip',{detail:'next'}));return}if(!I&&!n?.fromSong||L.length===0)")
b=edit(b,'if(e||!I||L.length===0)return;let n=E?.()??null;', "if(e||!I||L.length===0)return;if(I.sourceRef?.providerData?.macFollow&&kJ()){window.dispatchEvent(new CustomEvent('folia-mac-skip',{detail:'previous'}));return}let n=E?.()??null;")
const buf=Buffer.from(b),delta=buf.length-entry.size
const data=Buffer.concat([archive.subarray(base,base+off),buf,archive.subarray(base+off+entry.size)])
function adjust(x){if(x.files)Object.values(x.files).forEach(adjust);else if(Number(x.offset)>off)x.offset=String(Number(x.offset)+delta)}
adjust(h);entry.size=buf.length
if(entry.integrity){let i=entry.integrity;i.hash=sha(buf);i.blocks=[];for(let j=0;j<buf.length;j+=i.blockSize)i.blocks.push(sha(buf.subarray(j,j+i.blockSize)))}
const json=Buffer.from(JSON.stringify(h)),n=Math.ceil(json.length/4)*4,head=Buffer.alloc(n+16)
;[4,n+8,n+4,json.length].forEach((v,i)=>head.writeUInt32LE(v,4*i));json.copy(head,16)
out('app.asar',Buffer.concat([head,data]))
// No destination writes until all source hashes, injection points and compilation pass.
const scratch=fs.mkdtempSync(path.join(path.dirname(__dirname),'.native-build-'))
try{
    execFileSync('/usr/bin/clang',['-O2','-fobjc-arc','-fobjc-arc-exceptions','-framework','Cocoa','-framework','ApplicationServices','-bundle','-undefined','dynamic_lookup','-I'+path.resolve(process.execPath,'../../include/node'),path.join(__dirname,'queue.m'),'-o',path.join(scratch,'musicqueue.node')])
    out(mod+'musicqueue.node',fs.readFileSync(path.join(scratch,'musicqueue.node')))
}finally{fs.rmSync(scratch,{recursive:true,force:true})}
// Refuse an existing destination, including symlinks and running copies.
fs.mkdirSync(path.dirname(root))
execFileSync('/bin/cp',['-cR','/Applications/Folia.app/',path.dirname(root)])
for(const [name,bytes] of pending)fs.writeFileSync(root+'/Resources/'+name,bytes)
for(const [key,value] of [['ElectronAsarIntegrity:Resources/app.asar:hash',sha(json)],['CFBundleDisplayName','Folia Native'],['NSAppleEventsUsageDescription','允许 Folia 控制「音乐」的原生队列并同步曲目与播放进度。']]){
    const plist=root+'/Info.plist',pl='/usr/libexec/PlistBuddy'
    try{execFileSync(pl,['-c','Set :'+key+' '+value,plist],{stdio:'pipe'})}
    catch{execFileSync(pl,['-c','Add :'+key+' string '+value,plist])}
}
console.log('Built',root,sha(json))
