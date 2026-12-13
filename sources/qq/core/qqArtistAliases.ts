import type { FoliumSourceSong } from '@folia/folium';
import { QQ_MUSICU_CALLS } from './qqMusicuCalls';
import { requestQqMusicu, type QqMusicuRequest } from './qqTransport';

// sources/qq/core/qqArtistAliases.ts
// lyrics@1.getArtistAliases：歌手在 QQ 资料里登记的别名（原文名），给宿主的匹配用（あいみょん 在 QQ 叫「爱缪」）。
// 只读歌手自己的资料：musicu `GetSingerDetail` 的 `ex_info.foreign_name`，和 `basic_info.name` 末尾括号里的名字
// （「爱缪 (あいみょん)」，只收像名字的，见 looksLikeName）。歌的 `desc`（翻唱写「原唱: 爱缪」）、歌词头、专辑名都说的是别人，一律不读。
// 2026-12-13 实测：匿名、经 requestQqMusicu 的网页 comm 可答；一次 40 个 mid 照答；没有外文名的歌手 foreign_name 为空串。

type Mid = string;

// 一个子请求最多带几个歌手 mid（实测 40 个照答）；再多分成几个子请求，仍是一次 musicu。
const QQ_SINGER_MIDS_PER_REQUEST = 40;
// 歌手 mid 的样子（字母数字）。别的 id 不问：网页中转按 shared/lyricProxyHosts.mjs 校验 singer_mids，一个不像 mid 的
// 会让整次被拒，其余歌手也就没有答案。
const QQ_SINGER_MID = /^[0-9A-Za-z]{1,32}$/;
// foreign_name 列几个名字时的分隔。不按逗号、斜杠分：「Earth, Wind & Fire」「AC/DC」这类名字本身就带它们。
const FOREIGN_NAME_SEPARATOR = /[、；;]/u;
// 名字末尾括号里的，只在它像一个名字时才收。QQ 也拿这个括号写说明（「某人 (台湾男歌手)」这一类，用来区分同名的人），
// 说明里总有说身份、性别、来历的词；带这些词的一律不收。宁可少收一个名字（「女王蜂」这样含这些字的名字只靠 foreign_name），
// 也不把一句说明当成别名。长度也限住：名字不会写到 40 个字。
const DESCRIBING_WORDS = /歌手|乐队|樂隊|乐团|樂團|组合|組合|男|女|艺人|藝人|演员|演員|主唱|成员|成員|原唱|翻唱|配音|声优|聲優|作曲|作词|作詞|制作|製作|音乐人|音樂人|歌姬|偶像|团体|團體/u;
const BRACKET_NAME_MAX_LENGTH = 40;
const looksLikeName = (text: string): boolean => text.length <= BRACKET_NAME_MAX_LENGTH && !DESCRIBING_WORDS.test(text);
const TRAILING_BRACKET = /^(.*?)\s*[（(]([^（()）]+)[)）]\s*$/u;

const singerRequest = (mids: Mid[]): QqMusicuRequest => ({
    ...QQ_MUSICU_CALLS.singerDetail,
    param: { singer_mids: mids, ex_singer: 1, wiki_singer: 0, group_singer: 0, pic: 0, photos: 0 },
});

const sameName = (a: string, b: string) => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** 一位歌手资料里的别名：foreign_name 拆开，加上名字末尾括号里的；和名字本身相同的去掉。 */
export const readQqSingerAliases = (singer: unknown): { mid: Mid; aliases: string[] } | null => {
    const basic = (singer as { basic_info?: { singer_mid?: unknown; name?: unknown } } | null)?.basic_info;
    const mid = typeof basic?.singer_mid === 'string' ? basic.singer_mid : '';
    if (!mid) return null;
    const written = typeof basic?.name === 'string' ? basic.name.trim() : '';
    const bracket = written.match(TRAILING_BRACKET);
    const name = bracket ? bracket[1].trim() : written;
    const foreign = (singer as { ex_info?: { foreign_name?: unknown } }).ex_info?.foreign_name;
    const listed = [
        ...(typeof foreign === 'string' ? foreign.split(FOREIGN_NAME_SEPARATOR) : []),
        ...(bracket && looksLikeName(bracket[2].trim()) ? [bracket[2]] : []),
    ].map(alias => alias.trim()).filter(alias => alias && !sameName(alias, name));
    const aliases: string[] = [];
    for (const alias of listed) if (!aliases.some(kept => sameName(kept, alias))) aliases.push(alias);
    return { mid, aliases };
};

/**
 * 这些歌的歌手在 QQ 资料里的别名，按歌手 mid（歌的 artists[].id）。没有 mid（或 id 不像 mid）的歌手不问；没有别名的不列。
 * 一次 musicu；整次被拒、子请求被拒时没有答案的歌手不列（宿主当作没有别名，过一会儿再问）。
 */
export const getQqArtistAliases = async (songs: FoliumSourceSong[]): Promise<Record<string, string[]>> => {
    const mids = [...new Set(songs.flatMap(song => (Array.isArray(song.artists) ? song.artists : [])).map(artist => artist.id).filter((id): id is string => typeof id === 'string' && QQ_SINGER_MID.test(id)))];
    if (mids.length === 0) return {};
    const groups: Mid[][] = [];
    for (let start = 0; start < mids.length; start += QQ_SINGER_MIDS_PER_REQUEST) groups.push(mids.slice(start, start + QQ_SINGER_MIDS_PER_REQUEST));
    const answers = await requestQqMusicu(Object.fromEntries(groups.map((group, index) => [index === 0 ? 'singers' : `singers${index}`, singerRequest(group)])));
    const asked = new Set(mids);
    const aliases: Record<string, string[]> = {};
    for (const answer of Object.values(answers)) {
        if (answer.code !== 0) continue;
        const singers = (answer.data as { singer_list?: unknown } | null | undefined)?.singer_list;
        if (!Array.isArray(singers)) continue;
        for (const singer of singers) {
            const read = readQqSingerAliases(singer);
            if (read && asked.has(read.mid) && read.aliases.length > 0) aliases[read.mid] = read.aliases;
        }
    }
    return aliases;
};
