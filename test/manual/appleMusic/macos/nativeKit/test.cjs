const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createRouter,match}=require('./router.cjs')
const one={pid:'AAAAAAAAAAAAAAAA',title:'One',artist:'A',album:'X',durationMs:100000,positionMs:97000,state:'playing'}
const two={...one,pid:'BBBBBBBBBBBBBBBB',title:'Two',positionMs:3900}
function fixture(){
    let current=one
    const events=[]
    const native=async p=>{
        events.push(p.op)
        if(p.op==='library')return [one,two]
        if(p.op==='play')current=p.pid===two.pid?two:one
        return current
    }
    const web={request:async(op,p={})=>{events.push('web:'+op);assert(!p.mac&&!p.macNext);return {ok:true}}}
    const r=createRouter(web,native)
    return {r,events,set:s=>current=s}
}
test('reject duplicate and wrong version',()=>{
    assert.equal(match([one,{...one,pid:two.pid}],one),null)
    assert.equal(match([one],{...one,durationMs:120000}),null)
})
test('follow natural overlap without interrupting or restarting Music',async()=>{
    const {r,events,set}=fixture()
    await r.start({op:'playlist'})
    const adopt=(s,id)=>r.request('playSong',{catalogId:id,mac:{...s,follow:true,adopting:true}})
    await adopt(one,'1')
    set({state:'changing'})
    assert.equal((await r.request('playbackStatus')).data.isPlaying,true)
    set(two)
    const data=(await r.request('playbackStatus')).data
    assert.equal(data.macChange.pid,two.pid)
    await adopt(two,'2')
    const state=(await r.request('playbackStatus')).data
    assert.equal(state.catalogId,'2')
    assert.equal(state.positionMs,3900)
    assert.deepEqual(events.filter(x=>x!=='status'),['playlist'])
})
test('native point play, controls and transition to web',async()=>{
    const {r,events}=fixture()
    assert.equal((await r.request('playSong',{catalogId:'1',mac:one})).data.nativePid,one.pid)
    for(const op of ['pause','resume','seek'])await r.request(op,{seconds:5})
    await r.request('playSong',{catalogId:'3',mac:{...one,title:'Unknown'}})
    assert.deepEqual(events,['library','play','pause','resume','seek','pause','web:playSong'])
})
test('hand over matching native next track without restarting',async()=>{
    const {r,events,set}=fixture()
    await r.request('playSong',{catalogId:'1',mac:one})
    await r.request('prepareNext',{macNext:two,nextIds:['2']})
    set(two)
    assert.equal((await r.request('playbackStatus')).data.catalogId,'2')
    await r.request('playSong',{catalogId:'2',mac:two,adoptCurrent:true})
    assert.deepEqual(events,['library','play','status'])
})
test('web mode preserves existing Apple Music requests',async()=>{
    const {r,events}=fixture()
    r.setEnabled(false)
    await r.request('playSong',{catalogId:'1',mac:one})
    await r.request('prepareNext',{macNext:two,nextIds:['2']})
    await r.request('lyrics',{songId:'1'})
    assert.deepEqual(events,['web:playSong','web:prepareNext','web:lyrics'])
})
test('late follow metadata cannot replay a stale song or open web playback',async()=>{
    const {r,events,set}=fixture()
    await r.start({op:'status'})
    const adopt=(s,id)=>r.request('playSong',{catalogId:id,mac:{...s,follow:true,adopting:true}})
    await adopt(one,'1')
    set(two)
    assert.equal((await adopt(one,'1')).error,'stale-request')
    assert.equal((await r.request('playbackStatus')).data.macChange.pid,two.pid)
    await adopt(two,'2')
    assert.equal((await adopt(one,'1')).error,'stale-request')
    await r.orphaned()
    assert.equal(r.current.pid,two.pid)
    assert.ok(events.every(op=>op==='status'))
})
test('follow remains intact when only future point-play preference changes',async()=>{
    const {r,events,set}=fixture()
    await r.start({op:'status'})
    r.setEnabled(false)
    set(two)
    await r.request('playbackStatus')
    const res=await r.request('playSong',{catalogId:'2',mac:{...two,follow:true,adopting:true}})
    assert.equal(res.data.native,true)
    assert.equal(r.enabled,false)
    assert.deepEqual(events,['status','status','status'])
})
test('another song takes over near the end of a point request without pause or auto-next',async()=>{
    const {r,events,set}=fixture()
    await r.request('playSong',{catalogId:'1',mac:one})
    set(two)
    const {data}=await r.request('playbackStatus')
    assert.equal(data.state,3)
    assert.equal(data.isPlaying,false)
    assert.equal(r.current,null)
    await r.orphaned()
    assert.deepEqual(events,['library','play','status'])
})
test('failed follow does not pause a running web song',async()=>{
    const {r,events,set}=fixture()
    r.setEnabled(false)
    await r.request('playSong',{catalogId:'1',mac:one})
    set({state:'stopped'})
    await assert.rejects(r.start({op:'status'}),/请先/)
    assert.deepEqual(events,['web:playSong','status'])
})
test('JXA diagnostics only read playback settings, repeat is explicit and bounded',()=>{
    const vm=require('node:vm')
    const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'music.js'),'utf8')
    let running=false,repeat='one',pending,reads=0,writes=[],plays=[]
    const m={running:()=>running,playerState:()=>one.state,shuffleEnabled:()=>true,airplayEnabled:()=>false,
        get songRepeat(){return ()=>{if(pending&&++reads>=3){repeat=pending;pending=null}return repeat}},set songRepeat(v){writes.push(v);pending=v;reads=0},
        libraryPlaylists:[{tracks:{persistentID:()=>[one.pid],0:{persistentID:()=>one.pid}}}],
        play:(t,options)=>plays.push(options?.once),currentTrack:{persistentID:()=>one.pid,name:()=>one.title,
            artist:()=>one.artist,album:()=>one.album,duration:()=>100},playerPosition:()=>1}
    const run=vm.runInNewContext(source+'\nrun',{Application:()=>m,delay:()=>{}})
    const send=p=>JSON.parse(run([JSON.stringify(p)]))
    assert.deepEqual(send({op:'diagnose'}),{state:'closed'})
    running=true
    assert.deepEqual(send({op:'diagnose'}),{state:'playing',shuffle:true,airplay:false,repeat:'one'})
    assert.throws(()=>send({op:'repeat',mode:'invalid'}))
    assert.deepEqual(writes,[])
    for(const mode of ['all','off']) assert.equal(send({op:'repeat',mode}).repeat,mode)
    assert.deepEqual(writes,['all','off'])
    send({op:'play',pid:one.pid})
    assert.deepEqual(plays,[true])
})
function linkFixture(){
    let current=one,now=10000
    const calls=[],modes=[]
    const r=createRouter({request:async op=>{calls.push('web:'+op);return {ok:true}}},async p=>{
        calls.push(p.op)
        if(current instanceof Error)throw current
        return current
    },s=>modes.push(s),()=>now)
    const join=s=>r.request('playSong',{catalogId:'i.Mac'+s.pid,mac:{...s,follow:true,adopting:true}})
    return {r,calls,modes,join,set:s=>current=s,advance:ms=>now+=ms}
}
test('reconnect reads the current position and healthy polling suppresses duplicate probes',async()=>{
    const {r,calls,modes,join,advance}=linkFixture()
    const probe=()=>r.reconnect(true,()=>true)
    assert.equal((await probe()).positionMs,97000)
    assert.equal(modes.at(-1),'正在同步「音乐」')
    assert.equal(await probe(),null)
    assert.equal((await join(one)).ok,true)
    assert.equal(modes.at(-1),'跟随原生队列')
    const {data}=await r.request('playbackStatus')
    assert.equal(data.positionMs,97000)
    advance(5500)
    assert.equal(await probe(),null)
    assert.deepEqual(calls,['status','status','status'])
    advance(600)
    assert.equal((await probe()).pid,one.pid)
    assert.equal(calls.length,4)
})
test('late adoption error permits recovery on the next check and never plays the prior track',async()=>{
    const {r,calls,set,join}=linkFixture()
    await r.reconnect(false,()=>true)
    set(two)
    assert.equal((await join(one)).error,'stale-request')
    assert.equal((await r.reconnect(false,()=>true)).pid,two.pid)
    assert.equal((await join(two)).ok,true)
    assert.ok(calls.every(x=>x==='status'))
})
test('missing Music, paused Music, blocked preferences and web playback never trigger transport',async()=>{
    const {r,calls,set}=linkFixture()
    const probe=()=>r.reconnect(false,()=>true)
    assert.equal(await r.reconnect(false,()=>false),null)
    r.setEnabled(false)
    assert.equal(await probe(),null)
    assert.deepEqual(calls,[])
    r.setEnabled(true)
    for(const s of [{state:'closed'},{state:'changing'},{state:'stopped'},{...one,state:'paused'}]){
        set(s);assert.equal(await probe(),null)
    }
    assert.equal(r.current,null)
    await r.request('playStation',{stationId:'radio'})
    set(two)
    assert.equal(await probe(),null)
    assert.deepEqual(calls,['status','status','status','status','web:playStation'])
})
test('temporary status errors recover the same session without restarting the song',async()=>{
    const {r,calls,set,join,modes}=linkFixture()
    await r.start({op:'status'})
    await join(one)
    set(Error('timed out'))
    for(let i=0;i<5;i++)await r.request('playbackStatus')
    assert.equal(modes.at(-1),'等待「音乐」恢复')
    set({...one,positionMs:99000})
    const {data}=await r.request('playbackStatus')
    assert.equal(data.isPlaying,true)
    assert.equal(data.positionMs,99000)
    assert.equal(modes.at(-1),'跟随原生队列')
    assert.ok(calls.every(x=>x==='status'))
})
test('first reconnect hands off without waiting for catalog or artwork and drops late covers',async()=>{
    const vm=require('node:vm')
    const code=require('node:fs').readFileSync(require('node:path').join(__dirname,'follow.js'),'utf8')
    const events=[],resolvers=[]
    const ctx={window:{dispatchEvent:e=>events.push(e)},CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail}},
        setTimeout:()=>{},searchAppleMusic:()=>new Promise(()=>{}),
        host:()=>({call:op=>op==='macArt'?new Promise(resolve=>resolvers.push(resolve)):Promise.resolve(one)})}
    const follow=vm.runInNewContext(code+'\nfollowMacTrack',ctx)
    const work=follow(one,true)
    assert.equal(events[0].detail.item.name,one.title)
    assert.equal(events[0].detail.automatic,true)
    await work
    await follow(two,true)
    resolvers[0]('first')
    resolvers[1]('second')
    await new Promise(r=>setImmediate(r))
    assert.deepEqual(events.map(e=>e.type),['folia-mac-track','folia-mac-track','folia-mac-art'])
    assert.equal(events.at(-1).detail.cover,'second')
})
test('disabling automatic recovery while a status read is in flight discards the result',async()=>{
    let resolve,enabled=true
    const r=createRouter({},()=>new Promise(r=>{resolve=r}))
    const request=r.reconnect(false,()=>enabled)
    await Promise.resolve()
    enabled=false
    resolve(one)
    assert.equal(await request,null)
    assert.equal(r.current,null)
})
test('connection errors release the serial queue and a later probe succeeds',async()=>{
    const {r,set,calls}=linkFixture()
    set(Error('timeout'))
    await assert.rejects(r.reconnect(false,()=>true),/timeout/)
    set(two)
    assert.equal((await r.reconnect(false,()=>true)).pid,two.pid)
    assert.deepEqual(calls,['status','status'])
})
test('a point request keeps ownership and never becomes automatic follow',async()=>{
    const {r,events}=fixture()
    await r.request('playSong',{catalogId:'1',mac:one})
    assert.equal(await r.reconnect(false,()=>true),null)
    assert.equal(r.current.follow,false)
    assert.deepEqual(events,['library','play'])
})

const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
function snippet(file,expr,ctx={}){
    return vm.runInNewContext(fs.readFileSync(path.join(__dirname,file),'utf8')+'\n'+expr,ctx)
}
const song={sourceRef:{providerId:'appleMusic',providerData:{macFollow:true}}}
function renderer(){
    const window=new EventTarget()
    const js=snippet('renderer.js','({macDelay,macSkipCachedSong,macMayRestore})',{window,CustomEvent,setTimeout,clearTimeout})
    return {...js,window,send:detail=>window.dispatchEvent(new CustomEvent('folia-mac-settings',{detail}))}
}
test('startup shields a follow session, preserves regular cached songs and respects disabled recovery',async()=>{
    const {window,send,macSkipCachedSong:skip}=renderer()
    let probes=0
    window.addEventListener('folia-mac-ready',()=>probes++)
    assert.equal(await skip({}),false)
    const pending=skip(song)
    send({enabled:true,autoReconnect:false})
    assert.equal(await pending,false)
    assert.equal(probes,0)
    send({enabled:true,autoReconnect:true})
    assert.equal(await skip(song),true)
    assert.equal(probes,2)
    send({enabled:false,autoReconnect:true})
    assert.equal(await skip(song),false)
    send({enabled:true,autoReconnect:true,following:false})
    assert.equal(await skip(song),false)
})
test('poll less only for stable native playback and retain precise transition checks',()=>{
    const {macDelay:delay}=renderer()
    const active={song,announced:true,playing:true,durationSec:200,clock:{read:()=>100}}
    assert.equal(delay(500,active,false),900)
    assert.equal(delay(500,active,true),1600)
    assert.equal(delay(500,{...active,playing:false}),2200)
    for(const change of [{song:{}},{announced:false},{seekPending:true},{durationSec:110},{starting:true},{durationSec:null}]){
        assert.equal(delay(500,{...active,...change},true),500)
    }
    assert.equal(delay(2000,active,true),2000)
})
test('JXA skips metadata on a stable PID, refreshes it on change and rejects mid-read switches',()=>{
    let pid=one.pid,reads=0,flip=false
    const m={running:()=>true,playerState:()=>one.state,playerPosition:()=>{if(flip)pid=two.pid;return 8},
        currentTrack:{persistentID:()=>pid,name:()=>{reads++;return 'New'},artist:()=>'',album:()=>'',duration:()=>90}}
    const run=snippet('music.js','run',{Application:()=>m})
    const get=()=>JSON.parse(run([JSON.stringify({op:'status',knownPid:one.pid})]))
    assert.deepEqual(get(),{state:'playing',pid:one.pid,positionMs:8000})
    assert.equal(reads,0)
    flip=true
    assert.equal(get().state,'changing')
    assert.equal(get().title,'New')
    assert.equal(reads,1)
})
test('compact samples preserve duration, title and complete retry payloads',async()=>{
    let time=0
    const r=createRouter({},async p=>p.knownPid?{pid:one.pid,state:'playing',positionMs:7200}:one,()=>{},()=>time)
    await r.start({op:'status'})
    time+=7500
    assert.equal((await r.request('playbackStatus')).data.macChange.title,one.title)
    await r.request('playSong',{catalogId:'1',mac:{...one,follow:true,adopting:true}})
    const {data}=await r.request('playbackStatus')
    assert.equal(data.positionMs,7200)
    assert.equal(data.durationMs,one.durationMs)
    assert.equal(r.current.title,one.title)
})
test('artwork coalesces reads, refreshes expired data and bounds the LRU',async()=>{
    let reads=0,time=0
    const deps={'node:child_process':{execFile:(bin,args,opts,cb)=>{reads++;setImmediate(cb,null,'«data JPEGabcd»')}},
        electron:{nativeImage:{createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:200}),toJPEG:()=>Buffer.alloc(100)})}}}
    const {get,cache}=snippet('artwork.cjs','({get:module.exports,cache})',{module:{},require:id=>deps[id],Date:{now:()=>time},Buffer,console:{info(){}}})
    assert.equal(get('bad'),null)
    const a=get(one.pid)
    assert.equal(a,get(one.pid))
    assert.equal(await a,get(one.pid))
    assert.equal(reads,1)
    for(let i=0;i<31;i++)await get(String(i).padStart(16,'0'))
    await get(one.pid)
    await get(two.pid)
    assert.equal(cache.size,32)
    assert.equal(cache.has(one.pid),true)
    assert.equal(cache.has('0000000000000000'),false)
    time=1800001
    await get(one.pid)
    assert.equal(reads,34)
})
const catalog={id:'23',title:'One',album:{name:'X'},durationMs:100500,artists:[{name:'A'}],data:{resourceType:'songs'}}
test('lyric matching supports collaborators but avoids uncertain recordings',()=>{
    const select=snippet('follow.js','chooseMacSong')
    const duet={...catalog,artists:[{name:'B'},{name:'A'}]}
    assert.equal(select({...one,artist:'A & B'},[duet,catalog]),duet)
    assert.equal(select(one,[duet]),null)
    assert.equal(select(one,[catalog,{...catalog,id:'25'}]),null)
    assert.equal(select(one,[{...catalog,durationMs:90000}]),null)
    assert.equal(select(one,[catalog,{...catalog,album:{name:'Live'}}]),catalog)
})
test('catalog requests coalesce and cache only successful matches',async()=>{
    let calls=0
    const find=snippet('follow.js','findMacSong',{setTimeout,clearTimeout,searchAppleMusic:async()=>({items:++calls===1?[]:[catalog]})})
    assert.equal(await find(one),null)
    await Promise.all([find(one),find(one)])
    assert.equal(await find(one),catalog)
    assert.equal(calls,2)
    await find({...one,album:'other'})
    assert.equal(calls,3)
})
test('late lyrics are discarded and duplicate requests share one lookup per track',async()=>{
    let resolve,calls=0
    const read=snippet('follow.js','({followMacTrack,macLyrics})',{window:new EventTarget(),CustomEvent,setTimeout,clearTimeout,
        host:()=>({call:async()=>null}),searchAppleMusic:async()=>({items:[catalog]}),
        getAppleMusicTtml:()=>new Promise(r=>{resolve=r;calls++})})
    const local={id:'i.Mac'+one.pid,data:{macPid:one.pid,macFollow:true}}
    await read.followMacTrack(one,true)
    const lyrics=Promise.all([read.macLyrics(local),read.macLyrics(local)])
    await new Promise(r=>setImmediate(r))
    assert.equal(calls,1)
    await read.followMacTrack(two,true)
    resolve('old')
    assert.deepEqual(await lyrics,[null,null])
})
test('only a confirmed cached paused song can be displayed on startup, with no transport commands',async()=>{
    const {r,set,calls,join}=linkFixture()
    set({...one,state:'paused'})
    assert.equal(await r.reconnect(false,()=>true,two.pid),null)
    const current=await r.reconnect(false,()=>true,one.pid)
    assert.equal(current.state,'paused')
    await join(one)
    assert.equal((await r.request('playbackStatus')).data.isPlaying,false)
    assert.deepEqual(calls,['status','status','status','status'])
})

const createQueue=require('./queue.cjs')
function queueFixture(titles=['One','Two','Three'],intercept=()=>{}){
    let active={pid:one.pid,follow:true}
    const events=[]
    const queue=createQueue(()=>active,async pid=>{events.push('next');assert.equal(pid,one.pid);return two},async json=>{
        const req=JSON.parse(json)
        events.push(req.op)
        const injected=intercept(req,titles)
        if(injected)return JSON.stringify(injected)
        if(req.op==='read'||req.op==='open')return JSON.stringify({
            count:titles.length+202,boundary:201,source:'Music',
            items:titles.map((title,i)=>({title,by:'artist',index:i+202}))
        })
        const i=req.index-202
        if(req.count!==202+titles.length||req.title!==titles[i])return '{"error":"changed"}'
        if(req.op==='top')titles.unshift(titles[i])
        if(req.op==='dedupe'){
            assert.equal(titles[req.head-202],titles[i]);titles.splice(i,1)
        }
        return '{"ok":true}'
    })
    const call=(op,version,offset)=>queue({op,version,offset,pid:one.pid})
    return {call,titles,events,set:value=>{active=value}}
}
test('Up Next coalesces concurrent reads, preserves duplicates and omits native row IDs',async()=>{
    const {call,events}=queueFixture(['B','B','C'])
    const [a,b]=await Promise.all([call('open'),call('read')])
    assert.deepEqual(a,b)
    assert.deepEqual(events,['open'])
    assert.deepEqual(a.items.map(x=>x.title),['B','B','C'])
    assert(!('index' in a.items[0]))
})
test('only an active native follow session can operate on the displayed queue',async()=>{
    const {call,events,set}=queueFixture()
    const {version}=await call('read')
    for(const op of ['remove','delete','dedupe','check','next'])assert.equal((await call(op,version,0)).error,'changed')
    for(const i of [-1,3,0.2,'1'])assert.equal((await call('top',version,i)).error,'changed')
    set({pid:one.pid,follow:false})
    assert.equal((await call('play',version,0)).error,'changed')
    set({pid:two.pid,follow:true})
    assert.equal((await call('top',version,1)).error,'changed')
    assert.deepEqual(events,['read'])
})
test('a changed Music order rejects the old click before advancing',async()=>{
    const {call,titles,events}=queueFixture()
    const {version}=await call('read')
    titles.reverse()
    assert.equal((await call('play',version,0)).error,'changed')
    const fresh=await call('read')
    assert.notEqual(fresh.version,version)
    assert.equal((await call('top',version,1)).error,'changed')
    assert.deepEqual(events,['read','check','read'])
})
test('Play Next with a priority copy moves one occurrence and preserves the others',async()=>{
    const {call,events,titles}=queueFixture(['A','B','C','B','D'])
    const {version}=await call('read')
    const result=await call('top',version,3)
    assert.deepEqual(titles,['B','A','B','C','D'])
    assert.deepEqual(result.items.map(i=>i.title),titles)
    assert.deepEqual(events,['read','top','read','dedupe','read'])
    assert.deepEqual(await call('play',result.version,0),{switching:true})
    assert.deepEqual(events.slice(-2),['check','next'])
})
test('natural queue changes during insertion prevent cleanup and playback',async()=>{
    const {call,events}=queueFixture(undefined,(req,titles)=>{
        if(req.op==='top'){titles.unshift('Two');titles[2]='Other';return {ok:true}}
    })
    const {version}=await call('read')
    assert.equal((await call('play',version,1)).error,'unconfirmed')
    assert.deepEqual(events,['read','top','read'])
})
test('read retries a transient update but never issues two playback commands',async()=>{
    let busy=true
    const {call,events}=queueFixture(undefined,req=>{
        if(req.op==='read'&&busy){busy=false;return {error:'busy'}}
    })
    const {version}=await call('open')
    assert.deepEqual(await call('play',version,1),{switching:true})
    assert.deepEqual(events,['open','top','read','read','dedupe','read','check','next'])
})
test('no autoplay on permission loss, failure or stale session',async()=>{
    const {call,events}=queueFixture(undefined,req=>req.op==='open'?{error:'permission'}:null)
    assert.equal((await call('open')).error,'permission')
    assert.equal((await call('play',undefined,0)).error,'changed')
    assert.deepEqual(events,['open'])
})
test('translated catalogue matches require unique first hits with matching IDs and duration',()=>{
    const match=snippet('follow.js','localizedMacSong')
    const local={...one,title:'曲名',artist:'歌手',album:'专辑'}
    const matched=match(local,[catalog],[catalog])
    assert.equal(matched.id,catalog.id)
    assert.equal(matched.title,local.title)
    assert.equal(matched.album.name,local.album)
    assert.equal(match(local,[catalog],[{...catalog,id:'321'}]),null)
    assert.equal(match(local,[catalog,catalog],[catalog]),null)
    assert.equal(match({...local,durationMs:98000},[catalog],[catalog]),null)
    assert.equal(match(one,[catalog],[catalog]),null)
})
test('the native lyric flow accepts localized metadata and retains the catalogue lyric ID',async()=>{
    const track={...one,title:'曲名',artist:'歌手',album:'专辑'}
    let count=0
    const mod=snippet('follow.js','({followMacTrack,macLyrics})',{window:new EventTarget(),CustomEvent,setTimeout,clearTimeout,
        host:()=>({call:async()=>null}),searchAppleMusic:async()=>{count++;return {items:[catalog]}},
        getAppleMusicTtml:async s=>'lyrics for '+s.id})
    await mod.followMacTrack(track,true)
    const result=await mod.macLyrics({id:'i.Mac'+track.pid,data:{macPid:track.pid,macFollow:true}})
    assert.equal(result,'lyrics for 23')
    assert.equal(count,2)
})

function panelFixture(){
    const window=new EventTarget(),timers=new Map(),calls=[]
    let now=100,id=0,notices=0
    const store=snippet('queue-panel.js','macQueueStore',{
        window,CustomEvent,crypto:require('node:crypto'),Date:{now:()=>now},
        setTimeout(fn,delay){timers.set(++id,{fn,when:now+delay});return id},
        clearTimeout(key){timers.delete(key)}
    })
    window.addEventListener('folia-mac-queue',e=>calls.push(e.detail))
    return {store,calls,subscribe:(pid=one.pid)=>store.subscribe(pid,()=>notices++),
        notices:()=>notices,
        reply(result,index=calls.length-1){
            window.dispatchEvent(new CustomEvent('folia-mac-queue-result',{detail:{id:calls[index].id,result}}))
        },
        advance(ms){
            now+=ms
            for(const [key,t] of [...timers])if(t.when<=now&&timers.delete(key))t.fn()
        }}
}
const panelList={version:'v1',source:'Q',items:[{title:'A'},{title:'B'}]}
test('rapid reopen and parallel surfaces reuse the same completed or pending request',()=>{
    const q=panelFixture()
    q.subscribe()()
    const close=q.subscribe()
    q.reply(panelList)
    const view=q.store.get(one.pid)
    q.store.savePosition(one.pid,192)
    const closeOther=q.subscribe()
    close();closeOther()
    q.advance(2000)
    q.subscribe()
    assert.equal(q.calls.length,1)
    assert.equal(q.store.get(one.pid),view)
    assert.equal(q.store.position(one.pid),192)
    q.advance(1000)
    assert.equal(q.calls[1].request.op,'probe')
    assert.equal(q.calls[1].request.version,'v1')
    q.reply({unchanged:true})
    assert.equal(q.notices(),1)
    assert.equal(q.store.get(one.pid),view)
})
test('closed panels do not poll, long gaps revalidate silently and update only on change',()=>{
    const q=panelFixture()
    const close=q.subscribe()
    q.reply(panelList)
    close()
    q.advance(60000)
    assert.equal(q.calls.length,1)
    q.subscribe()
    assert.equal(q.store.get(one.pid).items,panelList.items)
    q.advance(0)
    assert.equal(q.calls[1].request.op,'probe')
    q.reply({...panelList,version:'v2',items:panelList.items.slice().reverse()})
    assert.equal(q.notices(),2)
    assert.equal(q.store.get(one.pid).items[0].title,'B')
})
test('old track responses cannot replace a new queue, and manual refresh remains available',()=>{
    const q=panelFixture()
    q.subscribe()()
    q.subscribe(two.pid)
    q.reply(panelList,0)
    assert.equal(q.store.get(two.pid).items,undefined)
    q.reply(panelList)
    q.advance(3000)
    q.reply({error:'hidden'})
    assert.equal(q.store.get(two.pid).items,panelList.items)
    q.store.request(two.pid,'open')
    assert.equal(q.calls.at(-1).request.op,'open')
    q.reply(panelList)
    assert.equal(q.store.get(two.pid).error,undefined)
    assert.equal(q.store.get(one.pid).items,undefined)
})
test('successful native checks avoid resending rows but a source or middle order change is visible',async()=>{
    const calls=[]
    let data={count:6,items:['A','B','C','D'].map((title,i)=>({title,index:i+2,by:'Artist'})),source:'S',stamp:'s1'}
    const handle=createQueue(()=>({...one,follow:true}),()=>assert.fail(),async s=>{
        const request=JSON.parse(s);calls.push(request)
        return JSON.stringify(request.stamp===data.stamp?{unchanged:true}:data)
    })
    const read=(op,version)=>handle({op,version,pid:one.pid})
    const start=await read('open')
    assert.deepEqual(await read('probe',start.version),{unchanged:true})
    assert.equal(calls.at(-1).stamp,'s1')
    data={...data,stamp:'s2',count:7,items:data.items.map(x=>({...x,index:x.index+1}))}
    assert.deepEqual(await read('probe',start.version),{unchanged:true})
    data={...data,stamp:'s3',items:[data.items[0],data.items[2],data.items[1],data.items[3]]}
    const other=await read('probe',start.version)
    assert.deepEqual(other.items.map(i=>i.title),['A','C','B','D'])
    data={...data,source:'Other',stamp:'s4'}
    assert.equal((await read('probe',other.version)).source,'Other')
    assert.equal((await read('open')).items.length,4)
    assert.equal(calls.at(-1).stamp,undefined)
})

const ordered5={version:'old',source:'Library',previous:'Earlier',items:[
    {title:'Two',by:'A — X'},{title:'Three',by:'Other — Y'},{title:'Four',by:'Artist — Z'}]}
test('sequential playback shifts the cached view synchronously even with both panels closed',()=>{
    const q=panelFixture()
    q.store.adopt(one)
    q.advance(300)
    assert.equal(q.calls[0].request.op,'read')
    q.reply(ordered5)
    q.store.savePosition(one.pid,192)
    q.store.adopt(two)
    const view=q.store.get(two.pid)
    assert.equal(view.items[0],ordered5.items[1])
    assert.equal(view.previous,one.title)
    assert.equal(view.provisional,true)
    assert.equal(q.store.position(two.pid),144)
    q.subscribe(two.pid)
    assert.equal(q.calls[1].request.op,'advance')
    assert.equal(q.calls[1].request.version,'old')
    q.store.request(two.pid,'play',0,undefined)
    assert.equal(q.calls.length,2)
    q.reply({advanced:true,version:'new',source:'Library',tail:{title:'Five',by:'Artist — Z'}})
    const ready=q.store.get(two.pid)
    assert.deepEqual(Array.from(ready.items,r=>r.title),['Three','Four','Five'])
    assert.equal(ready.items[0],view.items[0])
    assert.equal(ready.version,'new')
})
test('pending native player adoption and late old result cannot blank the advanced list',()=>{
    const q=panelFixture()
    q.store.adopt(one);q.subscribe();q.reply(ordered5)
    q.advance(3000)
    q.store.adopt(two)
    q.subscribe(two.pid)
    q.reply({error:'changed'})
    q.reply(ordered5,1)
    assert.equal(q.store.get(two.pid).items[0].title,'Three')
    assert.equal(q.store.get(two.pid).error,undefined)
    q.advance(500)
    assert.equal(q.calls.at(-1).request.op,'advance')
    q.reply({advanced:true,version:'shorter',source:'Library'})
    assert.equal(q.store.get(two.pid).items.length,2)
})
test('nonsequential jump and wrong album do not consume an unrelated queue head',()=>{
    const q=panelFixture()
    q.store.adopt(one);q.advance(300);q.reply(ordered5)
    q.store.adopt({...two,album:'Live'})
    assert.equal(q.store.get(two.pid).items,undefined)
    q.advance(300)
    assert.equal(q.calls.at(-1).request.op,'read')
})
test('native hover uses queue and history, not the transport singleton, and leaves web navigation alone',()=>{
    const f=snippet('queue-panel.js','macQueueTitles',{window:new EventTarget()})
    assert.deepEqual({...f(one.pid,ordered5,'One','One')},{prev:'Earlier',next:'Two'})
    assert.deepEqual({...f(one.pid,{},'One','One')},{prev:null,next:null})
    assert.deepEqual({...f(null,{},'Web1','Web2')},{prev:'Web1',next:'Web2'})
})
test('native sequential read returns only the new tail and rebuilds native indices for commands',async()=>{
    let active={...one,follow:true}
    const calls=[]
    const handle=createQueue(()=>active,async()=>({pid:'next'}),async json=>{
        const req=JSON.parse(json);calls.push(req)
        if(req.op==='advance')return JSON.stringify({advanced:true,count:7,boundary:3,source:'Library',previous:'One',
            samples:[{...ordered5.items[1],index:4},{...ordered5.items[2],index:5},{title:'Five',by:'Other — Y',index:6}]})
        if(req.op==='check')return '{"ok":true}'
        return JSON.stringify({...ordered5,count:6,boundary:2,items:ordered5.items.map((s,i)=>({...s,index:i+3}))})
    })
    const old=await handle({pid:one.pid,op:'open'})
    active={...two,follow:true}
    const shift=await handle({pid:two.pid,op:'advance',version:old.version})
    assert.equal(shift.tail.title,'Five')
    assert.equal(shift.items,undefined)
    assert.equal((await handle({pid:two.pid,op:'play',version:old.version,offset:0})).error,'changed')
    await handle({pid:two.pid,op:'play',version:shift.version,offset:0})
    assert.equal(calls[2].index,4)
    assert.equal(calls[2].title,'Three')
    assert.deepEqual(calls.map(c=>c.op),['open','advance','check'])
})
test('unexpected native head during advance falls back to actual queue without any playback command',async()=>{
    let active={...one,follow:true}
    const calls=[]
    const handle=createQueue(()=>active,()=>assert.fail(),async json=>{
        const req=JSON.parse(json);calls.push(req.op)
        if(req.op==='advance')return JSON.stringify({advanced:true,count:6,boundary:2,source:'Library',samples:[{title:'Other',index:3}]})
        const items=active.pid===one.pid?ordered5.items:[{title:'Other',by:'Artist'}]
        return JSON.stringify({...ordered5,count:items.length+3,boundary:2,items:items.map((s,i)=>({...s,index:i+3}))})
    })
    const old=await handle({pid:one.pid,op:'open'})
    active={...two,follow:true}
    const updated=await handle({pid:two.pid,op:'advance',version:old.version})
    assert.equal(updated.items[0].title,'Other')
    assert.deepEqual(calls,['open','advance','read'])
})

test('subscription, reopen, hover and refresh remain passive even when the sidebar is hidden',()=>{
    const q=panelFixture()
    const close=q.subscribe()
    assert.equal(q.calls[0].request.op,'read')
    q.reply({error:'hidden'});close()
    q.subscribe()
    assert.equal(q.calls[1].request.op,'read')
    q.reply({error:'hidden'})
    q.advance(4100)
    assert.equal(q.calls[2].request.op,'read')
    q.reply({error:'hidden'})
    q.store.request(one.pid,'open')
    q.store.request(one.pid,'open')
    assert.equal(q.calls.filter(c=>c.request.op==='open').length,1)
    q.reply({error:'manualOpen'})
    q.store.request(one.pid,'open')
    assert.equal(q.calls.length,4)
    q.store.request(one.pid,'read')
    assert.equal(q.calls[4].request.op,'read')
    q.reply(panelList)
    q.store.request(one.pid,'open')
    assert.equal(q.calls.length,5)
})
test('unknown insert outcome is read back without retry, deletion or advancing',async()=>{
    const {call,events}=queueFixture(undefined,(req,titles)=>{
        if(req.op==='top'){titles.unshift('Two');return {error:'unconfirmed'}}
    })
    const list=await call('read')
    const result=await call('play',list.version,1)
    assert.equal(result.error,'unconfirmed')
    assert.equal(result.verified.items[0].title,'Two')
    assert.deepEqual(events,['read','top','read'])
})
test('expired queue writes are uncertain and a late reply cannot cause another command',async()=>{
    let release
    const calls=[]
    const handle=createQueue(()=>({...one,follow:true}),()=>assert.fail(),async s=>{
        const req=JSON.parse(s)
        calls.push(req.op)
        assert(req.budgetMs>0&&req.budgetMs<=80)
        if(req.op==='read')return JSON.stringify({count:3,items:['A','B','C'].map((title,index)=>({title,index,by:'By'}))})
        return new Promise(resolve=>{release=()=>resolve('{"ok":true}')})
    },40)
    const list=await handle({op:'read',pid:one.pid})
    const cmd={op:'play',pid:one.pid,offset:1,version:list.version}
    assert.equal((await handle(cmd)).error,'unconfirmed')
    assert.equal((await handle(cmd)).error,'busy')
    release()
    await new Promise(r=>setImmediate(r))
    assert.deepEqual(calls,['read','top'])
})
test('renderer action timeout warns about uncertain outcome, then only probes',()=>{
    const q=panelFixture()
    q.subscribe();q.reply(panelList)
    q.store.request(one.pid,'top',1,'v1')
    q.advance(29000)
    assert.equal(q.store.get(one.pid).error,'unconfirmed')
    q.advance(4000)
    assert.deepEqual(q.calls.map(c=>c.request.op),['read','top','probe'])
})
test('slow manual match uses local identity once, with late lyrics but no replay',async()=>{
    const window=new EventTarget(),events=[]
    let resolve
    window.addEventListener('folia-mac-track',e=>events.push(e.detail.item))
    const api=snippet('follow.js','({followMacTrack,macLyrics})',{window,CustomEvent,setTimeout,clearTimeout,
        host:()=>({call:async()=>null}),searchAppleMusic:()=>new Promise(r=>{resolve=r}),
        getAppleMusicTtml:async s=>'lyrics for '+s.id,isAppleMusicSongPlayable:()=>true})
    await api.followMacTrack(one)
    assert.equal(events[0].id,'i.Mac'+one.pid)
    resolve({items:[catalog]})
    assert.equal(await api.macLyrics({id:events[0].id,data:events[0].sourceRef.providerData}),'lyrics for 23')
    assert.equal(events.length,1)
})
test('the injected lyric fallback preserves the first response on auth, throttling or invalid lyrics',async()=>{
    const script=fs.readFileSync(path.join(__dirname,'build.cjs'),'utf8')
    const patch=script.split('`let result = request.operation')[1].split('`)')[0]
    const fn=vm.runInNewContext('(async (call,request={operation:"lyrics"},p={songId:1},base="b",path="p",options={})=>{let result = request.operation'+patch+';return result})')
    const original={status:404}
    for(const status of [401,403,404,429,503,200]){
        let count=0
        const result=await fn(async()=>count++?{status,data:{data:[{attributes:{ttml:status===200?'  ':'text'}}]}}:original)
        assert.equal(result,original)
        assert.equal(count,2)
    }
    let calls=0
    const ok={status:200,data:{data:[{attributes:{ttml:'<tt/>'}}]}}
    assert.equal(await fn(async()=>calls++?ok:original),ok)
    calls=0
    assert.equal((await fn(async()=>{calls++;return {status:401}})).status,401)
    assert.equal(calls,1)
})
test('unsupported app hashes and missing QueueSurfaceView never write or invoke clang',{skip:!fs.existsSync('/Applications/Folia.app/Contents/Resources/builtin-mods/appleMusic/index.cjs')},()=>{
    const script=fs.readFileSync(path.join(__dirname,'build.cjs'),'utf8')
    const writes=[]
    for(const failAt of [1,2,3,4]){
        let reads=0
        const entry={size:0,offset:'0'}
        const safe={readFileSync:f=>{
            if(!f.startsWith('/Applications/'))return ''
            reads++
            if(f.endsWith('app.asar'))return {toString:(enc,offset)=>offset===16?'{}':'var cJ=500,',readUInt32LE:()=>0}
            let file=fs.readFileSync(f,'utf8')
            return {toString:()=>file}
        },writeFileSync:()=>writes.push('write'),mkdtempSync:()=>writes.push('mkdir')}
        const hashes=[...script.matchAll(/read\([^,]+,'([0-9a-f]{64})'\)/g)].map(m=>m[1])
        const fakeCrypto={createHash:()=>({update:()=>({digest:()=>reads===failAt?'mismatch':hashes[reads-1]})})}
        const context={__dirname,require:k=>({path,fs:safe,crypto:fakeCrypto,child_process:{execFileSync:()=>writes.push('exec')}})[k],
            JSON:{parse:()=>({files:{dist:{files:{assets:{files:{'bootstrap-CzRtvGi7.js':entry}}}}}})}}
        assert.throws(()=>vm.runInNewContext(script,context),failAt===4?/Patch mismatch QueueSurfaceView/:/Unsupported Folia version/)
        assert.equal(writes.length,0)
    }
})

test('macOS native queue guards with simulated AX objects',{skip:process.platform!=='darwin'},()=>{
    const {execFileSync}=require('node:child_process')
    const temp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'folia-queue-test-'))
    try{
        const exe=path.join(temp,'fixture')
        execFileSync('/usr/bin/clang',['-Wall','-O1','-fobjc-arc','-fobjc-arc-exceptions','-framework','Cocoa','-framework','ApplicationServices',path.join(__dirname,'queue-fixture.m'),'-o',exe])
        assert.match(execFileSync(exe,{encoding:'utf8'}),/PASS: native switch/)
    }finally{fs.rmSync(temp,{recursive:true,force:true})}
})

test('a deadline reached during JXA status never dispatches next or adopts a song',async()=>{
    let now=100
    const m={running:()=>true,playerState:()=>one.state,playerPosition:()=>{now=200;return 8},
        currentTrack:{persistentID:()=>one.pid,name:()=>one.title,artist:()=>'',album:()=>'',duration:()=>90},
        nextTrack(){assert.fail('expired skip')}}
    const run=snippet('music.js','run',{Application:()=>m,Date:{now:()=>now}})
    const router=createRouter({},args=>args.op==='status'?one:JSON.parse(run([JSON.stringify(args)])),()=>{},()=>now)
    await router.start({op:'status'})
    const prior=router.current
    assert.deepEqual(await router.start({op:'next',pid:one.pid,deadlineMs:200}),{error:'skipTimeout'})
    assert.equal(router.current,prior)
})
test('a skip expired in the router never starts JXA',async()=>{
    const router=createRouter({},()=>assert.fail(),()=>assert.fail(),()=>200)
    assert.deepEqual(await router.start({op:'next',pid:one.pid,deadlineMs:199}),{error:'skipTimeout'})
})
test('a confirmed insertion survives an expired skip and the renderer only probes',async()=>{
    const {call,events}=queueFixture(undefined,req=>req.op==='check'?{error:'timeout'}:null)
    const list=await call('read')
    const result=await call('play',list.version,1)
    assert.equal(result.error,'skipTimeout')
    assert.deepEqual(result.verified.items.map(x=>x.title),['Two','One','Three'])
    assert.deepEqual(events,['read','top','read','dedupe','read','check'])
    const q=panelFixture()
    q.subscribe();q.reply(list)
    q.store.request(one.pid,'play',1,list.version)
    q.reply(result)
    assert.equal(q.store.get(one.pid).error,'skipTimeout')
    assert.equal(q.store.get(one.pid).items[0].title,'Two')
    q.advance(4000)
    assert.deepEqual(q.calls.map(c=>c.request.op),['read','play','probe'])
})
test('explicit skip expiry is distinct from a missing transport reply',async()=>{
    for(const lost of [false,true]){
        const handle=createQueue(()=>({...one,follow:true}),async()=>{
            if(lost)throw Error('lost reply')
            return {error:'skipTimeout'}
        },async s=>JSON.parse(s).op==='check'?'{"ok":true}':JSON.stringify({count:1,items:[{title:'B',by:'X',index:0}]}))
        const {version}=await handle({op:'read',pid:one.pid})
        const result=await handle({op:'play',pid:one.pid,offset:0,version})
        assert.equal(result.error,lost?'unconfirmed':'skipTimeout')
    }
})

test('a completed move must preserve another copy at the tail',async()=>{
    const {call,events,titles}=queueFixture(['A','B','B'],(req,list)=>{
        if(req.op==='top'){
            list.unshift(list.splice(1,1)[0])
            return {ok:true}
        }
    })
    const {version}=await call('read')
    const result=await call('top',version,1)
    assert.deepEqual(events,['read','top','read'])
    assert.deepEqual(titles,['B','A','B'])
    assert.deepEqual(result.items.map(i=>i.title),titles)
})

test('queue transport preserves web preference until an explicit native follow',async()=>{
    for(const op of ['next','previous']){
        const {r,events}=fixture()
        await r.start({op:'status'})
        r.setEnabled(false)
        await r.start({op,pid:one.pid})
        assert.equal(r.enabled,false)
        await r.request('playSong',{catalogId:'1',mac:one})
        assert.equal(events.at(-1),'web:playSong')
        await r.start({op:'playlist'})
        assert.equal(r.enabled,true)
    }
})

test('module reload detaches old controls and discards late queue replies',async()=>{
    const window=new EventTarget(),calls=[],replies=[]
    let dispose,resolve
    const install=snippet('follow.js','installMacSettings',{window,CustomEvent,AbortController})
    const rpc={on(){},async call(op){
        calls.push(op)
        if(op==='macQueue')return new Promise(done=>{resolve=done})
    }}
    const activate=()=>install({rpc,onDispose:fn=>{dispose=fn}})
    const send=name=>window.dispatchEvent(new CustomEvent('folia-mac-'+name,{detail:{id:'test'}}))
    window.addEventListener('folia-mac-queue-result',event=>replies.push(event.detail))
    activate()
    send('queue')
    dispose()
    resolve({items:[]})
    activate()
    send('skip')
    await new Promise(done=>setImmediate(done))
    assert.deepEqual(calls,['macConfig','macQueue','macConfig','macSkip'])
    assert.deepEqual(replies,[])
    dispose()
})

test('a queued skip cannot interrupt the web song that took over',async()=>{
    for(const op of ['next','previous']){
        const {r,events}=fixture()
        await r.start({op:'status'})
        r.setEnabled(false)
        const web=r.request('playSong',{catalogId:'2',mac:two})
        const skip=r.start({op,pid:one.pid})
        await web
        assert.deepEqual(await skip,{error:'changed'})
        assert.deepEqual(events,['status','pause','web:playSong'])
        assert.equal(r.current,null)
    }
})

test('screen credits can differ without changing the local title or catalogue lyric identity',async()=>{
    const track={...one,title:'天與地',artist:'Paul Wong',album:'Collection',durationMs:206000}
    const tv={...catalog,title:'天與地(剧集《天與地》主题曲)',artists:[{name:'Paul Wong'}],durationMs:208000}
    const other={...tv,id:'99',artists:[{name:'Faye Wong'}],title:'天與地'}
    const window=new EventTarget()
    const api=snippet('follow.js','({followMacTrack,macLyrics,chooseMacSong})',{window,CustomEvent,setTimeout,clearTimeout,
        host:()=>({call:async()=>null}),searchAppleMusic:async()=>({items:[other,tv]}),
        getAppleMusicTtml:async s=>'timed '+s.id})
    const match=api.chooseMacSong(track,[other,tv])
    assert.equal(match.id,tv.id)
    assert.equal(match.title,track.title)
    assert.equal(match.album.name,'Collection')
    await api.followMacTrack(track,true)
    assert.equal(await api.macLyrics({id:'i.Mac'+track.pid,data:{macPid:track.pid,macFollow:true}}),'timed 23')
    for(const bad of ['天與地 (Live)','天與地 (Remix)','天與地 (现场版主题曲)','天與地 (國語版)','天與地 (Karaoke)','天與地 (伴奏)','天與地 (Acoustic)']){
        assert.equal(api.chooseMacSong(track,[{...tv,title:bad}]),null)
    }
    assert.equal(api.chooseMacSong(track,[tv,{...tv,id:'102'}]),null)
    assert.equal(api.chooseMacSong(track,[{...tv,durationMs:209000}]),null)
    assert.equal(api.chooseMacSong(track,[other]),null)
})
test('Folia script conversion disambiguates a traditional title by album and duration',()=>{
    const window=new EventTarget()
    snippet('renderer.js','null',{window,bTe:s=>s.replaceAll('無','无').replaceAll('這','这').replaceAll('見','见')})
    const select=snippet('follow.js','chooseMacSong',{window,CustomEvent})
    const track={...one,title:'无悔这一生(无线电视剧《香港云起时》主题曲)',artist:'Beyond',album:'真的见证'}
    const item={...catalog,title:'無悔這一生 (無綫電視劇「香港雲起時」主題曲)',artists:[{name:'Beyond'}],album:{name:'真的見证'}}
    const other={...item,id:'75',album:{name:'精选'}}
    assert.equal(select(track,[other,item]).id,item.id)
    assert.equal(select({...track,album:''},[other,item]),null)
    assert.equal(select({...track,artist:'歌手'},[item]),null)
})

test('stalled Music bounds the backlog, keeps the last position and never replays a queued skip',async()=>{
    const {r,join,calls,set,advance,modes}=linkFixture()
    await r.start({op:'status'})
    await join(one)
    set(Object.assign(Error('slow'),{code:'MUSIC_TIMEOUT'}))
    const reads=Array.from({length:24},()=>r.request('playbackStatus'))
    const skip=r.start({op:'next',pid:one.pid})
    const seek=r.request('seek',{seconds:15})
    for(const result of await Promise.all(reads)){
        assert.equal(result.data.positionMs,one.positionMs)
        assert.equal(result.data.isPlaying,false)
        assert.equal(result.data.state,3)
    }
    assert.equal((await skip).error,'unresponsive')
    assert.equal((await seek).ok,false)
    assert.equal(r.stalled,true)
    assert.equal(modes.at(-1),'等待「音乐」恢复')
    assert.equal((await r.request('resume')).ok,false)
    advance(1900)
    await r.request('playbackStatus')
    assert.equal(calls.length,3)
    advance(150)
    await r.request('playbackStatus')
    assert.equal(calls.length,4)
    set(two)
    advance(3900)
    await r.request('playbackStatus')
    assert.equal(calls.length,4)
    advance(150)
    const replies=await Promise.all([r.request('playbackStatus'),r.request('playbackStatus')])
    assert.equal(replies.filter(x=>x.data.macChange).length,1)
    assert.equal(r.stalled,false)
    assert.equal(r.current.pid,two.pid)
    assert.equal(calls.length,5)
    assert.ok(calls.every(x=>x==='status'))
})
test('a lost osascript exit callback cannot hold the command lane or dispatch a fallback play',async()=>{
    let timeout,config,finish
    const run=snippet('router.cjs','music',{__dirname,module:{},require:id=>id==='node:path'?path:{
        execFile:(bin,args,options,callback)=>{config=options;finish=callback}
    },setTimeout:(fn,ms)=>{timeout={fn,ms}},clearTimeout:()=>{}})
    const result=run({op:'status'})
    assert.equal(config.killSignal,'SIGKILL')
    assert.ok(config.timeout<=1600&&timeout.ms>config.timeout&&timeout.ms<2000)
    timeout.fn()
    await assert.rejects(result,{code:'MUSIC_TIMEOUT'})
    finish(null,JSON.stringify(one))
})
test('a failed native library lookup can recover on demand without starting web audio',async()=>{
    let now=0,slow=true
    const events=[]
    const r=createRouter({request:()=>assert.fail('unexpected web playback')},async args=>{
        events.push(args.op)
        if(slow)throw Object.assign(Error('timeout'),{code:'MUSIC_TIMEOUT'})
        return args.op==='library'?[one]:args.op==='status'?{state:'stopped'}:one
    },()=>{},()=>now)
    const play=()=>r.request('playSong',{catalogId:'1',mac:one})
    assert.equal((await play()).ok,false)
    assert.equal((await play()).ok,false)
    slow=false
    now=2100
    assert.equal((await play()).data.native,true)
    assert.deepEqual(events,['library','status','library','play'])
})
test('a lost passive queue read can be retried and its late result cannot replace the new snapshot',async()=>{
    let release,calls=0
    const data=title=>JSON.stringify({items:[{title,by:'artist',index:2}],count:3})
    const q=createQueue(()=>({...one,follow:true}),()=>assert.fail(),async request=>{
        assert.equal(JSON.parse(request).op,'read')
        if(!calls++)return new Promise(resolve=>{release=resolve})
        return data('fresh')
    },70)
    const read=()=>q({pid:one.pid,op:'read'})
    assert.equal((await read()).error,'timeout')
    const result=await read()
    assert.equal(result.items[0].title,'fresh')
    release(data('late'))
    await new Promise(resolve=>setImmediate(resolve))
    const top=await q({pid:one.pid,op:'top',version:result.version,offset:0})
    assert.equal(top.items[0].title,'fresh')
})
