// sources/qq/core/qqMusicuCalls.ts
// 这个音源向 QQ 的 musicu 发的每一种子请求（module 与 method）。QqMusicuRequest 和 qqLyricProvider 的 requestQQ 只收这里的，
// 多发一种就要先登记在这里；网页版经歌词中转发出，中转只放行 shared/lyricProxyHosts.mjs 列出的子请求，
// test/unit/services/lyricProxyRelays.test.ts 核对这张表和那张表一一对应。

export const QQ_MUSICU_CALLS = {
    /** 精简版客户端的匿名搜歌（qqLyricProvider.ts）。 */
    liteSearch: { module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicLite' },
    /** 歌词（qqLyricProvider.ts）。 */
    lyrics: { module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo' },
    /** 按 id 查歌（qqSongDetail.ts）。 */
    songDetail: { module: 'music.pf_song_detail_svr', method: 'get_song_detail_yqq' },
    /** 歌单详情的回退（qqMusicuPlaylist.ts）。 */
    playlist: { module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo' },
    /** 歌手资料里的别名（qqArtistAliases.ts）。 */
    singerDetail: { module: 'music.musichallSinger.SingerInfoInter', method: 'GetSingerDetail' },
} as const;

/** One kind of musicu call this source makes. */
export type QqMusicuCall = (typeof QQ_MUSICU_CALLS)[keyof typeof QQ_MUSICU_CALLS];
