# 写一个音源模组（Folium 2）

Folia 的在线平台（网易云、QQ 音乐、酷狗……）在 Folium 2 里都是**音源模组**：仓库 `sources/<id>/` 下的十个随安装包分发（九家在线平台和默认停用的洛雪），
第三方的音源模组用同一套接口。本文讲一个音源模组由哪几块组成、宿主替它做了什么、它要守哪些约定。
每个类型和成员的签名以生成的 [API 参考](api.md) 为准（「音源（Folium 2）」与「音源类模组的 main 入口」两节），这里不重复。
普通模组的写法（清单、权限、client 与 main 入口、注册表）见 [Folium 规范](../../mods/README.md) 和
[模组开发与贡献指南](contributing.md)。

## 1. 什么算音源模组

`mod.json` 写 `"folium": 2`、并且声明了 `sources` 的模组就是音源类模组。它和普通模组分开对待：

- **不受普通模组的网络和存储限额约束**：不用声明 `net.fetch`、`filesystem.data`；main 入口的 `api.net` 走 Electron 的 `net`
  （二进制、流式、不设回答上限、时限自己定、可用自己的命名分区）；`api.storage` 上限 16 MB；清单 `secrets` 声明的密钥槽每个 64 KB。
  音源自己发的请求不算进别的模组经 `folium.omni` 调它时的次数额度。
- **比普通模组先起来、后离开**：音源一组排在所有普通模组之前启动，第一屏单独等这一组（最多 3 秒），晚到的回来后选中的平台、
  队列里的歌和保留的账号自动恢复。卸载排在普通模组之后，卸载前宿主先停掉它正在放的歌，再等它的 `api.onBeforeUnload`（最多 3 秒）。
  别的模组启用、停用、安装都不会让它的 main 入口重启，只有它自己变了才重载。
- **热路径不计时**：宿主在渲染时同步读的成员（`getAvailability`、`routeOf`、能力的 getter 等）只包一层 try/catch，抛错时回这个成员的
  保守答复、记一行日志；音源方法失败是平常结果，只记一行、不弹提示，失败的含义由 `describeFailure` 说。
- **导出窗口里不启动**：`folium.sources` 只在主窗口里能用。

信任上的几件事不在豁免之列：第三方音源模组照样受模组系统总开关管；没有官方签名的要「社区模组」开着才能安装和加载；启用要确认（确认窗口多写一段：它提供哪些音源、会保管你在这些平台的登录、
不受网络和存储限额约束、随应用一起启动，以及下面清单里声明的证书例外与歌词中继域名）、「这次不带模组启动」时不加载。
第三方音源模组不要求签名；带了签名照旧验过贴标签。

只想读在线平台的数据（搜歌、按 id 找回歌、歌词）的模组不用写音源，用 [`folium.omni`](api.md#foliumomniservice) 即可。

## 2. 清单

```json
{
  "folium": 2,
  "id": "my-source",
  "name": "我的音源",
  "version": "1.0.0",
  "client": "client.mjs",
  "main": "index.cjs",
  "locales": "locales",
  "assets": "assets",
  "sources": [
    {
      "id": "main",
      "name": { "zh-CN": "我的音源", "en": "My source" },
      "requires": ["search@1", "songs@1", "playback.audio@1"]
    }
  ]
}
```

`sources` 里每一项是一个音源，不运行模组也能知道它提供什么（「设置 → 音源」、开箱引导、启用确认都读它）：

| 字段 | 说明 |
| --- | --- |
| `id` | 模组里的音源 id。宿主认它的名字是 `folium.<模组 id>.<音源 id>`（内置音源是短 id，如 `qq`），歌曲的 `source` 就是这个名字 |
| `name` | 名字，字符串或按语言的对象，最多 64 个字 |
| `requires` | 它要用的标准能力（`search@1` 这样带版本）；这台宿主没实现其中一个时清单校验就拒绝。自定义能力不写在这里 |
| `keepForMatching` | 开箱引导里用户没勾它时落到「只用于匹配」而不是停用（见第 6 节）。只对内置副本生效 |
| `offByDefault` | 没有记录时读作停用：新装、升级上来的用户都要自己去启用，开箱引导里也不预先勾选。只对内置副本生效 |
| `enableNotice` | 启用这家前要让人看到的一句话，字符串或按语言的对象，最多 300 个字；显示在「设置 → 音源」那一行和开箱引导里它的那一项下面。只对内置副本生效 |
| `claims` | 接管一个安装包不带的内置音源时要接的短 id 和旧数据：`storeKeys`、`partitions`、`userDataDirs`、`legacyCacheDirs`（媒体缓存目录下的旧缓存目录），都不能超出受信表那一行（见第 6 节）。`claims` 里宿主不认识的字段会被忽略，不认领任何东西，这样给新宿主打的包在旧宿主上也装得上 |
| `certificateExceptions` | 要放宽证书检查的域名，启用确认窗口里列出 |
| `lyricRelayHosts` | 要经宿主歌词中继的域名，启用确认窗口里列出 |
| `selfSignedUserServers` | `true`：连用户自己填写的服务器（如家里的 NAS）时接受它的自签证书。只是如实声明，请求由 main 入口自己发、宿主拦不住；第三方与覆盖副本的启用确认窗口里列出，内置副本不经确认，在「设置 → 音源」那一行写明 |

只有 `folium: 2` 才有的其他字段：`locales`（语言表目录，每种语言一个 `<语言>.json`）、`assets`（静态资源目录）、`secrets`（密钥槽，最多 64 个）、
`contexts`（client 在哪些窗口运行）、`native`（内置音源随应用带的原生件；接管副本用自己包里 `native/` 下的那份，见第 6 节；第三方用不了）。声明了 `sources` 就必须有 `client`：音源在那里注册。
空的 `sources` 不算数：清单校验拒绝，不能拿它换豁免。

`npm run folium:check <目录>` 会核对清单里每个音源都在 client 里注册了、用到的能力宿主都认得。

## 3. client：注册音源

```js
export function activate(folium) {
  const handle = folium.sources.register({
    id: 'main',
    displayName: folium.i18n.key('name.full'),
    shortName: folium.i18n.key('name.short'),
    capabilities: {
      'search@1': { /* … */ },
      'songs@1': { /* … */ },
      'playback.audio@1': { /* … */ },
    },
  });
  // 之后才 await
}
```

- **在 `activate` 的第一个 `await` 之前注册**，第一屏才找得到它。清单没声明的 id、同一个 id 注册两次、没有能力的定义都会抛错。
  用户停用的音源根本不注册（`handle.unregister` 那时什么也不做）。
- 定义的成员见 [FoliumSourceDef](api.md#foliumsourcedef)：名字、记号（`mark`，一个字加一个颜色，不用平台的商标图）、
  `getAvailability`、`describeFailure`、`capabilities`、`itemKinds`、`routeOf`。
- 界面上的文字用模组自己的语言表：交 `folium.i18n.key(...)`，宿主按当时的界面语言取，换语言时跟着变；只能交字符串的地方
  （歌单名之类）用 `folium.i18n.text(...)`。见 [FoliumI18nService](api.md#foliumi18nservice)。
- 失败抛 `folium.sources.error(code, message, details)` 造的错，宿主按 `code` 认（要登录、没会员、地区限制、网络……），
  见 [FoliumSourceErrorCode](api.md#foliumsourceerrorcode)。
- **「没有」和「没问到」分开答。** 搜歌（`search@1`）答空页、取歌词（`lyrics@1.getLyrics`）答 `null`，宿主都当成「确实没有」：
  自动配歌词会把它记作这首歌在这里找不到，连着几次都找不到就不再自动去搜。请求失败、超时、被限流、上游拒绝、回答读不懂，
  都要抛错，不要吞成 `null` 或空页；宿主把抛错当成「没问到」，不记成没有，以后还会再问。只有确实没有时才答 `null` 或空页，
  比如歌缺了取歌词必需的标识、上游正常回答了却没有这首的歌词。一条路失败后改走另一条（换匿名再搜之类），另一条也失败时同样抛错，
  不要拿前一条答的空结果顶上。宿主看不到模组里面做了什么，外部模组也无从审计，只能按这条约定理解你的答案：吞掉的失败会让
  用户的歌被当成没有歌词、不再去找。这是对已有答法的说明，不是新接口：不守这条的旧模组照常能用，宿主不会因此出错，
  最多是某首歌的自动搜歌词被提前停下（用户手动搜一次就恢复）。
- 渲染时要同步读的小东西（会话 token、设备 id）放 `folium.sources.pageStore(id)`，同步读写。
- 能力或成员的答案随账号、系统变了（getter 的值变了），调 `handle.changed()`，宿主重新读。
- 不请自来的提示（自己的本地服务停了）用 `handle.notify(...)`。
- client 和 main 之间用 `folium.rpc` / `api.rpc`，和普通模组一样。

### 能力

能力按标准 id 加版本声明，一个音源只实现它有的那些：

| 能力 | 做什么 |
| --- | --- |
| `search@1` | 搜歌（以及专辑、歌手、歌单） |
| `songs@1` | 按 id 取歌、一首歌的已知信息与可用性；可选的「对应歌曲」（见下面） |
| `playback.audio@1` | 给地址，宿主自己放 |
| `playback.external@1` | 应用外面的播放器，宿主驱动并跟着它 |
| `playback.surface@1` | 播放页上模组自己的画面（`<video>`、嵌入页），声音也是它自己的（见第 4 节） |
| `reports@1` | 听歌上报 |
| `lyrics@1` | 自己歌的歌词；带 `crossSource` 时也给别的歌、本地歌配歌词；可选的「歌手别名」（见下面） |
| `auth@1` | 登录与退出（扫码、浏览器、表单） |
| `library@1` | 登录账号自己的歌单、收藏 |
| `catalog@1` | 专辑、歌手、歌单与其中的歌 |
| `recommendations@1` | 每日推荐、私人 FM 等 |
| `explore@1` | 平台自己的推荐页 |
| `mutations@1` | 红心、歌单增删、收藏 |
| `covers@1` | 封面按尺寸取图的规则 |
| `raw@1` | 平台后端的原始接口，给 `platform.raw` |

成员签名见 API 参考里各能力的类型（[FoliumSourceCapabilities](api.md#foliumsourcecapabilities) 列出全部）。几条约定：

- 宿主不认识的标准能力在模组那一行警告一次、略过；`folium.sources.supports(id, version)` 问这台宿主实现了什么。
- 自定义能力写成 `x.<模组 id>.<名字>@<版本>`，宿主不读，别的模组经 `folium.omni.capability(sourceId, id)` 取。
- 每个能力可以声明 `access: 'account'`（只有登录了才能用）；默认是匿名可用。「只用于匹配」只给匿名就能配歌词或信息的音源（第 6 节）。
- 同时有几种播放方式的音源要写 `routeOf(song)`：同步、不发请求，答这首歌走 `audio`、`external` 还是 `surface`。没写、答了没实现的方式、
  或者抛错时，按 `capabilities` 里写的先后取第一种。
- 歌以外的条目（视频之类）在 `itemKinds` 里声明种类和特性（有没有歌词、能不能红心、上不上报），歌用 `kind` 指明。没声明的种类按歌对待：
  会去取歌词、跨源匹配、上报、红心可点。

### 对应歌曲（`songs@1.counterpartSources` / `getCounterparts`）

有的音源能只凭 id 说出「别家的这首歌，在我这里是哪一首」（同一个平台上的同一条录音，只是经不同的音源去播）。用户把一张平台歌单
转存成 Folia 歌单并选了「改由某个音源播放」时，宿主拿歌单里的歌来问那个音源；答得出的歌换成它的，答不出的照原样留着。

- `counterpartSources`：能替哪些音源的歌回答，写它们的音源 id（内置的是短 id，如 `netease`、`qq`、`kugou`）。可以是 getter，
  变了调 `handle.changed()`。不写或是空的，`getCounterparts` 不会被调。
- `getCounterparts(songs)`：按顺序答每一首在自己这边的那首（`FoliumSourceSong`），没有就是 `null`。
- 只做精确对应：要按歌名歌手去找的，答 `null`。宿主不做、也不要音源做模糊匹配。
- 只读、没有副作用，最好不发请求。宿主一次问一整张歌单：每次调用最多 200 首、最多等 10 秒，一整张最多等 60 秒；超时、抛错、
  答的不是数组的那一批全部算「没有」，
  有一批超时了就不再往下问。云盘歌和歌以外的条目（视频之类）不拿来问。
- 拿到的每首歌（[FoliumSourceForeignSong](api.md#foliumsourceforeignsong)）只有公开的东西：来源音源的 id、歌在那边的 `id` 和
  `publicId`、歌名、歌手名、专辑名、时长、封面。来源音源的 `data`、账号、凭据都不给。
- 答出来的歌之后就当作这个音源的歌存进歌单、拿去播，所以要带上列表里要显示的字段（歌名、歌手、专辑、封面、时长），
  直接用传进来的那些就行，不必为此联网。答了别的音源的歌、不成样子的东西，宿主当成 `null`。
- 宿主什么时候不问：音源没注册（模组没装、没启用、还没加载完）、在「设置 → 音源」里被停用或只用于匹配（它的歌现在播不了，
  换过去没有意义）、`getAvailability()` 说没配好、没有声明任何来源。没配好的音源最好照样声明来源：界面才能把它列出来并提示去配。这几种情况歌全部照原样留着，界面会说明原因。

内置音源的歌在别的音源眼里的 id：网易云的 `id` 是数字歌曲 id；QQ 音乐的 `id` 是 songmid（上游没给 songmid 的歌是数字 songid），
`publicId` 是数字 songid；酷狗的 `id` 是歌曲的 hash。

### 歌手别名（`lyrics@1.getArtistAliases`，Folium 2.2）

有的音源把歌手写成另一种文字（本地文件写「あいみょん」，音源写「爱缪」）。给别的歌、本地歌配歌词和信息时，宿主会遇到歌名和时长都对、
只有歌手名写法不同的候选；这时它问音源这些歌手还叫什么，答得出的名字能让候选对上。

- 要和 `crossSource` 一起写；`getArtistAliases(songs)` 收几首自己的歌（一次最多 10 首），按歌手 id（歌的 `artists[].id`）答
  `{ [歌手 id]: 别名[] }`。没有别名的歌手不列。
- **别名只取歌手自己的资料**：平台给这位歌手登记的原文名、外文名、本名。不要从歌的简介、备注、歌词、专辑名之类的自由文字里读：
  翻唱歌的简介写「原唱：某某」，那是另一位歌手；专辑名里的括号也常写着别人。读了这些，翻唱会被当成原唱。
- 宿主怎么用：只问歌名和时长都对上（两边时长都已知）、歌手没对上的候选；别名只当作「同一个名字的另一种写法」，名字要整个相同，
  不按包含算，一位歌手的别名只用在这位歌手身上，单个字的不算。和同一首歌其他歌手撞名、或者同时对上歌曲的两位歌手的，那位歌手的别名整批不用。
  门槛不降：别名只是让歌手这一项算对上。歌名也要靠候选标题括号里的译名才对上（两项都靠别名）时，两边时长最多差 1 秒，
  其他情况照旧是 3 秒。
- 宿主按「音源 + 歌手 id」记住答案：有别名的记 24 小时，没有的记 1 小时，最多记 2000 位歌手。等它的时间和一次搜索一样（3.5 秒）；
  超时、抛错、答的不成样子都算没有别名，照常配，不报错。答案里不是这几首歌的歌手的 id、不是文字的、空的、超过 100 个字的都扔掉，
  一位歌手最多留 8 个（宿主也只读前 8 个）。后台自动补全信息时，已经有候选按原写法就能收下的，不再问别名；匹配窗口照旧问。
- 不写这个成员：宿主一次都不会问，请求次数不变，歌手别名也不起作用。和这个成员无关、对所有音源都生效的只有一条：候选标题括号里的译名
  （以及歌的 `translatedTitles`、`aliases`）可以让歌名算对上，但只在本地写了歌手、两边时长都已知且对上时才用；本地没写歌手的歌不用它
  （「Opening」「Theme」这类通用标题太容易撞上）。
- Folium 2.1 及更早的宿主不认这个成员，也不会问；写了它的模组在旧宿主上照常加载，不用检查 `minor`。

### 用表单登录的一种方式（登录方式的 `form`，Folium 2.3）

扫码或浏览器登录之外，有的平台还能让用的人粘贴一把 token 或 cookie 登录。这种方式和别的方式并列在登录窗口的选择器里：

- 在 `getLoginMethods`（或 `resolveLoginMethods`）答的那一种方式上写 `form`，字段、按钮、说明和失败文字的写法同 `getLoginForm`；
  再写 `auth@1.submitLoginMethodForm(methodId, values)`。没有 `submitLoginMethodForm` 的音源，带 `form` 的方式被宿主去掉。
- 选中这种方式时宿主停下正在进行的扫码或浏览器登录，不向平台要码、不开浏览器，在选择器下面画表单，标题和说明用这种方式的
  `label`、`note`；换回别的方式照常开始。
- 扫码是主要的方式时，给扫码那一种标 `preferred`：登录窗口一打开就用它要码，表单那一种留在选择器里。Folium 2.3 起扫码登录才认
  `preferred`；更早的宿主在几种扫码方式之间先等用的人选。
- 提交走 `submitLoginMethodForm`：reject 时错误留在表单上（按 `errors` 里的码显示）；resolve 之后宿主读账号，读不到时表单上说
  登录了却没读到账号，窗口不关。凭据怎么验、存在哪，由音源自己决定。
- 和 `getLoginForm` 的区别：写了 `getLoginForm` 的音源整个只用表单登录，选中它就给表单，没有别的方式；`form` 只管那一种方式。
- Folium 2.2 及更早的宿主不读 `form`，会把这种方式当成普通方式开始（`startLogin(methodId)`）。所以只在
  `folium.host.folium.minor >= 3` 时列出它；网页版的模块没有 folium API，看 `createSource` 拿到的 `env.folium`
  （[网页音源](web-sources.md)，没有它的是更早的网页版）。

## 4. `playback.surface@1`：播放页上的画面

`playback.surface@1` 是 `playback.external@1` 的成员再加一个 `mount`：宿主像驱动外部播放器一样驱动它（每半秒问一次 `getStatus`），
画面由模组自己画。声音不进宿主的音频图：均衡器、频谱、automix、音频缓存、视频导出都不作用于它。

- **盒子**：宿主在播放页下面给一块容器，歌词和字幕画在它上面，播放页自己的背景在它显示时让开。`mount(container, { song })`
  在宿主接手这首歌时、`play` 之前调，把画面放进 `container`（ShadowRoot 里一块铺满的新元素，不接指针），返回拿掉它的函数。
  换歌、换播放方式、停播、窗口没了时宿主调这个函数。同一个 `<video>` 在两个容器之间挪动会接着放。`mount` 不要抛错：抛了盒子是空的，声音照旧。
- **可见性**：离开播放页时盒子隐藏，声音继续。只有主窗口有盒子：OBS 来源、遥控窗口、导出窗口里没有画面。
- **窗口重建**：播放器在窗口的页面里，主窗口重建（比如切换透明模式）时它跟着没了。宿主交接时先把它暂停；交接前在放的，
  新窗口按离开时的位置再调一次 `play(song, startSec)`，交接前是暂停的就停在原位。所以 `play` 要能在一个新页面里从任意位置开始。
- **没加载时**：`getStatus` 什么都没加载时回空的 `mediaId`，不要抛错（否则每次窗口重建都多一条警告）；`isStatusForSong` 要能分清是不是这首。
- **DRM**：嵌入页在这里放不了网站的 DRM 媒体；隐藏时嵌入页可能自己暂停。盒子不接指针，要点击的页面（登录、验证）不能放进去，放在模组自己的界面里（比如面板里经 `folium.ui.embed` 嵌入）。
- 视频类条目记得在 `itemKinds` 里声明，并写 `routeOf`。

示范：[`dev/folium/sample-video-source`](../../dev/folium/sample-video-source/README.md)（三段测试视频走 surface，一首歌走宿主音频）。

## 5. main 入口与 `api` 的新成员

音源模组的 main 入口拿到的 `api` 是 [FoliumSourceMainApi](api.md#foliumsourcemainapi)：普通模组的全部成员，再加下面这些（普通模组没有）。
成员的签名和细节以 API 参考为准：

| 成员 | 做什么 |
| --- | --- |
| `api.net` | Electron `net` 的 `fetch` / `request`、自己的命名分区 `session(name)`、`resolveProxy` |
| `api.net.session(name)` | 分区里的 `fetch`、代理、清存储，以及给沙箱页用的 `intercept`（本分区的 http(s) 请求都由处理函数应答）和 `refusePermissions`（拒绝一切权限）。**这两个每个分区只调一次**：撤销不计数，`intercept` 每种 scheme 只有一个处理函数，`refusePermissions` 撤销时把分区的权限处理函数一起拿掉 |
| `api.media` | `allow(rule)`：给平台的媒体地址加跨域头（可带有效期、跟随重定向）；`serve(name, handler)`：`folia-mod://<模组 id>/_media/<name>/…` 的流，支持 Range；`url`、`parseRange` |
| `api.cache` | 并入宿主媒体缓存预算的目录 `dir()`、请宿主修剪 `requestPrune()`、把自己的缓存条目交给宿主的缓存视图 `provideEntries()` |
| `api.seal` | 用系统凭据库（safeStorage）加密 |
| `api.secrets` | 清单 `secrets` 声明的密钥槽（第三方音源保管会话用） |
| `api.windows` | 隐藏的沙箱窗口 `hidden()`、主窗口在不在 |
| `api.shell.openExternal`、`api.dialog.pickFile`、`api.host.locale` | 浏览器登录、选文件、界面语言 |
| `api.onBeforeUnload`、`api.onBeforeQuit` | 卸载前、退出前收尾（各最多等 3 秒）。`onBeforeQuit` 只要登记着，每次退出都会等它：只在真有收尾要做时登记，做完就撤 |
| `api.onPlayersOrphaned` | 主窗口没了、也没有窗口接手播放时，暂停应用外面的播放器 |
| `api.diagnostics` | 登录诊断报告与自检里这个音源的那一段 |
| `api.reportError` | 自己处理不了的错交进宿主的崩溃报告，不打扰用户 |
| `api.legacy.store`、`api.paths.legacy`、`api.cache.legacyDir`、`api.native` | 只给内置音源（和接管它们的副本）：受信表或 `claims` 里认领的旧 electron-store 键、userData 目录、旧缓存目录，以及原生件（内置与覆盖副本拿随应用带的，接管副本拿自己包里的） |

worker、子进程、本机 HTTP 服务用 Node 自带的。凭据（cookie、token、密码）的值不写进日志。

## 6. 用户怎么管它

- **三种状态**：「设置 → 音源」里每个音源一行，启用 / 只用于匹配 / 停用，命令面板里有同样的切换命令，切换不用重启。
  停用的音源什么都不运行（main 入口不 `require`、client 不导入、语言表和媒体规则都不登记），它在队列、历史、歌单里的歌留着、标「音源未启用」。
  「只用于匹配」只给声明了 `lyrics@1.crossSource` 或 `songs@1.metadataMatch`、并且对应能力匿名可用的音源：它不出现在切换器、登录、搜索里，
  一律按没登录对待，main 入口推迟到它的 client 第一次调 `folium.rpc` 时才启动。
- **清除数据**：登出并删掉它的会话（受信表或 `claims` 里的旧键和分区、`secrets`、`pageStore`）、`online_provider_<id>_*` 缓存、
  `api.cache.dir()` 和模组数据目录。和停用、卸载分开。
- **覆盖**：`userData/mods` 里同 id 的副本要官方签名校验通过、版本更高、`folia` 范围满足、用户确认过一次，才替代内置副本。
- **接管**：安装包没带某个内置音源时（安装包自己声明带了哪些），外部模组可以在 `sources[].claims` 里写明要接的短 id 和旧数据，
  经用户确认后以那个短 id 出现，旧登录、队列里的歌接着用。`claims` 不能超出受信表那一行；签名不匹配的不让接管；一个 id 只给先确认的那个模组。
  彻底移除的内置音源（汽水，2026-12）在受信表里留着那一行、标成 `retired`：任何安装包都不带它，只有官方签名（`verified`）的副本能接管，
  未签名、预览签名的只能以自己的名字运行（「设置 → 音源」提示 `claim-not-official`）。
  内置音源自己的旧媒体协议（如 `folia-fnmusic://`）只交给内置副本：接管的模组拿到短 id 后，存下来的这类旧地址回 404。
  安装包不带的音源也不带它的原生件：接管副本的 `api.native` 解析到自己目录里的 `native/<名字>/<platform>-<arch>/<入口>`（入口由宿主按名字定），
  名字要清单 `native` 与那一行 `native` 都写了；路上有符号链接或出了模组目录答 `native-unsafe-path`，没带本系统那份答
  `native-not-in-mod:<名字>:<系统>`。确认窗口会说它带着自己的原生程序。
- **打包**：仓库里的内置音源用 `npm run sources:pack -- <id>` 打成能「从 zip 安装」的包：清单补上受信表那一行的 `claims`，给了私钥就带
  `folium.sig.json`，声明了原生件的按系统带上那一份（`--system`；Apple Music 伴侣程序只有 Windows 的）。未签名的包只能接管（`retired` 那一行连接管也要官方签名），
  官方签名、版本更高的才能覆盖。各家装上后能跑到哪一步见 [`dev/sources/README.md`](../../dev/sources/README.md) 的「打成 zip」。

### 分发

第三方音源模组不收进 folium-compound 仓库，也不经它签名：放在你自己的仓库里发布 zip，再到 folium-compound 开
[「Awesome-Folia 登记」issue](https://github.com/chthollyphile/folium-compound/issues/new?template=awesome-entry.yml)，以外部链接登记。
它会出现在应用里模组市场的「Awesome-Folia · 外部作品」一段，用户点「前往仓库」下载，拖进「设置 → 模组」安装（要「社区模组」开着），
有问题也去你的仓库反馈。清单里写上 `repository` 和 `bugs`，模组详情里就有这两个链接。

**应用内安装（推荐）**：仓库在 GitHub 上的话，登记时把「应用内安装」选成「提供」，然后每次发版建一个**正式 Release**
（不是草稿或预发布），tag 写 `v<版本>` 或 `<版本>`（x.y.z，与 `mod.json` 的 `version` 一致），附上名为 `<模组 id>-<版本>.zip`
的文件（和拖进来安装的 zip 一样，`mod.json` 在根目录或唯一的一层目录里，`id` 就是登记 id）。folium-compound 每隔几小时读一次你的
最新 Release，记下版本和 SHA-256；之后用户在模组市场里点「安装」或「更新」，Folia 直接从 GitHub 下载这个文件，核对 SHA-256、
id 和版本后按未签名的模组安装（启用时照常要用户确认）。发新版不用再开 issue。资产名对不上、或者最新 Release 里没有它时，
市场里退回只有「前往仓库」。已经登记过的条目要开通，再开一个登记 issue、填同一个 id、选「提供」即可。

### 接管网易云、QQ 音乐、酷狗：和匿名保底对齐

宿主给 `netease`、`qq`、`kugou` 三家带了**匿名保底**：这家的音源模组不在或用不了时，宿主自己匿名去平台网页接口取歌词、歌曲信息和副歌，
只用于歌词的跨源匹配和歌曲信息匹配（本地歌、Navidrome 歌配在线信息），不搜歌、不放歌、不登录。用户在「设置 → 音源」的「匿名保底」一组
可以整个关掉，那里也逐家显示现在由谁提供。保底不在公开契约里：模组不用、也不能为它声明什么，接管这几家时守下面两条即可。

**歌曲 id 写法与保底一致。** 匹配记下的只有平台和歌曲 id（`matchedLyricsSource` 加歌曲 id、本地歌的 `onlineMetadata.songId`），不记当时是
模组还是保底取的；以后再取这首歌的歌词，按那时的走法去问。所以同一首歌经你的模组和经保底给出的 id 必须相同：

| 平台 | `id` | 还要写的 |
| --- | --- | --- |
| `netease` | 歌曲数字 id 的十进制文本，如 `'186016'` | `lyrics@1.songIdOf` 把正整数的文本认作自己的歌（保底同样凭 id 就能取歌词，本地歌按存下的 id 重新取） |
| `qq` | songmid；上游没给 songmid 的歌用数字 songid 的文本 | 有 songmid 时 `publicId` 写数字 songid 的文本（不以 0 开头的正整数，不超过 int32），`lyricIds: { qq: <songmid> }` |
| `kugou` | 歌曲 hash，大写 | `lyricIds: { kugou: <hash> }` |

本地歌配上 QQ 音乐、酷狗的信息时，存的是 `lyricIds` 里的 songmid、hash（宿主把它们写成歌上的 `qqMid`、`kgHash`），网易云存的是 `id`。
写法对不上的后果：旧记录在你的模组里查不到。查不到时答「没有这首」不会改问保底，只能等用户重新匹配；抛错也只有下面熔断里那几种才计数。

**模组就绪就用模组，保底只补空。** 每个平台、每项功能（`lyrics@1.crossSource` 的歌词匹配、`songs@1.metadataMatch` 的信息匹配）分别判断：

- 你的模组启用（或「只用于匹配」）、声明了这项能力、`getAvailability()` 说配好了、这项要账号时也登录了：用你的模组，保底不发请求。
- 保底只在这几种情况下顶上：模组没装、启动失败、还没注册；在场但没声明这项能力；`getAvailability()` 说没配好或运行时不可用；
  这项要账号却没登录（包括「只用于匹配」时要账号的那几项）；模组熔断。
- **熔断**：模组就绪，但连续 2 次抛出 `network`、`invalid-response`，或带 `httpStatus: 429`、`retryAfterMs` 的错误
  （`folium.sources.error(...)`），这一家改走保底 10 分钟，到期先回到你的模组。只有这几种错误计数；其他结果（包括答「没有这首」、
  别的错误码）让计数归零。
  单次失败不当场改问保底：自动匹配本来就会接着问下一个来源。
- 用户在「设置 → 音源」**停用**的平台不补：停用就是这家一次网都不联。
- 也不补的：联邦搜索（保底的歌放不了）；启动后音源还没到齐的头几秒（最多 3 秒，免得刚问了保底、模组随即注册上来）；
  保底总开关关着、开箱引导的音源一页还没答完、这份构建不带这家（构建参数 `FOLIA_LYRIC_FALLBACK_PLATFORMS`），或保底自己被平台限流暂停时。

## 7. 从实验接口 `omni.providers` 迁过来

Folium 1 的实验接口 `omni.providers`（[FoliumOmniProviderDef](api.md#foliumomniproviderdef)）还能用，它现在是新注册表上的一层薄壳。
要更多能力（登录、曲库、歌单改动、外部播放、自己的网络与存储）就改写成音源模组：

1. 清单改 `"folium": 2`，加 `sources`，去掉 `experimental` 里的 `omni.providers` 和为它声明的 `net.fetch`。
2. `search` → `search@1`，`getSong` → `songs@1`，`getAudioUrl` → `playback.audio@1`，`getLyrics` → `lyrics@1`；歌曲从
   `FoliumProviderSong` 换成 [FoliumSourceSong](api.md#foliumsourcesong)。
3. 要在主进程里请求的（凭据加密、跨域、本地服务）挪进 main 入口，用 `api.net`、`api.seal`、`api.media`。

## 8. 示范与仓库里的音源

- [`dev/folium/sample-source-full`](../../dev/folium/sample-source-full/README.md)：实现每个标准能力族的契约测试音源，外加一个外部播放器音源和一个自定义能力。
- [`dev/folium/sample-video-source`](../../dev/folium/sample-video-source/README.md)：`playback.surface@1`。
- 仓库里的内置音源在 [`sources/`](../../sources/README.md)，每家的 `README.md` 写它靠哪个上游、版本钉在哪。它们怎么构建、依赖怎么打包、
  安装包带哪几家见 [`dev/sources/README.md`](../../dev/sources/README.md)。往 Folia 仓库里加一个平台的步骤见
  [`src/services/onlineMusic/README.md`](../../src/services/onlineMusic/README.md) 的「接入一个新平台」。
- 网页版和 Docker 不跑模组：要在那里用一个没编进构建的平台，平台维护者另提供一个外部网页音源模块，由部署者配置加载，见
  [外部网页音源模块](web-sources.md)。
