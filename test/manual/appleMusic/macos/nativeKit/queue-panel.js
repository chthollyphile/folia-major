/* global J, X, Z, gl -- Provided by the pinned Folia client bundle at the insertion point in build.cjs. */
// Compare the unlocalized Music metadata, not the best catalogue match.
function macIsNext(row,song){
    const key=v=>String(v||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
    if(!row||!key(song?.title)||key(row.title)!==key(song.title))return false
    const by=String(row.by||''),cut=by.indexOf(' — ')
    const artist=cut<0?by:by.slice(0,cut),album=cut<0?'':by.slice(cut+3)
    return !!key(artist)&&key(artist)===key(song.artist)&&(!album||!song.album||key(album)===key(song.album))
}
// Both queue surfaces subscribe to the same in-memory view. Keep one snapshot
// and let an in-flight read finish if the last panel closes, but stop polling.
function createMacQueueStore(){
    const empty=Object.freeze({}),listeners=new Set(),previews=new Set()
    let pid,view=empty,flight,timer,due=0,scrollTop=0,trackInfo,warm
    function publish(value){
        if(view===value)return
        view=value
        for(const notify of listeners)notify()
        for(const notify of previews)notify()
    }
    function schedule(){
        clearTimeout(timer)
        if(!listeners.size||flight||!pid)return
        timer=setTimeout(()=>request(pid,view.provisional?'advance':view.items?'probe':'read'),Math.max(0,due-Date.now()))
    }
    let flightRetry=0
    function finish(id,result){
        if(!flight||flight.id!==id)return
        const {action}=flight
        clearTimeout(flight.deadline)
        flight=null
        let wait=3000
        if(result?.switching){
            publish({...view,pid,acting:true})
        }else if(result?.error||!result){
            const error=action&&(!result||['offline','timeout','unavailable'].includes(result.error))?'unconfirmed':result?.error||'offline'
            wait=action?3600:error==='changed'?850:4000
            const retry=error==='changed'||error==='busy'
            if(retry&&view.provisional)wait=500
            if(!(retry&&view.provisional)&&(error!==view.error||view.acting)){
                const latest=result?.verified||view
                publish({...latest,pid,acting:false,error})
            }
            if(retry&&!listeners.size&&flightRetry++<3)warm=setTimeout(()=>request(pid,view.provisional?'advance':'read'),500)
        }else if(result.advanced&&view.provisional){
            const items=result.tail?[...view.items,result.tail]:view.items
            publish({pid,items,version:result.version,source:result.source,previous:result.previous||view.previous})
        }else if(result.unchanged){
            if(view.error||view.acting)publish({...view,error:null,acting:false})
        }else if(view.error||view.acting||!view.items||view.version!==result.version||view.source!==result.source){
            publish({pid,...result})
        }
        if(!result?.error)flightRetry=0
        due=Date.now()+wait
        schedule()
    }
    function request(track,op,offset,version){
        if(!track||track!==pid||flight?.action)return
        const action=op==='play'||op==='top'
        if(flight&&!action)return
        if(op==='open'&&view.error!=='hidden')return
        if(action&&(view.provisional||!view.items||view.error||version!==view.version))return
        clearTimeout(timer)
        clearTimeout(warm)
        clearTimeout(flight?.deadline)
        const id=crypto.randomUUID()
        flight={id,action,deadline:setTimeout(()=>finish(id,{error:action?'unconfirmed':'timeout'}),action?28500:15500)}
        if(action)publish({...view,acting:true})
        window.dispatchEvent(new CustomEvent('folia-mac-queue',{detail:{id,request:{op,pid,offset,version:op==='probe'?view.version:op==='advance'?view.fromVersion:version}}}))
    }
    window.addEventListener('folia-mac-queue-result',({detail})=>finish(detail?.id,detail?.result))
    function reset(track){
        clearTimeout(timer)
        clearTimeout(warm)
        clearTimeout(flight?.deadline)
        flight=null
        scrollTop=0
        flightRetry=0
        trackInfo=null
        pid=track
        due=0
        view=empty
    }
    // Called only by the accepted native handoff, before the player renders.
    // Preserve the suffix even if no queue surface is currently mounted.
    function adopt(song){
        if(!song?.pid)return
        if(song.pid===pid){trackInfo=song;return}
        const old=view,previous=trackInfo?.title,top=scrollTop
        const sequential=macIsNext(old.items?.[0],song)
        reset(song.pid)
        trackInfo=song
        if(sequential){
            scrollTop=Math.max(0,top-48)
            publish({pid,items:old.items.slice(1),source:old.source,previous,provisional:true,fromVersion:old.version})
        }else publish({pid})
        // A passive read never opens or changes a hidden Music sidebar.
        warm=setTimeout(()=>request(song.pid,sequential?'advance':'read'),300)
    }
    function peek(track){
        if(track===pid&&!flight&&Date.now()>=due)request(track,view.provisional?'advance':view.items?'probe':'read')
    }
    return {
        adopt,peek,
        watch(notify){previews.add(notify);return ()=>previews.delete(notify)},
        position:track=>track===pid?scrollTop:0,
        savePosition(track,top){if(track===pid)scrollTop=top},
        get:track=>track===pid?view:empty,
        subscribe(track,notify){
            if(track!==pid)reset(track)
            listeners.add(notify)
            if(listeners.size===1&&!flight){
                if(view.provisional&&!view.error)request(track,'advance')
                else if(!view.items||view.error)request(track,'read')
                else schedule()
            }
            return ()=>{listeners.delete(notify);if(!listeners.size)clearTimeout(timer)}
        },
        request
    }
}
const macQueueStore=createMacQueueStore()
function macQueueTitles(pid,view,prev,next){
    if(!pid)return {prev,next}
    return {prev:view.previous||null,next:view.items?.[0]?.title||null}
}
// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function useMacQueueTitles(prev,next){
    const pid=J(state=>{
        const ref=state.currentSong?.sourceRef
        return ref?.providerId==='appleMusic'&&ref.providerData?.macFollow?ref.providerData.macPid:null
    })
    const view=Z.useSyncExternalStore(macQueueStore.watch,()=>macQueueStore.get(pid))
    return {...macQueueTitles(pid,view,prev,next),check:pid?()=>macQueueStore.peek(pid):undefined}
}
function MacQueue({currentSong,queueScrollRef,shouldScrollToCurrent:open,query=''}){
    const h=X.jsx,hs=X.jsxs,pid=currentSong.sourceRef.providerData.macPid
    const subscribe=Z.useCallback(notify=>open&&pid?macQueueStore.subscribe(pid,notify):()=>{},[pid,open])
    const data=Z.useSyncExternalStore(subscribe,()=>macQueueStore.get(pid))
    const send=(...args)=>macQueueStore.request(pid,...args)
    Z.useLayoutEffect(()=>{
        const list=queueScrollRef?.current
        if(open&&list&&data.items)list.scrollTop=macQueueStore.position(pid)
    },[pid,open,queueScrollRef,!!data.items])
    const muted='var(--st-t3)',accent='var(--st-accent)',normal='var(--st-t1)'
    const compact={whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',display:'block'}
    const button={padding:'4px 7px',fontSize:12,borderRadius:6,color:'var(--st-t2)',flexShrink:0,cursor:'pointer'}
    const error=({unresponsive:'「音乐」暂时无响应，已暂停队列操作，恢复后将自动核对',ambiguous:'请直接在「音乐」中调整这个位置',permission:'请在系统设置中允许 Folia Native 控制「音乐」',hidden:'待播清单已收起',manualOpen:'请在「音乐」中手动展开待播清单，再刷新',closed:'「音乐」未打开',changed:'队列已变化，正在重新读取…',busy:'正在读取「音乐」…',menu:'无法打开歌曲菜单',menuTimeout:'等待歌曲菜单超时，未插播',skipTimeout:'切歌超时，未执行切歌。已完成的插播仍保留',unavailableAction:'「音乐」暂不支持此操作',unconfirmed:'操作结果未知，请核对「音乐」队列，勿重复操作',timeout:'「音乐」响应超时，正在重试…'})[data.error]||'暂时无法读取待播清单'
    const locked=!!(data.acting||data.error||data.provisional)
    function row(song,i){
        const now=i<0
        return hs('div',{className:'group flex items-center',style:{height:48,borderRadius:8,background:now?'var(--st-fill,rgba(127,127,127,.13))':undefined,padding:'0 6px 0 10px',gap:4},children:[
            hs(now?'div':'button',{type:now?undefined:'button',disabled:!now&&locked,'aria-label':now?'正在播放 '+song.title:'播放 '+song.title,onClick:now?undefined:()=>send('play',i,data.version),style:{flex:1,minWidth:0,textAlign:'left',cursor:now?'default':'pointer'},children:[
                h('span',{style:{...compact,fontSize:14,fontWeight:600,lineHeight:'20px',color:now?accent:normal},children:song.title}),
                h('span',{style:{...compact,fontSize:12,lineHeight:'17px',color:muted},children:song.by})
            ]}),
            now?h('span',{style:{...button,color:accent,cursor:'default'},children:'播放中'}):i===0?h('span',{style:{...button,cursor:'default'},children:'下一首'}):h('button',{type:'button',style:button,className:'opacity-60 hover:opacity-100',disabled:locked,title:'设为下一首','aria-label':'设为下一首 '+song.title,onClick:()=>send('top',i,data.version),children:'插播'})
        ]},now?'now':i)
    }
    const needle=query.trim().toLowerCase()
    const matches=s=>!needle||(s.title+' '+s.by).toLowerCase().includes(needle)
    return hs('div',{className:'select-none',children:[
        hs('div',{className:'flex items-center gap-2 pl-1',style:{height:36,fontSize:13,color:'var(--st-t2)'},children:[
            h('strong',{children:'播放队列'+(data.items?' '+(data.items.length+1):'')}),
            h('span',{style:{...compact,flex:1,color:muted,fontSize:12},children:data.acting?'同步中…':data.source||'Apple Music'}),
            h('button',{type:'button',style:button,disabled:!!data.acting,onClick:()=>send(data.error==='hidden'?'open':'read'),children:data.error==='hidden'?'展开待播清单':'刷新'})
        ]}),
        data.error||!data.items?h('div',{role:'status',style:{padding:'6px 10px',fontSize:12,color:'var(--st-t2)'},children:data.error?error:'正在同步「音乐」…'}):null,
        hs('div',{ref:queueScrollRef,onScroll:queueScrollRef?e=>macQueueStore.savePosition(pid,e.currentTarget.scrollTop):undefined,className:'st-scroll','data-wheel-scroll-region':'',style:{height:data.items?.length?'clamp(96px,calc(var(--pn-tab-room, 100vh) - 68px),336px)':48,overflowY:'auto',overscrollBehavior:'contain'},children:[
            row({title:currentSong.name,by:gl(currentSong)},-1),
            data.items?.map((s,i)=>matches(s)?row(s,i):null)
        ]})
    ]})
}

// eslint-disable-next-line no-unused-vars -- Referenced by the host code in build.cjs after insertion.
function macQueueSurface(module){
    return {...module,default:props=>props.currentSong?.sourceRef?.providerData?.macFollow?
        X.jsx(MacQueue,{currentSong:props.currentSong,shouldScrollToCurrent:true,query:props.query}):
        X.jsx(module.default,props)}
}
