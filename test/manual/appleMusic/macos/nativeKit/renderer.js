/* global bTe, Qs, U, X, Z, q -- Provided by the pinned Folia client bundle at the insertion point in build.cjs. */
// Use Folia's existing OpenCC converter. Only metadata for duration-compatible candidates crosses this event.
window.addEventListener('folia-mac-fold',({detail})=>{
    const values=detail?.values
    if(Array.isArray(values)&&values.length<=78&&values.every(s=>typeof s==='string'&&s.length<=1024)){
        detail.folded=values.map(s=>bTe(s))
    }
})
// Included in the pinned renderer bundle. Reuse Folia's own setting rows and switches.
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
let macPrefs=null, macCachedFollow=false
function macMayRestore(){
    return macPrefs?.enabled!==false && macPrefs?.autoReconnect!==false && macPrefs?.following!==false
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
async function macSkipCachedSong(song){
    const ref=song?.sourceRef
    if(ref?.providerId!=='appleMusic'||!ref.providerData?.macFollow)return false
    if(!macPrefs)await new Promise(resolve=>{
        const done=()=>{clearTimeout(timeout);window.removeEventListener('folia-mac-settings',done);resolve()}
        const timeout=setTimeout(done,900)
        window.addEventListener('folia-mac-settings',done)
        window.dispatchEvent(new CustomEvent('folia-mac-config'))
    })
    if(!macMayRestore())return false
    // Preserve the migration hint without publishing a stale song, theme or queue.
    macCachedFollow=ref.providerData.macPid||true
    window.dispatchEvent(new CustomEvent('folia-mac-ready'))
    return true
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function macDelay(delay,session,hidden){
    const ref=session?.song?.sourceRef
    if(delay!==500||ref?.providerId!=='appleMusic'||ref.providerData?.macFollow!==true||
    !session.announced||session.starting||session.seekPending||session.seeking||session.ended)return delay
    if(!session.playing)return 2200
    const left=session.durationSec-session.clock.read()
    if(!session.durationSec||left<15)return delay
    return hidden?1600:900
}
window.addEventListener('folia-mac-settings',event=>{
    const next=event.detail
    if(typeof next?.enabled!=='boolean'||typeof next.autoReconnect!=='boolean')return
    const was=macMayRestore()
    macPrefs=next
    if(!was&&macMayRestore())window.dispatchEvent(new CustomEvent('folia-mac-ready'))
})
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function MacMusicSettings(){
    const [prefs,setPrefs]=Z.useState(macPrefs)
    const [error,setError]=Z.useState(false)
    const [pending,setPending]=Z.useState(false)
    const en=!/^zh/i.test(U().i18n.language||navigator.language)
    Z.useEffect(()=>{
        const update=ev=>{
            setPending(false)
            setError(!ev.detail||ev.detail.saved===false)
            setPrefs(macPrefs)
        }
        window.addEventListener('folia-mac-settings',update)
        window.dispatchEvent(new CustomEvent('folia-mac-config'))
        return ()=>window.removeEventListener('folia-mac-settings',update)
    },[])
    const row=(key,label,hint,disabled=false)=>X.jsx(q,{label,hint,disabled,
        children:X.jsx(Qs,{checked:!!prefs?.[key],disabled:disabled||!prefs||pending,
            onChange:value=>{
                setPending(true)
                window.dispatchEvent(new CustomEvent('folia-mac-config',{detail:{key,value}}))
            }})})
    return X.jsxs(X.Fragment,{children:[
        row('enabled',en?'Apple Music · Native playback':'Apple Music · 原生模式',
            error?(en?'Could not save. Reopen settings to retry.':'保存失败，请重新打开设置。'):
                !prefs?(en?'Apple Music source unavailable':'Apple Music 音源未就绪'):
                    en?'Prefer the Music library for new requests. Use ⇧⌘M to follow the Mac queue.':
                        '点歌优先使用本机资料库，未匹配时使用网页。按 ⇧⌘M 跟随「音乐」队列。'),
        row('autoReconnect',en?'Restore native queue':'自动恢复上次跟随',
            en?'Reconnect to a playing queue on launch. Paused songs stay paused.':
                '启动时接回正在播放的队列，已暂停的歌曲保持暂停。',!prefs?.enabled)
    ]})
}
