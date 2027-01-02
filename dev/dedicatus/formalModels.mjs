// dev/dedicatus/formalModels.mjs
// D702 的登记表：必须有有界穷举模型的模块，和各自的模型文件（test/formal/*.model.test.ts，检查器是 test/formal/explorer.ts）。
// 什么样的模块要登记：有两个以上阶段的状态机、自己排队或调度的模块、靠计数或令牌判断“还是不是刚才那一次”的异步模块，
// 也就是“动作的先后顺序会改变结果”的代码。这类代码的毛病出在作者没想到的交错上，单测只走想到的几条顺序。
// 新写或大改这样的模块时，在同一个 PR 里加模型并登记在这里；`invariants` 写模型保证了什么，审查时对着看够不够。
// 日常改动跑 `npm run test:formal:changed`（`module` 改了对应模型一定跑，补上 vi.mock、createRequire 这类模块图看不到的依赖），
// 改了共用部分跑全量 `npm run test:formal`；PR 按影响范围选测，main 跑全量。

/** @typedef {{ module: string, model: string, invariants: string }} FormalModelEntry */

/** @type {FormalModelEntry[]} */
export const FORMAL_MODELS = [
    {
        module: 'src/hooks/useMelaninReplay.ts',
        model: 'test/formal/melaninReplay.model.test.ts',
        invariants: '连续调节色彩浓度或回到已保存色板时，仅当前档位的成功结果可以替换预览，失败和迟到结果不改写当前色板。',
    },
    {
        module: 'src/components/visualizer/useLyricColors.ts',
        model: 'test/formal/lyricColors.model.test.ts',
        invariants: '当前歌词版本的全文着色到达前保留核心词色，晚到或失败的旧结果不能覆盖当前版本，隐藏后不恢复颜色。',
    },
    {
        module: 'src/hooks/themeGenerationRequests.ts',
        model: 'test/formal/themeGenerationRequests.model.test.ts',
        invariants: '每首歌至多一个未结束的请求，编辑只取消该曲在途请求的写入资格；过期请求不能重新获得资格或结束新请求，所有请求结束后不再忙。',
    },
    {
        module: 'src/services/localTheme/modelClient.ts',
        model: 'test/formal/themeModelClient.model.test.ts',
        invariants: '同一模型至多一个活跃 Worker；多首歌乱序返回不串结果；加载失败、崩溃和超时释放挂起请求，重试不受旧回复影响；空闲后释放模型。',
    },
    {
        module: 'src/components/visualizer/bit/createBitRuntime.ts',
        model: 'test/formal/bitRuntime.model.test.ts',
        invariants: '播放、暂停、唤醒和销毁交错时最多一个待画帧，播放不断帧，暂停后最终停下，销毁后不再调度。',
    },
    {
        module: 'src/components/visualizer/monet/monetPortraitCrossfade.ts',
        model: 'test/formal/monetPortraitCrossfade.model.test.ts',
        invariants: '第一张图和保底图不等播放继续才能显示。连续切歌和取消交接时保留可回退的底图，完成交接后显示目标封面。过期回收不误删新图，图层数有上限，停止切歌后最终只剩当前封面。',
    },
    {
        module: 'src/components/fiaEditor/timing.ts',
        model: 'test/formal/fiaTiming.model.test.ts',
        invariants: '连续三词中间词任意裁剪、平移，共用边界不分离，外围不动，每词至少一毫秒，平移保持时长',
    },
    {
        module: 'src/stores/useWallHandoffStore.ts',
        model: 'test/formal/wallHandoffStore.model.test.ts',
        invariants: '会话在就有计时器推着走、不在就没有；过期会话的回报不改状态；阶段只往前；开翻后起点不变；放着不管一定结束',
    },
    {
        module: 'electron/windowPlaybackHandoff.cjs',
        model: 'test/formal/windowPlaybackHandoff.model.test.ts',
        invariants: '过期的交接读不到也救不活；一次授予最多交出一次；新的 save 之后旧的不再出现；carryForward 只给最近读到它的窗口；活着的交接过得了重启；peek 不改变后面的结果',
    },
    {
        module: 'src/mods/runtime/queue/queueVersion.ts',
        model: 'test/formal/foliumQueueVersion.model.test.ts',
        invariants: '歌和种类没变版本就不变、变了一定换；版本号不复用；事件只给内容没被换掉的那次 replace 点名，且最多点一次；记号丢掉后不再点名',
    },
    {
        module: 'src/services/sync/syncCoordinator.ts',
        model: 'test/formal/syncCoordinator.model.test.ts',
        invariants: '同一时刻最多一次同步；进行中的标记成功失败都会放开；状态只按 syncing → success | error 走，不停在 syncing；失败之后不再发请求、不报成功',
    },
    {
        module: 'src/components/app/playback/currentSong.ts',
        model: 'test/formal/currentSong.model.test.ts',
        invariants: '只有最新的、没被作废的播放答 yes；onceShown 在更新的播放都放弃后回到 yes；key 是最近那次还站着的询问的歌，没有就是亮着的歌；撤回询问和 replaceShownSong 不动更新的询问（同一首歌再播一次也算）；恢复被任何新询问或作废顶掉',
    },
    {
        module: 'src/hooks/useElectronVideoExportController.ts',
        model: 'test/formal/videoExportRetry.model.test.ts',
        invariants: '已有有效数据后不重试、停止或取消后不再开录、曲目更换不影响新曲、录到歌曲结尾后队列换歌不作废这次录制、文件与音视频资源最终释放',
    },
    {
        module: 'src/services/analysis/scheduler.ts',
        model: 'test/formal/analysisScheduler.model.test.ts',
        invariants: '同一时刻最多一个单元在跑；每个单元只回答一次；暂停的留着、不要的答 null；按期限余量、紧急度、先后的顺序交出；让帧档位只在 0、1、2、4、8 之间走，等过才交；出错或丢弃后不会一直占着',
    },
    {
        module: 'src/components/external-sources/externalSourcesNotice.ts',
        model: 'test/formal/externalSourcesNotice.model.test.ts',
        invariants: '安装中与移除中互斥：移除中别的回答不起作用也关不掉，安装中（不论谁发起的）不能移除、也不在装着时清除它；每个音源的回答最多记一次，失败、社区模组没答应、清除被拒都不记，之后关掉也不记；提示发起的安装装上了就记 installed，中途关掉也照常记并用提示条说结果；清除成功或部分成功记 removed 并轮到下一个；队列与 status 一致；下载和清除都了结后不停在安装中、移除中',
    },
    {
        module: 'src/components/external-sources/externalSourceInstall.ts',
        model: 'test/formal/externalSourcesNotice.model.test.ts',
        invariants: '同一音源同时最多一次下载，后来的请求并进正在进行的那次；running 就是在路上的下载，结束（成败）都会放开',
    },
    {
        module: 'src/services/fontStrokes/fontStrokesPlanner.ts',
        model: 'test/formal/fontStrokesPlanner.model.test.ts',
        invariants: '没有使用方时不查盘、不推理，也不留退避或字体等待的计时器；同一时刻最多一批在推理；盘上或内存里已有的字不再推理；退避中只有到点的计时器能开新推理，确定用不了以后不再推理、不排重试；「在算」的标记只在正在推理的字上；字体加载好、推理都答上之后停下，有使用方时要的字都进了内存',
    },
    {
        module: 'src/services/localMetadataFillQueue.ts',
        model: 'test/formal/localMetadataFillQueue.model.test.ts',
        invariants: '同一首同时最多一次在跑，同时在跑的不超过并发数，名额空着又有能跑的歌时一定开跑；取消或关掉之后不开跑新的、在跑的都 abort、等着的和重试计时器清空；放弃一首只 abort、移出那一首；no-match 不自己重试；failed 退避重试、连续三次后不再重试，已重新入队的不另排重试；abort 的那次结果作废；连续失败的不同的歌到阈值就熔断暂停（同一首再失败不加长这一串，队列报的这一串和规格的账一致），暂停时不开跑，这一串里和暂停里没被放过的歌的失败撤回（不计次、不排重试、回去排队、如实告知），每首最多放过一次，这一串只在一轮之内累计，取消和关掉解除暂停；暂停指数退避，成功之前只增不减、不超过上限，熔断时没有能撤回的、且撤回后无事可做或上次暂停已到上限，或上限那一档暂停满两次，就结束这一轮（记作音源连不上）；暂停时一定还有事可做，上次熔断后没有回答就跑完的一轮也记作连不上；进度 0 ≤ completed ≤ total 且 total − completed 不少于在等加没 abort 的在跑；放着不管都成功时最终停下，都失败（暂停照常放行）时这一轮在有限步内结束，每首要么放弃要么没失败；曲库无限大（每首了结前当新歌再入队）都失败时也在有限步内结束，最多暂停 1000、2000、2000 三次（不插队的那一遍，本机约 2 分钟）',
    },
    {
        module: 'src/services/localMetadataFillQueue.ts',
        model: 'test/formal/localMetadataFillQueuePriority.model.test.ts',
        invariants: '插队那一遍（a、b 入队，c 插队、开始播放时撤回插队、名单为空时回到普通位置，约 16 万个状态，本机单独跑约 2.5 分钟）：插队的歌排在等着的最前面，还能跑却在等时没插队的不开跑（插队的歌不会饿着），插队只挪位置（失败次数和放过一次不从头算），正在跑的（没 abort）、等重试的、关着时、和空闲时上一轮停下或连不上都不动；撤回插队和空名单只把还在等的插队歌排到最后；开跑时是插队的那首被熔断撤回失败或在暂停里失败、回去排队时回到最前面（开始播放后、或不在插队名单里了就不算）；不插队那一遍的各条在这一遍里照样成立（几首插队之间后插的在前、名单换了之后旧的插队回到普通位置由单测查）',
    },
    {
        module: 'src/services/lyricPrematch.ts',
        model: 'test/formal/lyricPrematch.model.test.ts',
        invariants: '播放来取时，同一组输入的预匹配在跑或新鲜就不另发请求，否则只发自己的一个；预匹配在同一组输入在跑或新鲜、或播放占着这首时不另发；播放拿到的结果总是同一组输入的，预匹配没找到的不交给播放，只在它自己那次请求失败时报错（预匹配失败或没找到就改问自己的）；放掉之后只剩播放占着的，留着这首时什么都不动；在等的播放总有一个在跑的请求；放着不管（请求都命中、都没找到或都失败）时每次播放都有了结果',
    },
    {
        module: 'src/services/localMetadataFill.ts',
        model: 'test/formal/localMetadataFillWrites.model.test.ts',
        invariants: '还原、取消、全关之后，之前开始的那次不再写库、它的封面不再开始下载、不再写封面缓存（在跑的都已 abort，写库在事务里看 signal，封面那一路一起放弃）；还原忘掉存着的自动匹配并记成 restored，还原前开始的那次写不进匹配；还原过的歌在读库晚于还原的带 force 入队或文件变化之前补缺不再碰它，入队（带不带 force 都一样）读在还原前、排进在还原后也一样；每次写库和下载都带着 signal；全关时不发搜索和封面下载；封面缓存里有的在线封面，库里这首一定还显示着，同一首先后两张封面只留后一张；决定写缓存的那一刻库里显示着这张；库里不再显示的封面（还原、取消、全关、只关封面开关、文件变了），还在下的、还在写缓存的都已 abort',
    },
    {
        module: 'src/services/localMetadataCoverLane.ts',
        model: 'test/formal/localMetadataCoverLane.model.test.ts',
        invariants: '同一首同时最多一个在下，同时在下的不超过并发数，名额空着又有能下的歌时一定开下、加急的先开；同一首最多一张在等且是最后要的那张，不是最后要的那张还在下的都已 abort；放弃一首只 abort、作废那一首，指定了谁就只动那人要的；取消（指定了谁就只取消那人的）之后没有那些在等的、在下的都 abort、不开下那些新的，别人的不受影响；按人报的进度和状态对得上；每次要的封面恰好结束一次且结果对（abort 过的一律 dropped）；放着不管最终停下',
    },
    {
        module: 'src/services/onlineMusic/sourceReadiness.ts',
        model: 'test/formal/sourcesSettled.model.test.ts',
        invariants: 'sourcesSettledNow 为真当且仅当最新的主等待和全部附加等待都已了结，被替掉的旧主等待晚到不算数；此刻调用 builtinSourcesSettled 微任务跑完即 resolve 当且仅当 sourcesSettledNow 为真；订阅者听到的最后一个值是现值、每次都是变化；等待都了结后已稳定',
    },
    {
        module: 'src/services/lyricFallback/gate.ts',
        model: 'test/formal/lyricFallbackGate.model.test.ts',
        invariants: '同一平台同时在跑的不超过并发数，在跑的就是没了结的请求；开始的间隔和窗口内次数不超限；熔断开着时不开始、没有排着的，半开时只在空着时放一个试探，只有回答能关上它、试探的其他失败不动它；先开始最急的（前台、预取、后台）；算数的限流失败打开熔断；留着的回答直接给、不发请求；每个调用只回答一次，前台和预取调用到时限就有回答；放着不管都有回答、最终静止（熔断关着或半开等下一次）；模组连续两次算数的失败才暂停，暂停只在到期时结束、到期就回模组',
    },
    {
        module: 'src/components/app/playback/start/refreshShownLocalSong.ts',
        model: 'test/formal/shownLocalSongRefresh.model.test.ts',
        invariants: '都回来后若还在放这首，显示的封面是最新记录要的那张（记录没封面时不挑封面，歌上是专辑借的那张）、当前歌由最新记录建出；换歌后不再写歌、队列和封面；取来没显示的图都已 revoke；记下的封面来源就是显示的那张的；放着不管不留没回来的读和取图',
    },
    {
        module: 'src/components/app/local-song-edit/localSongEdit.ts',
        model: 'test/formal/shownLocalSongRefresh.model.test.ts',
        invariants: '可还原的答案总记在正在放的歌名下；有答案时它来自回来时仍是最后一次的读，旧读晚回来不覆盖；读都回来后答案就是最后一次读的',
    },
    {
        module: 'src/stores/useStatusMessageStore.ts',
        model: 'test/formal/statusMessageStore.model.test.ts',
        invariants: 'key 不重复，最多 5 张，每个频道最多一张；了结过的加载器不以 loading 留在栈里、也不晚些冒出来；取消只拿掉自己那张；完成、失败把自己那张原地变成结果、key 不变，不论它压在第几层；都了结、计时器放完后没有常驻的 loading 卡；只看栈顶、频道不去重这两种回退模型都抓得到',
    },
    {
        module: 'src/services/localLyricSearchStop.ts',
        model: 'test/formal/localLyricSearchStop.model.test.ts',
        invariants: '没联系上或抛错的搜索不计数也不清零；每一步计数最多加一；没有播放在等的预匹配不写库；有播放在等（自己发的、加入预匹配的、或从内存取走预匹配的）的干净没搜到按规则计数：同一组输入且来源没多出来时接着计，离上次计数不到 30 分钟不计也不清零，否则从一开始；计数到上限且来源没多出来时播放和预匹配都不再发搜索，来源多出来就又会搜；没停又没有可取的预匹配时播放发一个搜索；没联系上或抛错的预匹配不留给播放；解除之后计数为零，解除前开始的搜索在解除后不计数，播放拿到解除前的预匹配的没搜到时自己再问；命中后不留计数；放着不管（都没搜到或都没联系上）时每次播放都了结；分两个模型走尽（解除和改名、来源增减），时间用离散的「过 30 分钟」动作推进；变异（没联系上也计数、去掉停止判断、去掉解除代数、预匹配留下没联系上的、预匹配不留干净没搜到的、命中不清计数、去掉 30 分钟间隔、不看来源集合、少了来源也重计、解除前的预匹配照样算数、来源按准备时而不是开搜时记）都抓得到；去掉同一次搜索去重抓不到，因为两次计数同一时刻发生，被 30 分钟间隔挡住',
    },
    {
        module: 'src/services/localLyricsMatch.ts',
        model: 'test/formal/localLyricSearchStop.model.test.ts',
        invariants: '同上：播放匹配和预匹配按解除代数、问了哪些来源和已记过的搜索判断这次没搜到算不算数',
    },
    {
        module: 'src/components/visualizer/monet/monetPortraitLoader.ts',
        model: 'test/formal/monetPortraitLoader.model.test.ts',
        invariants: '莫奈网络封面解码成功，或解码拒绝但图片加载成功时只交付一次。旧请求晚到不改结果，取消后不再交付或重试。连续失败最多重试两次，最终只报一次失败。结果返回或取消后不留图片监听和计时器。',
    },
    {
        module: 'src/components/visualizer/tune/mood.ts',
        model: 'test/formal/tuneMood.model.test.ts',
        invariants: '调谐小角色的姿势：离地高度一帧最多变 2、蹲坐一帧最多变一级，侧移时抬起另一侧的脚，蹲坐时重心回正，坐着手放下，跳起不超过 0.45 s；开唱动作只在歌词行内，有节拍表时点头落在节拍表时钟的拍头上；平缓主题不跳不摇摆；没信号时不停步、不因响度坐着；停步不超过 12 s 且脚在着地帧；坐下、站起之间至少 1.3 s（拖进度除外）；歌一句接一句地唱着时最终站在地上、不停步',
    },
    {
        module: 'src/library/suites/bravais/bravaisDeleteSession.ts',
        model: 'test/formal/bravaisDeleteSession.model.test.ts',
        invariants: '同一首不会同时在草稿和写入中的批里、也不会进两批；模式关着时没有草稿；草稿退出前都还在歌单里（能撤销）；退出和成功的写入回来时屏幕上的歌不变（不闪回），失败的那批重新出现；已藏起的再按 X 不改状态；写入都回来、模式关着时什么都不藏',
    },
    {
        module: 'electron/wallpaper/textInputOverlay.cjs',
        model: 'test/formal/wallpaperTextInputOverlay.model.test.ts',
        invariants: '有会话就恰好一个窗口、没有会话一个都不留（不显示也不残留，任何时候最多一个 alive）；窗口只有 ready 后才显示；每次结束会话都按它自己的 id 回报，过期 id 的 change、close、reposition 不改状态；输入只会在会话开着时写回页面；没 ready 时一定有超时计时器，会话结束后不留计时器；换字段复用同一个窗口',
    },
    {
        module: 'src/components/visualizer/tune/pet.ts',
        model: 'test/formal/tunePet.model.test.ts',
        invariants: '调谐小角色的桌宠小动作：同时最多一个；要的身体这个停留点不允许、平缓主题下不可保留、音乐的动作进行中时都在 0.3 s 的收尾里；音乐的动作进行中不开始新的；不超过自己的长度；闲置的不在冷却里、不是最近三个之一（别的都做不了时只避开上一个）；开始时长度放得进停留点剩下的时间；关键字道具只在唱着那一行时开始，两次之间至少 25 s、同一个至少 90 s；静态模式什么都没有；坐着、暂停、拖进度、只剩几秒的停留点都走过；站着的空停留点上 20 s 内会做点什么，平缓主题的飞机上 150 s 至少做五个；变异（去掉最近三个、去掉冷却、忙时照样开始、忙时不收尾、关键字两种间隔、关键字等过了那一行、不看停留点、平缓不筛、长度不裁、只剩最近三个时不放宽、静态模式不记冷却）都抓得到',
    },
    {
        module: 'electron/systemMediaControls/smtcIpc.cjs',
        model: 'test/formal/smtcArtwork.model.test.ts',
        invariants: '没在放时会话关着、在放时标题是当前这首；显示的缩略图总是当前这首的（别的歌的封面晚到不写）；同一首放着时不倒退回更早交的封面（晚到的旧下载被 artworkSeq 丢掉，去掉这道检查模型抓得到）；下载都了结后显示这首变成当前之后最后交的那张，下载失败就是没有；交封面至多 3 次的序列状态空间走完（exhausted）',
    },
    {
        module: 'src/services/automix/profileService.ts',
        model: 'test/formal/automixProfileScope.model.test.ts',
        invariants: '离开范围后旧地址不能入队，旧解码不能发布；仅替换相邻曲目时分析仍有效；重新入围后新请求在解码完成时只发布一次，队列能排空',
    },
    {
        module: 'src/services/prefetchService.ts',
        model: 'test/formal/automixProfileScope.model.test.ts',
        invariants: '同一曲目、音质与授权共用查找；循环更新授权后，仅当前地址进入预取缓存和分析',
    },
    {
        module: 'sources/spotify/main/connect.cjs',
        model: 'test/formal/spotifyConnect.model.test.ts',
        invariants: '同一时刻最多一个打开的 dealer WebSocket 和最多一个在飞的 connect-state PUT；ready 状态必有打开的 socket；覆盖连接握手超时、心跳 ping/pong 超时、PUT 401/404 重连与旧 PUT 在新连接上回 404 不误杀新连接；stop/dispose 后旧 epoch 的异步回调不改状态、不建新资源；dispose 后进入 stopped 且无残留 socket 和定时器；放着不管最终停在稳定态',
    },
];

/** 模型文件放在这里，文件名以这个结尾。 */
export const FORMAL_MODEL_DIR = 'test/formal/';
export const FORMAL_MODEL_SUFFIX = '.model.test.ts';
