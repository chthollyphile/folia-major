import { qrcDecrypt } from '@folia/folium-source-kit';
import { FallbackError, type FallbackEnv, type FallbackLyrics, type FallbackSong } from '../types';
import { callMusicu } from './musicu';
import { qqSongIdOf } from './songs';

// packages/lyric-fallback/src/qq/lyrics.ts
// A song's QQ lyrics: one GetPlayLyricInfo call for the QRC (word timing) with its translation and romanization, each a
// hex of encrypted text that the kit's qrcDecrypt opens. Handed back raw, as the QQ source does: the host parses them by
// format and finds the chorus from the text (QQ has no chorus data).

const PLAY_LYRIC_INFO = { module: 'music.musichallSong.PlayLyricInfo', method: 'GetPlayLyricInfo' } as const;

const toBase64 = (value: string): string => {
    let binary = '';
    new TextEncoder().encode(value).forEach((byte) => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary);
};

const hexOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const isQrc = (content: string): boolean => content.includes('(') && content.includes(')') && /\[\d+,\d+\]/.test(content);

// An LRC document (a line starting with a time tag); anything else is not a lyric the host is to parse.
const isLrc = (content: string): boolean => /^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/m.test(content);

const decrypt = async (hex: string, what: string): Promise<string> => {
    try {
        return await qrcDecrypt(hex);
    } catch (error) {
        throw new FallbackError('invalid-response', `QQ GetPlayLyricInfo: the ${what} did not decrypt (${error instanceof Error ? error.message : String(error)})`);
    }
};

/** The lyrics of `song`; null where QQ has none, or the song has no numeric songid to ask by. */
export const fetchQqLyrics = async (env: FallbackEnv, song: FallbackSong): Promise<FallbackLyrics | null> => {
    const songId = qqSongIdOf(song);
    if (songId === null) return null;
    const { data } = await callMusicu(env, PLAY_LYRIC_INFO, {
        albumName: toBase64(song.album?.name ?? ''),
        crypt: 1,
        ct: 19,
        cv: 2111,
        interval: Math.floor((song.durationMs ?? 0) / 1000),
        lrc_t: 0,
        qrc: 1,
        qrc_t: 0,
        roma: 1,
        roma_t: 0,
        singerName: toBase64(song.artists.map(artist => artist.name).join(', ')),
        songID: songId,
        songName: toBase64(song.title),
        trans: 1,
        trans_t: 0,
        type: 0,
    });
    const lyricHex = hexOf(data?.lyric);
    if (!lyricHex) return null;
    const transHex = hexOf(data?.trans);
    const romaHex = hexOf(data?.roma);
    const lyric = await decrypt(lyricHex, 'lyric');
    const translation = transHex ? await decrypt(transHex, 'translation') : '';
    const romanization = romaHex ? await decrypt(romaHex, 'romanization') : '';
    const qrc = isQrc(lyric);
    if (!qrc && !isLrc(lyric)) return null;
    const track = {
        format: qrc ? 'qrc' as const : 'lrc' as const,
        text: lyric,
        ...(translation ? { translationText: translation } : {}),
        ...(romanization ? { romanizationText: romanization } : {}),
    };
    return qrc ? { wordByWord: track } : { main: track };
};
