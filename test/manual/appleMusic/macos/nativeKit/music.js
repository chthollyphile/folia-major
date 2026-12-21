/* global Application, delay -- Provided by the macOS JavaScript for Automation runtime. */
// Fixed JXA command dispatcher. Arguments are JSON data, never evaluated as code.
// eslint-disable-next-line no-unused-vars -- Invoked by osascript as the JXA entry point.
function run(argv) {
    const m=Application('com.apple.Music'), a=JSON.parse(argv[0])
    function status(knownPid){
        if(!m.running())return {state:'closed'}
        const state=m.playerState()
        if(state==='stopped')return {state}
        try{
            const t=m.currentTrack,pid=t.persistentID()
            if(pid&&pid===knownPid){
                const positionMs=Math.max(0,Math.round(m.playerPosition()*1000))
                return t.persistentID()===pid?{state,pid,positionMs}:{state:'changing'}
            }
            const data={state,pid,title:t.name(),artist:t.artist()||'',album:t.album()||'',
                durationMs:Math.round((t.duration()||0)*1000),positionMs:Math.max(0,Math.round(m.playerPosition()*1000))}
            return pid && t.persistentID()===pid ? data : {state:'changing'}
        }catch{return {state:'changing'}}
    }
    function waitForTrack(pid,old){
        for(let i=0;i<44;i++){
            delay(.12)
            const s=status()
            if(s.pid&&(!pid||pid===s.pid)&&(!old||old!==s.pid))return s
        }
        return status()
    }
    function processCommand(){
        if(a.op==='status')return status(a.knownPid)
        if(a.op==='diagnose'){
            if(!m.running())return {state:'closed'}
            return {state:m.playerState(),airplay:m.airplayEnabled(),shuffle:m.shuffleEnabled(),repeat:m.songRepeat()}
        }
        if(a.op==='repeat'){
            if(!m.running()||!['off','all'].includes(a.mode))throw Error('请先打开「音乐」。')
            m.songRepeat=a.mode
            // Music updates its transport controls asynchronously.
            for(let i=0;i<15;i++){
                delay(.1)
                if(m.songRepeat()===a.mode)return {repeat:a.mode}
            }
            throw Error('未能确认循环设置，请在「音乐」里检查。')
        }
        if(a.op==='library'){
            const t=m.libraryPlaylists[0].tracks
            const pid=t.persistentID(), title=t.name(), artist=t.artist(),album=t.album(),duration=t.duration()
            if(pid.join()!==t.persistentID().join())throw Error('Library changed')
            return pid.map((id,i)=>({pid:id,title:title[i],artist:artist[i],album:album[i],durationMs:Math.round(duration[i]*1000)}))
        }
        if(a.op==='lists'){
            const p=m.userPlaylists
            return p.persistentID().map((id,i)=>({id,name:p[i].name(),count:p[i].tracks.length}))
        }
        if(a.op==='playlist'){
            const p=m.userPlaylists, i=p.persistentID().indexOf(a.id)
            if(i===-1||p[i].persistentID()!==a.id)throw Error('Missing playlist')
            m.play(p[i])
            return waitForTrack(null,null)
        }
        if(a.op==='play'){
            const p=m.libraryPlaylists[0].tracks,i=p.persistentID().indexOf(a.pid)
            if(i===-1||p[i].persistentID()!==a.pid)throw Error('Missing song')
            // The Folia queue owns single requests. Only playlist playback owns
            // a continuous Music queue, including native transitions.
            m.play(p[i],{once:true})
            const s=waitForTrack(a.pid)
            if(s.pid!==a.pid)throw Error('Wrong song')
            if(a.seconds>0)m.playerPosition=Math.min(s.durationMs/1000,a.seconds)
            return s
        }
        const s=status()
        if(!s.pid||s.pid!==a.pid)return {stale:true}
        switch(a.op){
            case 'pause': if(s.state==='playing')m.pause();break
            case 'resume': if(s.state==='paused')m.play();break
            case 'seek':m.playerPosition=Math.max(0,Math.min(a.seconds,s.durationMs/1000));break
            case 'volume':m.soundVolume=Math.max(0,Math.min(100,Math.round(a.volume*100)));break
            case 'next':
                if(a.deadlineMs!=null&&Date.now()>=a.deadlineMs)return {error:'skipTimeout'}
                m.nextTrack();return waitForTrack(null,a.pid)
            case 'previous':m.previousTrack();return waitForTrack(null,a.pid)
            default:throw Error('Unknown operation')
        }
        return status()
    }
    return JSON.stringify(processCommand())
}
