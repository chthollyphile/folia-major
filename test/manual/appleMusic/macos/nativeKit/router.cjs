const {execFile}=require('node:child_process')
const path=require('node:path')
// Bound both the child lifetime and the caller's wait. A lost exit callback
// must never keep the command chain pending. Only terminate our own osascript.
function budget(op){
    if(op==='status'||op==='diagnose')return 1600
    if(['play','playlist','next','previous'].includes(op))return 7500
    if(['library','lists'].includes(op))return 6000
    return 2400
}
const unavailable=()=>Object.assign(Error('「音乐」暂时无响应，正在等待恢复。请稍后重试。'),{code:'MUSIC_TIMEOUT'})
function music(args){
    return new Promise((resolve,reject)=>{
        const ms=budget(args.op)
        const timer=setTimeout(()=>reject(unavailable()),ms+100)
        try{
            execFile('/usr/bin/osascript',['-l','JavaScript',path.join(__dirname,'music.js'),JSON.stringify(args)],
                {timeout:ms,killSignal:'SIGKILL',maxBuffer:32*1024*1024},(err,data)=>{
                    clearTimeout(timer)
                    if(err)return reject(err.killed?unavailable():err)
                    try{resolve(JSON.parse(data))}catch(e){reject(e)}
                })
        }catch(e){clearTimeout(timer);reject(e)}
    })
}
const key=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
function match(rows,s){
    if(!key(s.title)||!key(s.artist))return null
    const hits=rows.filter(t=>key(t.title)===key(s.title)&&key(t.artist)===key(s.artist)&&
    (!s.durationMs||!t.durationMs||Math.abs(t.durationMs-s.durationMs)<2500))
    const exact=hits.filter(t=>key(t.album)===key(s.album))
    return exact.length===1?exact[0]:hits.length===1?hits[0]:null
}
const ok=(data={})=>({ok:true,data})
function createRouter(web,transport=music,changed=()=>{},now=Date.now){
    let active=null,lib=[],expires=0,enabled=true,chain=Promise.resolve(),isWeb=false
    let lastPoll=null,retryAt=null,failures=0,epoch=0,poll=null
    // Only a fresh read may close the circuit. Writes from before the timeout
    // are never retried, even if a later status request succeeds.
    async function run(args){
        if(retryAt!==null&&(args.op!=='status'||now()<retryAt))throw unavailable()
        try{
            const result=await transport(args)
            if(retryAt!==null&&args.op==='status'&&(result.pid||['closed','stopped'].includes(result.state))){
                failures=0
                retryAt=null
                if(active)changed(active.follow?'跟随原生队列':'原生点播',active.follow)
                else changed('就绪')
            }
            return result
        }catch(e){
            if(e?.code==='MUSIC_TIMEOUT'){
                if(retryAt===null)changed('等待「音乐」恢复')
                epoch++
                retryAt=now()+Math.min(8000,2000*2**Math.min(failures++,2))
            }
            throw e
        }
    }
    async function ready(){
        if(retryAt===null)return true
        if(active||now()<retryAt)return false
        await run({op:'status'})
        return retryAt===null
    }
    function serial(f,guard=false){
        poll=null
        const generation=epoch,submitted=now()
        const job=chain.then(()=>{
            if(guard&&(generation!==epoch||now()-submitted>3000))throw unavailable()
            return f()
        })
        chain=job.catch(()=>{})
        return job
    }
    async function pauseNative(){
        if(active)await run({op:'pause',pid:active.pid})
    }
    async function silence(){
        if(isWeb){await web.request('pause');isWeb=false}
    }
    function bind(s,id,follow,pending=false){
        active={...s,id,follow,missing:0}
        if(pending){
            active.pending=now()
            lastPoll=null
            changed('正在同步「音乐」')
            return
        }
        lastPoll=now()
        changed(follow?'跟随原生队列':'原生点播',follow)
    }
    function stage(s){
        bind(s,'i.Mac'+s.pid,true,true)
        return s
    }
    // A renderer that has lost its player stops requesting playbackStatus.
    // Reattach to a live queue without issuing any transport command.
    function reconnect(attached,allowed,pausedPid){
        return serial(async()=>{
            if(!enabled||isWeb||active&&!active.follow||!allowed())return null
            if(active?.pending!=null&&now()-active.pending<7000)return null
            if(lastPoll!==null&&now()-lastPoll<(attached?6000:1400))return null
            const s=await run({op:'status'})
            // On cold start the same paused song may be displayed only after Music confirms its identity.
            const samePaused=!active&&s.state==='paused'&&s.pid===pausedPid
            if(!s.pid||!s.title||(!samePaused&&s.state!=='playing')||!enabled||!allowed())return null
            return stage(s)
        })
    }
    async function start(args){
        const generation=epoch,submitted=now(),blocked=!!active&&retryAt!==null
        return serial(async()=>{
            const expired=()=>args.op==='next'&&args.deadlineMs!=null&&now()>=args.deadlineMs
            if(expired())return {error:'skipTimeout'}
            if(args.op!=='status'&&(blocked||generation!==epoch||now()-submitted>3000||!await ready())){
                if(args.op==='next'&&args.deadlineMs!=null)return {error:'skipTimeout'}
                return {error:'unresponsive'}
            }
            // The preceding command can hand playback back to the web while this skip waits.
            if((args.op==='next'||args.op==='previous')&&
                (!active?.follow||active.pid!==args.pid||isWeb))return {error:'changed'}
            if(args.op!=='status')await silence()
            if(expired())return {error:'skipTimeout'}
            const s=await run(args)
            if(args.op==='next'&&s.error==='skipTimeout')return s
            if(!s.pid)throw Error('请先在「音乐」中播放歌曲，再接管播放。')
            if(args.op==='status')await silence()
            if(args.op==='status'||args.op==='playlist')enabled=true
            return stage(s)
        })
    }
    async function handle(op,p){
    // Metadata and artwork can arrive after another track has already started.
    // An adoption may observe the current song, never start a new one.
        if(op==='playSong'&&p.mac?.follow&&p.mac.adopting){
            const stale={ok:false,error:'stale-request'}
            if(!active?.follow||active.pid!==p.mac.pid||typeof p.catalogId!=='string'||!/^([0-9]{1,40}|i\.[a-zA-Z0-9]{1,100})$/.test(p.catalogId))return stale
            const s=await run({op:'status'})
            if(s.pid!==p.mac.pid){
                if(active.pending!=null)active.pending=now()-7000
                return stale
            }
            bind(s,p.catalogId,true)
            return ok({native:true})
        }
        if(op==='playSong'&&enabled&&p.mac&&typeof p.catalogId==='string'&&/^(\d{1,40}|i\.[a-zA-Z0-9]{1,100})$/.test(p.catalogId)){
            const seconds=Number.isFinite(p.startSec)?Math.max(0,p.startSec):0
            if(p.adoptCurrent&&active?.pending&&active.id===p.catalogId&&!active.follow){
                active.pending=0;return ok({native:true,nativePid:active.pid})
            }
            if(p.mac.follow&&/^[0-9A-F]{16}$/i.test(p.mac.pid)){
                const s=await run({op:'status'})
                if(s.pid===p.mac.pid){await silence();bind(s,p.catalogId,true);return ok({native:true})}
            }
            try{
                if(Date.now()>expires){lib=await run({op:'library'});expires=Date.now()+90000}
                const t=match(lib,p.mac)
                if(t){
                    await silence()
                    const s=await run({op:'play',pid:t.pid,seconds})
                    bind(s,p.catalogId,false)
                    return ok({native:true,nativePid:t.pid})
                }
            }catch(e){if(e?.code==='MUSIC_TIMEOUT')throw e;console.warn('[MacMusic] cannot play',e.message.slice(-170));expires=0}
        }
        if(op==='playSong'||op==='playStation'){
            await pauseNative();active=null
            const {mac,...args}=p
            if(args.catalogId?.startsWith('i.Mac')&&mac?.pid)return {ok:false,error:'playback-failed'}
            changed('网页播放',false)
            isWeb=true
            return web.request(op,args)
        }
        if(!active){const {macNext,...args}=p;return web.request(op,args)}
        const a=active
        if(op==='playbackStatus'){
            const s=await run({op:'status',knownPid:a.pending==null&&a.title&&a.durationMs>0?a.pid:undefined}).catch(()=>({state:'changing'}))
            if(retryAt!==null){
                // Freeze the last confirmed position. Reporting stopped/end here
                // can make the host advance the song on a transport failure.
                return ok({catalogId:a.id,isPlaying:false,state:3,durationMs:a.durationMs,positionMs:a.positionMs,macFollow:a.follow})
            }
            if(s.pid)lastPoll=now()
            if(s.pid&&s.pid!==a.pid){
                if(a.follow){
                    stage(s)
                    return ok({...s,catalogId:active.id,macChange:s,isPlaying:s.state==='playing',state:2})
                }
                if(a.next?.pid===s.pid&&a.durationMs>0&&a.positionMs>=a.durationMs-18000){
                    bind(s,a.next.id,false);active.pending=Date.now()
                    return ok({catalogId:a.next.id,isPlaying:s.state==='playing',state:2,durationMs:s.durationMs,positionMs:s.positionMs})
                }
                // A different song belongs to Music. Never pause it or trigger auto-next.
                active=null
                changed('已脱离 · 音乐已换歌')
                return ok({catalogId:a.id,isPlaying:false,state:3,durationMs:a.durationMs,positionMs:a.positionMs})
            }
            if(s.pid){
                if(a.follow&&a.missing>=5&&a.pending==null)changed('跟随原生队列',true)
                Object.assign(a,s,{missing:0})
            }
            else if(++a.missing>4){
                if(a.follow&&a.missing===5)changed('等待「音乐」恢复')
                if(!a.follow&&s.state==='stopped')return ok({catalogId:a.id,positionMs:a.durationMs,durationMs:a.durationMs,isPlaying:false,state:5})
                a.state='paused'
            }
            if(a.follow&&a.pending!=null&&now()-a.pending>=7000&&s.pid){
                a.pending=now()
                return ok({...s,macChange:s,catalogId:a.id,isPlaying:s.state==='playing',state:2})
            }
            return ok({catalogId:a.id,isPlaying:a.state==='playing',state:a.state==='playing'?2:3,
                durationMs:a.durationMs,positionMs:a.positionMs,macFollow:a.follow})
        }
        if(op==='prepareNext'&&!a.follow){
            const hit=p.macNext&&match(lib,p.macNext)
            a.next=hit&&p.nextIds?.length?{pid:hit.pid,id:p.nextIds[0]}:null
        }
        if(op==='prepareNext'||op==='setRepeatOne')return ok()
        if(['pause','resume','seek','setVolume'].includes(op)){
            if(op==='setVolume'&&!Number.isFinite(p.volume)||op==='seek'&&!Number.isFinite(p.seconds))return {ok:false,error:'invalid-request'}
            if(op==='pause'&&a.pending&&now()-a.pending<(a.follow?7000:3000))return ok()
            if(op==='setVolume'&&a.initialVolume===undefined){a.initialVolume=p.volume;return ok()}
            if(op==='setVolume'&&p.volume===a.initialVolume)return ok()
            const s=await run({op:op==='setVolume'?'volume':op,pid:a.pid,seconds:p.seconds,volume:p.volume})
            if(op==='setVolume'&&!s.stale)a.initialVolume=p.volume
            if(s.stale&&op==='resume'&&a.state==='paused'&&!a.follow)await run({op:'play',pid:a.pid,seconds:a.positionMs/1000})
            return ok()
        }
        return web.request(op,p)
    }
    return {
        request(op,p={}){
            if(!['playSong','playStation','pause','resume','seek','setVolume','setRepeatOne','prepareNext','playbackStatus'].includes(op))return web.request(op,p)
            const status=op==='playbackStatus'
            if(status&&poll&&active)return poll.then(result=>{
                // Only the first waiter dispatches a track handoff.
                if(!result?.data?.macChange)return result
                const {macChange,...data}=result.data
                return ok(data)
            })
            if(!status&&active&&retryAt!==null)return Promise.resolve({ok:false,error:'request-failed'})
            const job=serial(async()=>{
                if(!active&&enabled&&op==='playSong'&&p.mac&&!await ready())throw unavailable()
                return handle(op,p)
            },!status&&(!!active||!!p.mac)).catch(e=>{
                if(e.code!=='MUSIC_TIMEOUT')console.warn('[MacMusic]',e.message.slice(-180))
                return {ok:false,error:'request-failed'}
            })
            if(status&&active){
                poll=job
                job.then(()=>{if(poll===job)poll=null})
            }
            return job
        },
        start,reconnect,
        orphaned:()=>serial(async()=>{if(!active?.follow)await pauseNative()}),
        setEnabled(v){enabled=v;expires=0},
        get stalled(){return retryAt!==null},
        get current(){return active},get enabled(){return enabled}
    }
}
module.exports={music,match,createRouter}
