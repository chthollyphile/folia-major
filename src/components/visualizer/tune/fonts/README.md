# Fonts

`fusion-pixel-10px.fpx` — glyph bitmaps from **Fusion Pixel Font 10px (proportional, zh_Hans)**,
release 2026.11.10, https://github.com/TakWolf/fusion-pixel-font, licensed under the SIL Open
Font License 1.1 (it merges Ark Pixel, Galmuri and BoutiqueBitmap9x9, also OFL; see `public/licenses/tune/`).

Converted from the BDF with a small script into a compact blob read by
`../lyrics.ts` (subset: Latin, punctuation, symbols, kana, common CJK,
Hangul, full-width forms). Layout, little endian: `b"FPX1"`, `u8 rows`, `u8 baseline`,
`u16 0`, `u32 n`, then `n × u32` sorted code points, `n × u8` advances, `n × rows × u16` row
bitmaps (bit 15 = leftmost pixel). The glyph bitmaps are unchanged, but a converted subset is a Modified
Version under the OFL: it ships under the same license and the app credits it as based on Fusion Pixel Font.

The blob is 777 KB (about 190 KB gzipped): 11,172 Hangul syllables, about 10,700 CJK ideographs, about
1,700 other glyphs. It is a separate asset (`../runtime.ts` imports it with `?url`), read once when Tune
first draws, not inlined into the JavaScript. It keeps every Hangul syllable on purpose: a subset to the
common ones would turn rarer syllables in lyrics into boxes.
