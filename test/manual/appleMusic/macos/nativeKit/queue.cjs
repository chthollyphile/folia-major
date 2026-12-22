// Only the main process holds native row indices. A click references a
// particular occurrence in a particular snapshot, even for repeated tracks.
const {createHash}=require('node:crypto')
module.exports=function createQueue(current,next,native=s=>require('./musicqueue.node')(s),limit=12500){
    let pending=null,snapshot=null,reading=null
    const same=(a,b)=>!!a&&!!b&&a.title===b.title&&a.by===b.by
    // Single flight. Include time spent waiting for the previous read in the budget.
    let deadline=0
    const call=async request=>{
        const budgetMs=Math.floor(deadline-performance.now())
        if(budgetMs<=0)return {error:'timeout'}
        const task=native(JSON.stringify({...request,budgetMs}))
        // A read can be abandoned safely. Keep writes serialized until the
        // native worker answers, even when the caller has already timed out.
        if(!['read','probe','advance','check'].includes(request.op))return JSON.parse(await task)
        let timer
        try{
            const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),Math.max(0,budgetMs-2))})
            const result=await Promise.race([task,timeout])
            return result===null?{error:'timeout'}:JSON.parse(result)
        }finally{clearTimeout(timer)}
    }
    const valid=pid=>{const a=current();return !!pid&&a?.follow===true&&a.pid===pid&&a.pending==null}
    const changed={error:'changed'}
    const respond=(request,result)=>request.op==='probe'&&result?.version&&result.version===request.version?
        {unchanged:true}:result
    function store(pid,{count,items,source,boundary,stamp,previous}){
        const version=createHash('sha256').update(JSON.stringify([pid,source,previous,items.map(x=>[x.title,x.by])])).digest('hex')
        const view=snapshot?.version===version?snapshot.view:{version,source,previous,items:items.map(({title,by})=>({title,by}))}
        snapshot={pid,count,items,version,boundary,stamp,view}
        return view
    }
    async function advance(pid,version){
        const old=snapshot,items=old?.items
        if(!old||!version||old.version!==version||old.pid===pid||items.length<3||
      old.boundary==null||!items.every((x,i)=>x.index===old.boundary+1+i))return read(pid)
        const delta=await call({op:'advance',boundary:old.boundary,length:items.length})
        if(!valid(pid))return changed
        if(delta.error)return delta
        if(!delta.advanced)return Array.isArray(delta.items)?store(pid,delta):read(pid)
        const {source,boundary,count,previous,samples}=delta
        const length=count-boundary-1,rest=items.slice(1)
        if(source!==old.view.source||![rest.length,rest.length+1].includes(length)||
      !Array.isArray(samples)||!samples.length||samples[0].index!==boundary+1)return read(pid)
        for(const row of samples){
            const offset=row.index-boundary-1
            if(offset===rest.length&&offset===length-1)rest.push(row)
            else if(!same(row,rest[offset]))return read(pid)
        }
        if(rest.length!==length)return read(pid)
        const updated=store(pid,{source,boundary,count,previous,items:rest.map((x,i)=>({...x,index:boundary+1+i}))})
        // A full probe on the next regular check catches intervening edits outside
        // the sampled rows. All commands still revalidate the target in Music.
        return {advanced:true,source,previous,version:updated.version,
            tail:length===items.length?updated.items.at(-1):null}
    }
    async function read(pid,op='read'){
        let result
        for(let attempt=0;attempt<3;attempt++){
            if(!valid(pid))return changed
            const previous=snapshot?.pid===pid?snapshot:null
            result=await call({op:attempt?'read':op,boundary:previous?.boundary||0,
                stamp:op==='probe'&&!attempt?previous?.stamp:undefined})
            if(result.unchanged&&previous&&valid(pid))return previous.view
            if(!['busy','changed'].includes(result.error))break
            await new Promise(resolve=>setTimeout(resolve,420))
        }
        if(!valid(pid))return changed
        if(result.error)return result
        const {count,items}=result
        if(!Array.isArray(items)||!Number.isInteger(count))return {error:'unavailable'}
        return store(pid,result)
    }
    async function run({op,pid,version,offset},expired){
        if(!valid(pid))return changed
        if(op==='advance')return advance(pid,version)
        if(op==='read'||op==='open'||op==='probe')return read(pid,op)
        if(!['play','top'].includes(op)||!Number.isInteger(offset)||!snapshot||snapshot.pid!==pid||
      version!==snapshot.version||!snapshot.items[offset])return changed
        const original=snapshot
        const target=original.items[offset]
        const uncertain=async()=>{
            // Never replay a write or continue to dedupe/next on an ambiguous press.
            const verified=valid(pid)&&!expired()?await read(pid).catch(()=>null):null
            return {error:'unconfirmed',...(verified?.items?{verified}:{})}
        }
        const command=(name,row)=>call({op:name,count:snapshot.count,index:row.index,title:row.title,by:row.by})
        if(offset>0){
            if(same(target,original.items[0])||offset===original.items.length-1&&offset>=99)return {error:'ambiguous'}
            if(!valid(pid)||expired())return changed
            const moved=await command('top',target)
            if(!moved.ok){
                if(['unconfirmed','timeout'].includes(moved.error))return uncertain()
                return moved.error?moved:changed
            }
            if(expired()||!valid(pid))return {error:'unconfirmed'}
            await new Promise(resolve=>setTimeout(resolve,850))
            let refreshed=await read(pid)
            if(refreshed.error)return {error:'unconfirmed'}
            if(!same(snapshot.items[0],target)||!same(snapshot.items[1],original.items[0]))return {error:'unconfirmed'}
            // Music may insert a separate priority row without moving the playlist
            // occurrence. Only touch it if the *entire* shifted prefix still agrees.
            const before=original.items, after=snapshot.items
            const shifted=after.length>=before.length&&after.length<=before.length+1&&
        after.slice(1).every((row,i)=>same(row,before[i]))
            const expected=[target,...before.slice(0,offset),...before.slice(offset+1)]
            const matches=()=>snapshot.items.length>=expected.length&&expected.every((row,i)=>same(row,snapshot.items[i]))
            // A real move can look like an insertion when identical tracks end the list.
            const alreadyMoved=after.length===before.length&&matches()
            if(!alreadyMoved&&shifted&&same(after[offset+1],target)){
                if(expired()||!valid(pid))return changed
                const result=await call({op:'dedupe',count:snapshot.count,head:after[0].index,...after[offset+1]})
                if(!result.ok)return uncertain()
                await new Promise(resolve=>setTimeout(resolve,700))
                refreshed=await read(pid)
                if(refreshed.error)return {error:'unconfirmed'}
            }
            if(!matches())return {error:'unconfirmed'}
            if(op==='top')return refreshed
        }
        if(op==='top')return read(pid)
        // A completed insertion stays visible even when the skip never ran.
        const skipped=()=>({error:'skipTimeout',verified:snapshot.view})
        if(!valid(pid))return changed
        if(expired())return skipped()
        const check=await command('check',snapshot.items[0])
        if(check.error==='timeout'||expired())return skipped()
        if(!check.ok||!valid(pid))return changed
        // Leave room for the no-dispatch acknowledgement before the RPC times out.
        const remaining=Math.floor(deadline-performance.now())-Math.min(500,limit/4)
        if(remaining<=0)return skipped()
        const song=await next(pid,Date.now()+remaining)
        if(song?.error==='skipTimeout')return skipped()
        if(song?.error==='unresponsive')return {error:'unresponsive'}
        return song?.pid?{switching:true}:changed
    }
    return async request=>{
        if(!request||typeof request.pid!=='string')return changed
        const action=request.op==='play'||request.op==='top'
        const until=performance.now()+(action?limit*2:limit)
        const timedOut={error:action?'unconfirmed':'timeout'}
        const isRead=['open','read','probe','advance'].includes(request.op)
        if(pending){
            if(isRead){
                if(reading?.pid!==request.pid)return {error:'busy'}
                if(reading.op===request.op&&reading.op==='advance'&&request.version===reading.version)return reading.response
                if(reading.op!=='advance'&&request.op!=='advance'&&(request.op!=='open'||reading.op==='open'))return respond(request,await reading.response)
            }
            if(reading===null)return {error:'busy'}
            // Never wait indefinitely behind native I/O, or execute a delayed click.
            await reading.response
            if(pending)return {error:'busy'}
        }
        deadline=until
        if(performance.now()>=until)return timedOut
        let timer,expired=false
        const timeout=new Promise(resolve=>{timer=setTimeout(()=>{expired=true;resolve(timedOut)},until-performance.now())})
        pending=run(request,()=>expired||performance.now()>=until)
            .catch(()=>action?{error:'unconfirmed'}:{error:'unavailable'})
            .finally(()=>{pending=null;reading=null;clearTimeout(timer)})
        const response=Promise.race([pending,timeout])
        if(isRead)reading={pid:request.pid,op:request.op,version:request.version,response}
        return respond(request,await response)
    }
}
