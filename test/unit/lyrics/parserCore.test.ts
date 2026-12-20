import { describe, expect, it } from 'vitest';
import { detectTimedLyricFormat, resolveExplicitFileTimedLyricFormat } from '@/utils/lyrics/formatDetection';
import {
    findTranslationsForSortedStartTimes,
    parseEnhancedLRC,
    parseLRC,
    parseLyricsByFormat,
    parseQRC,
    parseTTML,
    parseVTT,
    parseYRC
} from '@/utils/lyrics/parserCore';
import { splitCombinedTimeline } from '@/utils/lyrics/timelineSplitter';

const expectNonDecreasingWordTimes = (words: Array<{ startTime: number; endTime: number }>) => {
    for (let index = 1; index < words.length; index += 1) {
        expect(words[index].startTime).toBeGreaterThanOrEqual(words[index - 1].startTime);
        expect(words[index].endTime).toBeGreaterThanOrEqual(words[index].startTime);
    }
};

const TTML_ADVANCED_FIXTURE = [
    '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:amll="http://www.example.com/ns/amll" itunes:timing="Word">',
    '<head><metadata>',
    '<ttm:agent type="person" xml:id="v1"><ttm:name>Alice</ttm:name></ttm:agent>',
    '<ttm:agent type="person" xml:id="v2"><ttm:name>Bob</ttm:name></ttm:agent>',
    '<amll:meta key="musicName" value="Ignored Song Title"/>',
    '<amll:meta key="artists" value="Ignored Artist"/>',
    '</metadata></head>',
    '<body dur="00:08.000">',
    '<div begin="00:01.000" end="00:08.000" itunes:songPart="Chorus">',
    '<p begin="00:01.000" end="00:05.000" itunes:key="L1" ttm:agent="v2">',
    '<span begin="00:01.000" end="00:01.400">hurri</span><span begin="00:01.400" end="00:02.000">cane</span> ',
    '<span tts:ruby="container" amll:empty-beat="2"><span tts:ruby="base">風</span><span tts:ruby="textContainer"><span tts:ruby="text" begin="00:02.000" end="00:02.500">かぜ</span></span></span>',
    '<span ttm:role="x-bg" begin="00:03.000" end="00:04.000"><span begin="00:03.000" end="00:03.500">echo</span><span begin="00:03.500" end="00:04.000">es</span><span ttm:role="x-translation" xml:lang="zh-CN">回声</span></span>',
    '<span ttm:role="x-translation" xml:lang="zh-CN">飓风之风</span>',
    '<span ttm:role="x-roman" xml:lang="en-Latn">hurricane kaze</span>',
    '</p>',
    '</div>',
    '</body>',
    '</tt>',
].join('');

const TTML_AGENT_OVERLAP_FIXTURE = [
    '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">',
    '<body><div>',
    '<p begin="00:01.000" end="00:05.000" itunes:key="L1" ttm:agent="v1">',
    '<span begin="00:01.000" end="00:05.000">Main</span>',
    '</p>',
    '<p begin="00:02.000" end="00:06.000" itunes:key="L2" ttm:agent="v2">',
    '<span begin="00:02.000" end="00:06.000">Harmony</span>',
    '<span ttm:role="x-translation" xml:lang="zh-CN">和声翻译</span>',
    '</p>',
    '<p begin="00:06.000" end="00:08.000" itunes:key="L3" ttm:agent="v2">',
    '<span begin="00:06.000" end="00:08.000">Next</span>',
    '</p>',
    '</div></body>',
    '</tt>',
].join('');

describe('parserCore', () => {
    it('resolves explicit lyric formats from supported file names', () => {
        expect(resolveExplicitFileTimedLyricFormat('song.vtt')).toBe('vtt');
        expect(resolveExplicitFileTimedLyricFormat('song.ttml')).toBe('ttml');
        expect(resolveExplicitFileTimedLyricFormat('song.qrc')).toBe('qrc');
        expect(resolveExplicitFileTimedLyricFormat('song.yrc')).toBe('yrc');
        expect(resolveExplicitFileTimedLyricFormat('song.krc')).toBe('krc');
        expect(resolveExplicitFileTimedLyricFormat('song.lrc')).toBeUndefined();
        expect(resolveExplicitFileTimedLyricFormat('song.txt')).toBeUndefined();
    });

    it.each(['[00:01.00]', '[00:01]', '[[00:01.00]]', '[[00:01]]'])(
        'uses the same line and estimated word times for %s',
        (tag) => {
            const input = '\uFEFF' + tag + '星灯亮起\r\n[00:05.125]纸船';
            expect(detectTimedLyricFormat(input)).toBe('lrc');
            const result = parseLRC(input);
            expect(result.lines.map(line => line.startTime)).toEqual([1, 5.125]);
            expect(result.isWordByWord).toBe(false);
            expect(result).toEqual(parseLRC('[00:01.00]星灯亮起\n[00:05.125]纸船'));
        }
    );

    it('splits matching line heads without losing translations, romanization or blank markers', () => {
        const { main, trans, romanization } = splitCombinedTimeline(
            '[[00:01]]\n[00:01]星灯\n[[00:01.00]]星光\n[00:01.00]xing deng\n[[00:05.37]]纸船'
        );
        const lyrics = parseLRC(main, trans, {}, romanization);
        expect(lyrics.lines).toMatchObject([
            { startTime: 1, fullText: '星灯', translation: '星光', romanization: 'xing deng' },
            { startTime: 5.37, fullText: '纸船' }
        ]);
    });

    it('recognizes enhanced lines with alternate heads and keeps precise word tags', () => {
        const text = '[[00:01]]星[00:01.325]灯[00:02.00]\n[00:03]纸船';
        expect(detectTimedLyricFormat(text)).toBe('enhanced-lrc');
        const parsed = parseEnhancedLRC(text);
        expect(parsed.isWordByWord).toBe(true);
        expect(parsed.lines).toMatchObject([
            { fullText: '星灯', words: [
                { text: '星', startTime: 1, endTime: 1.325 },
                { text: '灯', startTime: 1.325, endTime: 2 }
            ] },
            { fullText: '纸船', startTime: 3 }
        ]);
    });

    it('normalizes every tag of a repeated line head, not only the first', () => {
        expect(parseLRC('[00:01][[00:05]]副歌\n[00:09]尾').lines.filter(line => line.fullText).map(line => line.fullText))
            .toEqual(parseLRC('[00:01.00][00:05.00]副歌\n[00:09.00]尾').lines.filter(line => line.fullText).map(line => line.fullText));
    });

    it('leaves bracketed text alone and rejects incomplete or nested line markers', () => {
        const text = '[00:01.00]at [12:34] or [[12:35]]\n[[00:02]a\n[00:03]]b\n[[[00:04]]]c\n[00:05.]d';
        expect(detectTimedLyricFormat(text)).toBe('lrc');
        expect(parseLRC(text).lines).toMatchObject([{ startTime: 1, fullText: 'at [12:34] or [[12:35]]' }]);
    });

    it('parses standard LRC with translation matching and interlude insertion', () => {
        const lyrics = parseLRC(
            '[00:04.00]Hello world\n[00:10.00]再见',
            '[00:04.20]你好 世界\n[00:10.10]Goodbye'
        );

        expect(lyrics.lines).toHaveLength(3);
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('Hello world');
        expect(lyrics.lines[1].translation).toBe('你好 世界');
        expect(lyrics.lines[2].fullText).toBe('再见');
        expect(lyrics.lines[2].translation).toBe('Goodbye');
        expectNonDecreasingWordTimes(lyrics.lines[1].words);
    });

    it('parses enhanced LRC metadata and precise word timing', () => {
        const lyrics = parseEnhancedLRC(
            '[ti:Song]\n[ar:Artist]\n[00:00.000]<00:00.000>你<00:00.300>好<00:00.600>!<00:00.900>',
            '[00:00.000]Hello'
        );

        expect(lyrics.title).toBe('Song');
        expect(lyrics.artist).toBe('Artist');
        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].fullText).toBe('你好!');
        expect(lyrics.lines[0].translation).toBe('Hello');
        expect(lyrics.lines[0].words.map(word => word.text)).toEqual(['你', '好', '!']);
        expect(lyrics.lines[0].words[0].startTime).toBe(0);
        expect(lyrics.lines[0].words[0].endTime).toBe(0.3);
    });

    it('parses YRC with translation alignment and preserved word timing', () => {
        const lyrics = parseYRC(
            '[1000,800](1000,250,0)你(1250,250,0)好',
            '[00:01.00]hello'
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].startTime).toBe(1);
        expect(lyrics.lines[0].endTime).toBe(1.8);
        expect(lyrics.lines[0].fullText).toBe('你好');
        expect(lyrics.lines[0].translation).toBe('hello');
        expect(lyrics.lines[0].words.map(word => word.text)).toEqual(['你', '好']);
        expectNonDecreasingWordTimes(lyrics.lines[0].words);
    });

    it('parses QRC with translation alignment and preserved word timing', () => {
        const lyrics = parseQRC(
            '[1000,800](1000,250)你(1250,250)好',
            '[00:01.00]hello'
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].startTime).toBe(1);
        expect(lyrics.lines[0].endTime).toBe(1.8);
        expect(lyrics.lines[0].fullText).toBe('你好');
        expect(lyrics.lines[0].translation).toBe('hello');
        expect(lyrics.lines[0].words.map(word => word.text)).toEqual(['你', '好']);
        expectNonDecreasingWordTimes(lyrics.lines[0].words);
    });

    it('parses QRC when text appears before each timing tag', () => {
        const lyrics = parseQRC(
            '[1000,800]你(1000,250)好(1250,250)',
            '[00:01.00]hello'
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].fullText).toBe('你好');
        expect(lyrics.lines[0].translation).toBe('hello');
        expect(lyrics.lines[0].words.map(word => word.text)).toEqual(['你', '好']);
        expect(lyrics.lines[0].words[0].startTime).toBe(1);
        expect(lyrics.lines[0].words[1].startTime).toBe(1.25);
    });

    it('parses VTT cues and strips cue markup', () => {
        const lyrics = parseVTT(
            'WEBVTT\n\n00:00.000 --> 00:01.500\n<c.red>Hello&nbsp;&amp; hi</c>',
            'WEBVTT\n\n00:00.000 --> 00:01.500\n你好'
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].fullText).toBe('Hello & hi');
        expect(lyrics.lines[0].translation).toBe('你好');
        expect(lyrics.lines[0].endTime).toBe(1.5);
    });

    it('parses TTML advanced lyric structure without promoting song metadata', () => {
        expect(detectTimedLyricFormat(TTML_ADVANCED_FIXTURE)).toBe('ttml');

        const lyrics = parseTTML(TTML_ADVANCED_FIXTURE);
        const line = lyrics.lines[0];

        expect(lyrics.title).toBeUndefined();
        expect(lyrics.artist).toBeUndefined();
        expect(lyrics.isWordByWord).toBe(true);
        expect(lyrics.ttml?.timingMode).toBe('Word');
        expect(lyrics.ttml?.agents?.v2).toEqual({ id: 'v2', name: 'Bob', type: 'person' });

        expect(line.id).toBe('L1');
        expect(line.agentId).toBe('v2');
        expect(line.songPart).toBe('Chorus');
        expect(line.isChorus).toBe(true);
        expect(line.blockIndex).toBe(1);
        expect(line.fullText).toBe('hurricane 風');
        expect(line.translation).toBe('飓风之风');
        expect(line.romanization).toBe('hurricane kaze');
        expect(line.alternateTexts).toEqual([
            { role: 'translation', language: 'zh-CN', text: '飓风之风' },
            { role: 'romanization', language: 'en-Latn', text: 'hurricane kaze' },
        ]);

        expect(line.words.map(word => word.text)).toEqual(['hurricane', '風']);
        expect(line.words[0].startTime).toBe(1);
        expect(line.words[0].endTime).toBe(2);
        expect(line.words[0].syllables?.map(syllable => syllable.text)).toEqual(['hurri', 'cane']);
        expect(line.words[0].syllables?.[1].endsWithSpace).toBe(true);
        expect(line.words[1].syllables?.[0].ruby).toEqual([{ text: 'かぜ', startTime: 2, endTime: 2.5 }]);
        expect(line.words[1].syllables?.[0].emptyBeat).toBe(2);

        expect(line.backgroundVocal?.text).toBe('echoes');
        expect(line.backgroundVocal?.translation).toBe('回声');
        expect(line.backgroundVocal?.words.map(word => word.text)).toEqual(['echoes']);
        expect(line.backgroundVocals).toEqual([line.backgroundVocal]);
        expect(lyrics.lines).toHaveLength(1);
    });

    it('estimates word timing for line-timed TTML instead of one whole-line word (#1257)', () => {
        const ttmlHead = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Line">';
        // Apple's line lyrics: text straight inside <p>.
        const apple = `${ttmlHead}<body><div><p begin="0:00.550" end="0:04.010" itunes:key="L1">Every possible post-man be like</p></div></body></tt>`;
        // AMLL-style inline translation inside an untimed span.
        const inline = `${ttmlHead}<body><div><p begin="0:00.550" end="0:04.010">`
            + '<span>Every possible post-man be like </span><span ttm:role="x-translation">每一种都这样</span></p></div></body></tt>';

        for (const source of [apple, inline]) {
            const lyrics = parseTTML(source);
            const [line] = lyrics.lines;

            expect(lyrics.isWordByWord).toBe(false);
            expect(line.fullText).toBe('Every possible post-man be like');
            expect(line.words.map(word => word.text)).toEqual(['Every', 'possible', 'post-man', 'be', 'like']);
            expect(line.words.every(word => !word.syllables)).toBe(true);
            expect(line.words[0].startTime).toBeCloseTo(0.55);
            expect(line.words.at(-1)!.endTime).toBeLessThanOrEqual(4.01);
            line.words.slice(1).forEach((word, index) => {
                expect(word.startTime).toBeGreaterThan(line.words[index].startTime);
            });
        }
        expect(parseTTML(inline).lines[0].translation).toBe('每一种都这样');
    });

    it('keeps TTML span timing even when the file says it is line-timed', () => {
        const source = '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Line">'
            + '<body><div><p begin="00:01.000" end="00:03.000"><span begin="00:01.000" end="00:01.500">Hello</span> '
            + '<span begin="00:01.500" end="00:02.500">world</span></p></div></body></tt>';
        const [line] = parseTTML(source).lines;

        expect(line.words.map(word => [word.text, word.startTime, word.endTime])).toEqual([
            ['Hello', 1, 1.5],
            ['world', 1.5, 2.5],
        ]);
    });

    it('folds overlapping TTML lines from a different agent into harmony vocals', () => {
        const lyrics = parseTTML(TTML_AGENT_OVERLAP_FIXTURE, '', { includeInterludes: false });

        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Main', 'Next']);
        expect(lyrics.lines[0].backgroundVocal?.text).toBe('Harmony');
        expect(lyrics.lines[0].backgroundVocal?.agentId).toBe('v2');
        expect(lyrics.lines[0].backgroundVocal?.translation).toBe('和声翻译');
        expect(lyrics.lines[0].backgroundVocal?.startTime).toBe(2);
        expect(lyrics.lines[0].backgroundVocal?.endTime).toBe(6);
    });

    it('does not fold an overlapping TTML line from the same agent', () => {
        const fixture = TTML_AGENT_OVERLAP_FIXTURE.replace(
            'itunes:key="L2" ttm:agent="v2"',
            'itunes:key="L2" ttm:agent="v1"'
        );
        const lyrics = parseTTML(fixture, '', { includeInterludes: false });

        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Main', 'Harmony', 'Next']);
        expect(lyrics.lines.every(line => line.backgroundVocal === undefined)).toBe(true);
    });

    it('does not fold different-agent TTML lines that only touch at their boundary', () => {
        const fixture = TTML_AGENT_OVERLAP_FIXTURE.replace(
            'begin="00:02.000" end="00:06.000" itunes:key="L2"',
            'begin="00:05.000" end="00:06.000" itunes:key="L2"'
        ).replace(
            '<span begin="00:02.000" end="00:06.000">Harmony</span>',
            '<span begin="00:05.000" end="00:06.000">Harmony</span>'
        );
        const lyrics = parseTTML(fixture, '', { includeInterludes: false });

        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Main', 'Harmony', 'Next']);
        expect(lyrics.lines.every(line => line.backgroundVocal === undefined)).toBe(true);
    });

    it('keeps TTML lines written without itunes:key', () => {
        const fixture = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<tt xmlns="http://www.w3.org/ns/ttml">',
            '<body><div>',
            '<p begin="00:00:01.000" end="00:00:03.000"><span begin="00:00:01.000" end="00:00:02.000">Love</span> <span begin="00:00:02.000" end="00:00:03.000">Incident</span></p>',
            '<p begin="4.5s" end="6s">Line timed only</p>',
            '</div></body>',
            '</tt>',
        ].join('\n');
        const lyrics = parseTTML(fixture, '', { includeInterludes: false });

        expect(lyrics.lines.map(line => [line.startTime, line.fullText])).toEqual([
            [1, 'Love Incident'],
            [4.5, 'Line timed only'],
        ]);
    });

    it('gives unkeyed TTML lines keys that do not collide with existing ones', () => {
        const fixture = TTML_AGENT_OVERLAP_FIXTURE
            .replace(' itunes:key="L1"', '')
            .replace(' itunes:key="L3"', '');
        const lyrics = parseTTML(fixture, '', { includeInterludes: false });

        expect(lyrics.lines.map(line => line.fullText)).toEqual(['Main', 'Next']);
        expect(lyrics.lines[0].backgroundVocal?.text).toBe('Harmony');
        const ids = [lyrics.lines[0].id, lyrics.lines[1].id];
        expect(new Set([...ids, 'L2']).size).toBe(3);
    });

    it('dispatches formats through parseLyricsByFormat', () => {
        const lyrics = parseLyricsByFormat(
            'enhanced-lrc',
            '[00:00.000]<00:00.000>A<00:00.500>B<00:01.000>',
            ''
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].words.map(word => word.text)).toEqual(['A', 'B']);
    });

    it('dispatches qrc through parseLyricsByFormat', () => {
        const lyrics = parseLyricsByFormat(
            'qrc',
            '[1000,800](1000,250)你(1250,250)好',
            '[00:01.00]hello'
        );

        expect(lyrics.lines).toHaveLength(1);
        expect(lyrics.lines[0].fullText).toBe('你好');
        expect(lyrics.lines[0].translation).toBe('hello');
    });

    it('dispatches ttml through parseLyricsByFormat', () => {
        const lyrics = parseLyricsByFormat('ttml', TTML_ADVANCED_FIXTURE);

        expect(lyrics.lines[0].fullText).toBe('hurricane 風');
        expect(lyrics.lines[0].backgroundVocal?.text).toBe('echoes');
    });

    it('preserves parsing semantics for out-of-order LRC input after conditional sorting', () => {
        const lyrics = parseLRC(
            '[00:10.00]Second\n[00:04.00]First',
            '[00:10.10]Deuxieme\n[00:04.20]Premier'
        );

        expect(lyrics.lines).toHaveLength(3);
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('First');
        expect(lyrics.lines[1].translation).toBe('Premier');
        expect(lyrics.lines[2].fullText).toBe('Second');
        expect(lyrics.lines[2].translation).toBe('Deuxieme');
    });

    it('parses excerpted normal LRC lines from the Hello/How are you fixture', () => {
        const excerpt = [
            '[00:12.428]ハロ窓を開けて小さく呟いた',
            '[00:17.798]ハワユ誰もいない部屋で一人',
            '[00:22.266]モーニン朝が来たよ'
        ].join('\n');

        const lyrics = parseLRC(excerpt);

        expect(lyrics.lines).toHaveLength(4);
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('ハロ窓を開けて小さく呟いた');
        expect(lyrics.lines[2].fullText).toBe('ハワユ誰もいない部屋で一人');
        expect(lyrics.lines[3].fullText).toBe('モーニン朝が来たよ');
        expect(lyrics.lines[1].translation).toBeUndefined();
        expect(lyrics.lines[1].words.length).toBeGreaterThan(5);
        expectNonDecreasingWordTimes(lyrics.lines[1].words);
    });

    it('splits alternating bilingual line-level LRC before parsing through the shared pipeline', () => {
        const combinedExcerpt = [
            '[00:12.428]ハロ窓を開けて小さく呟いた',
            '[00:12.428]你好 打开窗户轻声说道',
            '[00:17.798]ハワユ誰もいない部屋で一人',
            '[00:17.798]你好吗 独自在空无一人的房间里',
            '[00:22.266]モーニン朝が来たよ',
            '[00:22.266]早上好 清晨来临'
        ].join('\n');

        const { main, trans } = splitCombinedTimeline(combinedExcerpt);
        const format = detectTimedLyricFormat(main);
        const lyrics = parseLyricsByFormat(format, main, trans);

        expect(format).toBe('lrc');
        expect(main).toContain('[00:12.428]ハロ窓を開けて小さく呟いた');
        expect(main).not.toContain('你好 打开窗户轻声说道');
        expect(trans).toContain('[00:12.428]你好 打开窗户轻声说道');
        expect(lyrics.lines).toHaveLength(4);
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('ハロ窓を開けて小さく呟いた');
        expect(lyrics.lines[1].translation).toBe('你好 打开窗户轻声说道');
        expect(lyrics.lines[2].fullText).toBe('ハワユ誰もいない部屋で一人');
        expect(lyrics.lines[2].translation).toBe('你好吗 独自在空无一人的房间里');
    });

    it('parses bracket-timed enhanced LRC excerpts from the Hello/How are you fixture', () => {
        const combinedExcerpt = [
            '[00:12.428]ハ[00:12.667]ロ[00:13.343]窓[00:13.548]を[00:13.747]開[00:14.073]け[00:14.449]て[00:15.019]小[00:15.426]さ[00:15.637]く[00:15.794]呟[00:16.024]い[00:16.500]た[00:16.986]',
            '[00:12.428]你好 打开窗户轻声说道[00:16.986]',
            '[00:17.798]ハ[00:17.981]ワ[00:18.171]ユ[00:18.380]誰[00:18.528]も[00:18.801]い[00:19.060]な[00:19.463]い[00:20.056]部[00:20.282]屋[00:20.541]で[00:20.800]一[00:21.171]人[00:21.847]',
            '[00:17.798]你好吗 独自在空无一人的房间里[00:21.847]'
        ].join('\n');

        const { main, trans } = splitCombinedTimeline(combinedExcerpt);
        const format = detectTimedLyricFormat(main);
        const lyrics = parseLyricsByFormat(format, main, trans);

        expect(format).toBe('enhanced-lrc');
        expect(lyrics.lines).toHaveLength(3);
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('ハロ窓を開けて小さく呟いた');
        expect(lyrics.lines[1].translation).toBe('你好 打开窗户轻声说道');
        expect(lyrics.lines[1].words.slice(0, 4).map(word => word.text)).toEqual(['ハ', 'ロ', '窓', 'を']);
        expect(lyrics.lines[1].words[0].startTime).toBe(12.428);
        expect(lyrics.lines[1].words[0].endTime).toBe(12.667);
    });

    it('parses angle-timed enhanced LRC excerpts from the Hello/How are you fixture', () => {
        const combinedExcerpt = [
            '[00:12.428]<00:12.428>ハ<00:12.667>ロ<00:13.343>窓<00:13.548>を<00:13.747>開<00:14.073>け<00:14.449>て<00:15.019>小<00:15.426>さ<00:15.637>く<00:15.794>呟<00:16.024>い<00:16.500>た<00:16.986>',
            '[00:12.428]<00:12.428>你好 打开窗户轻声说道<00:16.986>',
            '[00:17.798]<00:17.798>ハ<00:17.981>ワ<00:18.171>ユ<00:18.380>誰<00:18.528>も<00:18.801>い<00:19.060>な<00:19.463>い<00:20.056>部<00:20.282>屋<00:20.541>で<00:20.800>一<00:21.171>人<00:21.847>',
            '[00:17.798]<00:17.798>你好吗 独自在空无一人的房间里<00:21.847>'
        ].join('\n');

        const { main, trans } = splitCombinedTimeline(combinedExcerpt);
        const format = detectTimedLyricFormat(main);
        const lyrics = parseLyricsByFormat(format, main, trans);

        expect(format).toBe('enhanced-lrc');
        expect(lyrics.lines).toHaveLength(3);
        expect(lyrics.title).toBeUndefined();
        expect(lyrics.lines[0].fullText).toBe('......');
        expect(lyrics.lines[1].fullText).toBe('ハロ窓を開けて小さく呟いた');
        expect(lyrics.lines[1].translation).toBe('你好 打开窗户轻声说道');
        expect(lyrics.lines[1].words.slice(0, 4).map(word => word.text)).toEqual(['ハ', 'ロ', '窓', 'を']);
        expect(lyrics.lines[1].words[2].startTime).toBe(13.343);
        expect(lyrics.lines[1].words[2].endTime).toBe(13.548);
    });

    it('parses KRC with relative word timings and embedded translation', () => {
        const krcStr = [
            '[1000,1200]<0,300,0>H<300,300,0>e<600,600,0>llo',
            '[3000,1000]<0,500,0>Wo<500,500,0>rld',
            '[language:eyJjb250ZW50IjpbeyJseXJpY0NvbnRlbnQiOltbIkhlbGxvIl0sWyJXb3JsZCJdXSwidHlwZSI6MX1dfQ==]'
        ].join('\n');

        const lyrics = parseLyricsByFormat('krc', krcStr);

        expect(lyrics.lines).toHaveLength(2);
        expect(lyrics.lines[0].startTime).toBe(1.0);
        expect(lyrics.lines[0].endTime).toBe(2.2);
        expect(lyrics.lines[0].fullText).toBe('Hello');
        expect(lyrics.lines[0].translation).toBe('Hello');
        expect(lyrics.lines[0].words).toHaveLength(3);
        expect(lyrics.lines[0].words[0].text).toBe('H');
        expect(lyrics.lines[0].words[0].startTime).toBe(1.0);
        expect(lyrics.lines[0].words[0].endTime).toBe(1.3);
        expect(lyrics.lines[0].words[2].text).toBe('llo');
        expect(lyrics.lines[0].words[2].startTime).toBe(1.6);
        expect(lyrics.lines[0].words[2].endTime).toBe(2.2);

        expect(lyrics.lines[1].startTime).toBe(3.0);
        expect(lyrics.lines[1].endTime).toBe(4.0);
        expect(lyrics.lines[1].fullText).toBe('World');
        expect(lyrics.lines[1].translation).toBe('World');
    });
});

describe('parseEnhancedLRC line ends', () => {
    const endsOf = (text: string) => parseEnhancedLRC(text, '', { includeInterludes: false }).lines.map(line => line.endTime);

    it('ends a line without an end tag before a long gap, and at the next line otherwise', () => {
        const [beforeGap, beforeNext] = endsOf('[00:01.00]<00:01.00>Hello <00:01.40>there\n[00:31.00]<00:31.00>How <00:31.30>are\n[00:34.00]<00:34.00>you <00:34.30>now');
        expect(beforeGap).toBeCloseTo(8.5);
        expect(beforeNext).toBe(34);
    });

    it('never ends a word-timed line before the same line without word times', () => {
        const next = '\n[00:31.00]<00:31.00>走 <00:31.30>吧';
        const [wordTimed] = endsOf(`[00:01.00]<00:01.00>我<00:01.25>们<00:01.50>一<00:01.75>起<00:02.00>走<00:02.25>过${next}`);
        const [plain] = endsOf(`[00:01.00]我们一起走过${next}`);
        expect(plain).toBe(6);
        expect(wordTimed).toBe(plain);
    });

    it('holds a last word which starts late', () => {
        const [end] = endsOf('[00:01.00]<00:01.00>Oh <00:12.00>yes\n[00:31.00]<00:31.00>How <00:31.30>are');
        expect(end).toBeCloseTo(15.5);
    });

    it('keeps the end tag of a line before a long gap', () => {
        expect(endsOf('[00:01.00]<00:01.00>Hello <00:01.40>there<00:12.00>\n[00:31.00]<00:31.00>How <00:31.30>are')[0]).toBe(12);
    });
});

describe('findTranslationsForSortedStartTimes', () => {
    const entries = (...pairs: Array<[number, string]>) => pairs.map(([startTime, text]) => ({ startTime, text }));

    it('does not lend a translation to a nearby line that has none', () => {
        expect(findTranslationsForSortedStartTimes([20, 20.6], entries([20, '戊']))).toEqual(['戊', undefined]);
    });

    it('gives each of two lines starting together its own translation', () => {
        expect(findTranslationsForSortedStartTimes([10, 10], entries([10, '甲乙'], [10.01, '丙丁']))).toEqual(['甲乙', '丙丁']);
        expect(findTranslationsForSortedStartTimes([10, 10], entries([10, '甲乙'], [10, '丙丁']))).toEqual(['甲乙', '丙丁']);
    });

    it('lets the closest line claim an offset translation first', () => {
        // The entry is 0.1s off its own line but only 0.4s off the line before; the old lookup
        // handed it to both.
        expect(findTranslationsForSortedStartTimes([10, 10.5], entries([10.4, 'late']))).toEqual([undefined, 'late']);
    });

    it('still pairs a consistently offset translation track within one second', () => {
        expect(findTranslationsForSortedStartTimes([1, 5, 9], entries([1.3, 'a'], [5.3, 'b'], [9.3, 'c']))).toEqual(['a', 'b', 'c']);
        expect(findTranslationsForSortedStartTimes([1], entries([2, 'too far']))).toEqual([undefined]);
    });

    it('keeps a plain LRC with a line after a translated one clean on import', () => {
        const { main, trans } = splitCombinedTimeline('[00:20.00]Hello\n[00:20.00]戊\n[00:20.60]Yeah');
        const lyrics = parseLRC(main, trans);
        expect(lyrics.lines.filter(line => line.fullText !== '......').map(line => [line.fullText, line.translation]))
            .toEqual([['Hello', '戊'], ['Yeah', undefined]]);
    });
});
