# lyric-fallback

宿主的匿名歌词与元数据保底：某个平台的音源模组没装、没就绪、启动失败或者被熔断时，宿主用这个包里那个平台的匿名网页接口
取歌词、歌曲信息和副歌时间段，用的是平台自己的 id（`qq` 等），挂在歌词来源登记表的保底层上（`src/utils/lyrics/lyricSources.ts`）。
什么时候问哪一家、请求怎么发出去都由宿主决定（`src/services/lyricFallback/`），包只管拼请求、读响应、把结果整理成统一形状。

```ts
import { createFallbackPlatforms } from '@folia/lyric-fallback';

const platforms = createFallbackPlatforms({ request }); // request 由宿主注入，包内不发网络请求、不读设置
```

别名 `@folia/lyric-fallback` 指向 `src/index.ts`，在这几处各配一处：根 `tsconfig.json` 的 `paths`、`vite.config.ts` 与
`vitest.config.ts` 的 `resolve.alias`、模块图（`dev/mcp/ts-code-map/graph/modules.mjs` 的 `ALIAS`）。只从包的入口取。
音源模组不用它（`sources/tsconfig.json` 和 `dev/sources/build.mjs` 里没有这个别名）。

## 规矩

- 只有 `src/services/lyricFallback/` 可以 import 这个包（D133）。
- 包里不 import 包外的东西，只有 kit（`@folia/folium-source-kit`）例外，用它的解密（D308，例外登记在
  `test/unit/dedicatus/contracts/packageIndependence.test.ts`）。类型只用 ES2022 和 DOM（`tsconfig.json`，`npm run typecheck` 编它）。
- 每个平台一个目录 `src/<id>/`，目录名是平台音源模组的短 id，Dedicatus 的 D123 把它当作那个平台自己的目录。平台的请求、
  响应和 id 写法只写在那个目录里；入口 `src/index.ts` 只把各家列出来。
- 请求的拼法是这个包自己的一份，不和音源模组共用：模组会带登录、换客户端身份，保底永远匿名。只有解密（格式本身）从 kit 取。
- 歌曲的 id 写法必须和那个平台的音源模组一模一样（`FallbackSong` 就是音源的歌曲 DTO 的形状，宿主用同一个转换），否则存着的
  匹配记录换一条路就认不出来。每家用契约测试和模组自己的函数对照（`test/unit/lyricFallback/`）。
- 请求只发到中转放行表（`shared/lyricFallbackHosts.mjs`）里的地址，按表里的方法和正文规矩：放行表没有的请求在中转被拒。
- 平台的风控回答抛 `FallbackError`，`kind: 'rate-limited'`，宿主的熔断据此让这一家暂停一阵；读不懂的回答 `kind: 'invalid-response'`。

## 加一个平台

1. `src/<id>/index.ts` 导出 `create<Id>Fallback(env): FallbackPlatform`，在 `src/index.ts` 的清单里加一行。
2. 放行表加它的地址，构建参数的平台清单（`shared/lyricFallbackHosts.mjs` 的 `platforms`）里要有它。
3. 宿主的语言文件加 `lyricProvider.<id>`（保底条目的名字）。
4. 解析用录下来的响应做夹具（`test/unit/lyricFallback/fixtures/<id>/`），id 写法和模组对照的契约测试照 QQ 的写。
