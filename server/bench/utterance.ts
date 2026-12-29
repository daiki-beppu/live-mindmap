import type { Word } from "../src/core/index.ts";

export type Token = readonly [surface: string, romaji: string];
export type Utterance = { readonly text: string; readonly words: readonly Word[] };

export const utterance = (...tokens: Token[]): Utterance => {
  let location = 0;
  const words = tokens.map(([surface, romaji]) => {
    const word = { surface, romaji, location, length: surface.length };
    location += surface.length;
    return word;
  });
  return { text: tokens.map(([surface]) => surface).join(""), words };
};
