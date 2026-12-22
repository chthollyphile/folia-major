const {Menu,MenuItem,dialog,app}=require('electron')
const {createRouter,music}=require('./router.cjs')
module.exports=function install(api,client){
    const pref=require('path').join(app.getPath('userData'),'folia-native-mode.json')
    const fs=require('fs')
    let mode='就绪',menu=null,closed=false
    let saved={}
    try{saved=JSON.parse(fs.readFileSync(pref,'utf8'))||{}}catch{ /* First run or unreadable settings. Keep defaults. */ }
    let savedOK=true
    let auto=saved.autoReconnect!==false,following=saved.following
    const router=createRouter(client,music,(s,follow)=>{
        mode=s
        if(typeof follow==='boolean'&&follow!==following){
            following=follow
            persist()
        }
        console.info('[MacMusic]',s)
        refresh()
    })
    router.setEnabled(saved.enabled!==false)
    const error=e=>{console.warn('[MacMusic]',e.message.slice(-200));dialog.showMessageBox({type:'warning',message:'未能接管「音乐」',detail:e.message.includes('-1743')?'请在系统设置 → 隐私与安全性 → 自动化中允许 Folia 控制「音乐」。':e.message.slice(-240)})}
    function persist(){
        try{
            fs.writeFileSync(pref+'.tmp',JSON.stringify({enabled:router.enabled,autoReconnect:auto,following}))
            fs.renameSync(pref+'.tmp',pref)
            savedOK=true
        }catch{savedOK=false;console.warn('[MacMusic] cannot save playback preferences')}
    }
    const settings=()=>({enabled:router.enabled,autoReconnect:auto,following,saved:savedOK})
    function saveAuto(enabled){
        auto=enabled
        persist()
        refresh()
    }
    function save(enabled){
        router.setEnabled(enabled)
        persist()
        refresh()
    }
    async function follow(op,id){
        try{
            const song=await router.start({op,id,pid:router.current?.pid})
            if(!song?.pid)return
            if(op==='status'||op==='playlist')save(true)
            api.rpc.send('macFollow',song)
        }catch(e){error(e)}
    }
    async function lists(){
        try{
            const ps=(await music({op:'lists'})).filter(p=>p.count>0)
            if(!ps.length)throw Error('「音乐」中没有可播放的歌单。')
            Menu.buildFromTemplate(ps.map(p=>({label:p.name+'  ·  '+p.count+' 首',click:()=>follow('playlist',p.id)}))).popup()
        }catch(e){error(e)}
    }
    async function diagnose(){
        try{
            const s=await music({op:'diagnose'})
            if(s.state==='closed')return dialog.showMessageBox({message:'「音乐」尚未打开',detail:'在「音乐」中播放歌单，再按 ⇧⌘M 跟随。也可以在「原生音乐」菜单中直接播放歌单。'})
            const state=({playing:'播放中',paused:'已暂停',stopped:'已停止'})[s.state]||'切换中'
            const repeat=({off:'关闭',one:'单曲',all:'全部'})[s.repeat]||'未知'
            const label=s.repeat==='all'?'关闭全部循环':'循环整个队列'
            const detail=[
                'Folia · '+mode,
                '「音乐」 · '+state+'，'+(s.airplay?'隔空播放已启用':'未启用隔空播放'),
                '随机 · '+(s.shuffle?'开启':'关闭')+'　循环 · '+repeat,
                '',
                '在「音乐」→「设置」→「播放」中查看歌曲过渡。用原生歌单或 ⇧⌘M 跟随，保留系统待播清单。',
                '循环整个队列会重复已有歌曲，不能生成「自动连播」推荐。Folia 无法切换系统的自动连播和交叉渐入渐出按钮。'
            ].join('\n')
            const {response}=await dialog.showMessageBox({message:'播放与过渡',detail,buttons:['完成',label],defaultId:0,cancelId:0})
            if(response===1)await music({op:'repeat',mode:s.repeat==='all'?'off':'all'})
        }catch(e){error(e)}
    }
    function refresh(){
        if(closed)return
        const root=Menu.getApplicationMenu()||Menu.buildFromTemplate([{role:'appMenu'},{role:'editMenu'},{role:'windowMenu'}])
        if(!menu){
            menu=new MenuItem({label:'原生音乐',submenu:[]})
            root.append(menu)
        }
        const sub=menu.submenu
        if(!sub.items.length){
            const entries=[
                {label:'当前',enabled:false},
                {type:'separator'},
                {label:'播放原生歌单…',click:lists},
                {label:'跟随「音乐」当前播放',accelerator:'Cmd+Shift+M',click:()=>follow('status')},
                {label:'原生上一首',click:()=>follow('previous')},
                {label:'原生下一首',click:()=>follow('next')},
                {type:'separator'},
                {label:'点歌优先使用本机资料库',type:'radio',click:()=>save(true)},
                {label:'点歌仅使用网页播放',type:'radio',click:()=>save(false)},
                {type:'separator'},
                {label:'播放与过渡状态…',click:diagnose},
                {label:'自动恢复上次跟随',type:'checkbox',checked:auto,click:item=>saveAuto(item.checked)}
            ]
            entries.forEach(x=>sub.append(new MenuItem(x)))
        }
        sub.items[0].label='当前 · '+mode
        sub.items[4].enabled=sub.items[5].enabled=!!router.current?.follow
        sub.items[router.enabled?7:8].checked=true
        sub.items[11].checked=auto
        Menu.setApplicationMenu(root)
        api.rpc.send('macSettings',settings())
    }
    api.rpc.handle('macConfig',change=>{
        if(!closed&&typeof change?.value==='boolean'){
            if(change.key==='enabled')save(change.value)
            if(change.key==='autoReconnect')saveAuto(change.value)
        }
        return settings()
    })
    const queue=require('./queue.cjs')(()=>!closed&&!router.stalled&&router.current,async (pid,deadlineMs)=>{
        const song=await router.start({op:'next',pid,deadlineMs})
        if(!closed&&song?.pid)api.rpc.send('macFollow',song)
        return song
    })
    api.rpc.handle('macQueue',params=>router.stalled?{error:'unresponsive'}:queue(params))
    api.rpc.handle('macArt',pid=>!router.stalled&&router.current?.pid===pid?require('./artwork.cjs')(pid):null)
    api.rpc.handle('macSkip',op=>{if(router.current?.follow&&['next','previous'].includes(op))return follow(op)})
    api.rpc.handle('macReconnect',async state=>{
    // Older builds only stored enabled. During migration require a restored
    // native song as positive evidence that the user previously chose follow.
        const allowed=()=>!closed&&auto&&router.enabled&&
      (following===true||(following===undefined&&state?.restored===true))
        if(!allowed())return null
        try{return await router.reconnect(state?.attached===true,allowed,state?.pausedPid)}
        catch{return null}
    })
    refresh()
    console.info('[MacMusic] ready')
    api.rpc.handle('request',(op,p)=>router.request(String(op),p&&typeof p==='object'?p:{}))
    api.onPlayersOrphaned(()=>router.orphaned().catch(()=>{}))
    api.onBeforeUnload(()=>{closed=true;menu.visible=false})
}
