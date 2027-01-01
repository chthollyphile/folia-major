# lyric-fallback

宿主的匿名歌词与元数据保底：某个平台的音源模组没装、没就绪、启动失败或者被熔断时，宿主用这个包里那个平台的匿名网页接口
取歌词、歌曲信息和副歌时间段，用的是平台自己的 id（`qq` 等），挂在歌词来源登记表的保底层上（`src/utils/lyrics/lyricSources.ts`）。
什么时候问哪一家、请求怎么发出去都由宿主决定（`src/services/lyricFallback/`），包只管拼请求、读响应、把结果整理成统一形状。

```ts
import type { FallbackPlatformFactory } from '@folia/lyric-fallback';
import fallbackPlatforms from 'virtual:folia-lyric-fallback-platforms'; // 只在 src/services/lyricFallback/register.ts

const platforms = fallbackPlatforms.map(({ create }) => create({ request, isPureMusicText })); // 都由宿主注入，包内不发网络请求、不读设置
```

入口只导出类型和 `FallbackError`，不列平台。哪几家进包是构建的事：宿主构建的虚拟模块 `virtual:folia-lyric-fallback-platforms`
（`dev/build/lyricFallbackPlatforms.mjs`，vite 与 vitest 各挂一次）按构建参数 `FOLIA_LYRIC_FALLBACK_PLATFORMS`（没设时按构建的去处取
缺省清单）只 import 带着的那几家的 `src/<id>/index.ts`，构建没带的平台连同它的目录都不进包。单测带全部平台。

别名 `@folia/lyric-fallback` 指向 `src/index.ts`，在这几处各配一处：根 `tsconfig.json` 的 `paths`、`vite.config.ts` 与
`vitest.config.ts` 的 `resolve.alias`、模块图（`dev/mcp/ts-code-map/graph/modules.mjs` 的 `ALIAS`）。只从包的入口取。
音源模组不用它（`sources/tsconfig.json` 和 `dev/sources/build.mjs` 里没有这个别名）。

## 规矩

- 只有 `src/services/lyricFallback/` 可以 import 这个包（D133）。
- 包里不 import 包外的东西，只有 kit（`@folia/folium-source-kit`）例外，用它的解密（D308，例外登记在
  `test/unit/dedicatus/contracts/packageIndependence.test.ts`）。类型只用 ES2022 和 DOM（`tsconfig.json`，`npm run typecheck` 编它）。
- 每个平台一个目录 `src/<id>/`，目录名是平台音源模组的短 id，Dedicatus 的 D123 把它当作那个平台自己的目录。平台的请求、
  响应和 id 写法只写在那个目录里；它的 `index.ts` 导出 `createFallback(env): FallbackPlatform`（`FallbackPlatformFactory`），
  构建的平台清单按这个名字取。
- 请求的拼法是这个包自己的一份，不和音源模组共用：模组会带登录、换客户端身份，保底永远匿名。只有解密（格式本身）从 kit 取。
- 歌曲的 id 写法必须和那个平台的音源模组一模一样（`FallbackSong` 就是音源的歌曲 DTO 的形状，宿主用同一个转换），否则存着的
  匹配记录换一条路就认不出来。每家用契约测试和模组自己的函数对照（`test/unit/lyricFallback/`）。
- 请求只发到中转放行表（`shared/lyricFallbackHosts.mjs`）里的地址，按表里的方法、查询参数和正文规矩：放行表没有的请求在中转被拒。
  查询参数逐个登记名字和取值范围（写法见那个文件开头），表只放这个包真发的参数，不放宽：公共部署的中转不能变成平台其余接口的匿名代理。
- 平台的风控回答抛 `FallbackError`，`kind: 'rate-limited'`，宿主的熔断据此让这一家暂停一阵；读不懂的回答 `kind: 'invalid-response'`。
- 纯音乐提示语按宿主的规则认（`env.isPureMusicText`），只在那个平台的音源模组也这样认时才问它。

## 加一个平台

1. `src/<id>/index.ts` 导出 `createFallback(env): FallbackPlatform`。不用在哪里登记：目录在、构建带着它，虚拟模块就把它带进包。
2. 放行表（`shared/lyricFallbackHosts.mjs`）加它用到的地址和每个地址的查询参数；平台清单 `platforms` 和缺省清单 `defaults`
   里要有它（契约测试 `test/unit/dedicatus/contracts/lyricFallbackPlatforms.test.ts` 查：每个平台目录都在清单里，它的每条
   放行规则的地址都有请求用到，它发的每个请求都过得了中转、发出去的地址和它拼的一字不差）。
3. 宿主的语言文件加 `lyricProvider.<id>`（保底条目的名字）。
4. 解析用录下来的响应做夹具（`test/unit/lyricFallback/fixtures/<id>/`），id 写法和模组对照的契约测试照 QQ 的写。
   有两步的调用（先找、再取）时，在夹具目录放 `leading.json`（`{ "<origin+path>": "<夹具文件>" }`），
   放行表的契约测试用它答第一步，第二步的地址才会被问到。
