// Standalone keyword selection, UTF-16 ranges and per-word foreground colors.
export type Hex = `#${string}`;
export interface Span {
  word: string;
  /** Inclusive UTF-16 index in the original text. */
  start: number;
  /** Exclusive UTF-16 index in the original text. */
  end: number;
}
export interface TextOptions {
  phrases?: boolean;
  /** Ordered source spans. Omit to use the built-in tokenizer. */
  tokens?: readonly Readonly<Span>[];
}
export interface Selection {
  threshold?: number;
  /** 0 means uncapped. */
  limit?: number;
}
export interface Style {
  /** Changes only the single foreground color. */
  background?: Hex;
  lightBackground?: Hex;
  darkBackground?: Hex;
  /** Default 4.5. Valid from 1 through 4.5. */
  minContrast?: number;
  /** Optional position-specific colors. Unique word colors remain stable. */
  contextual?: boolean;
  /** Separate similar final swatches without changing raw colors. Defaults to false. */
  separateColors?: boolean;
}
export interface Ranked {
  word: string;
  score: number;
}
export interface Tint {
  word: string;
  color: Hex;
  rawLight: Hex;
  rawDark: Hex;
  light: Hex;
  dark: Hex;
}
export type Keyword = Ranked & Tint;
export type Occurrence = Keyword & Span;
export type WordColor = Pick<Tint, 'word' | 'color'>;
export interface Answer {
  keywords: Keyword[];
  occurrences: Occurrence[];
  wordColors: { light: WordColor[]; dark: WordColor[] };
}
export interface Prepared {
  (options?: Selection & Style): Answer;
  rank(): Ranked[];
  keywords(options?: Selection): Ranked[];
}
export const model: Readonly<{
  name: 'Malvi-Nano-6';
  rank: string;
  rankSeed: number;
  proposalSeed: number;
  columns: number;
  dim: number;
  semantic: 'chars' | 'word' | 'joint';
  neighbors: number;
  relative: boolean;
  structure: boolean;
  half: boolean;
  tintStep: number;
  cueMode: string;
  nullBias: number;
  blend: number;
  color: string;
  colorSeed: number;
  localSeed: number;
  context: string;
  bits: number;
  trim: number;
  entries: number;
  threshold: number;
  limit: number;
}>;
export function backend(): 'js' | 'simd';
export function segment(text: string): Span[];
export function prepare(text: string, options?: TextOptions): Prepared;
export function keywords(text: string, options?: TextOptions & Selection): Ranked[];
export function analyze(text: string, options?: TextOptions & Selection & Style): Answer;
export function colorize(words: readonly string[], options?: Style): Tint[];
export default analyze;
