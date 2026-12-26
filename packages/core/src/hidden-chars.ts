// The one list of characters that show nothing on screen, so they could hide text from the user or
// smuggle instructions to an agent. Tasks refuse them; text passed between agents has them removed,
// and the web page shows them as a mark. No imports here, so the page can use this file too.

// One match is one hidden character:
// - \p{C}: control and format characters, tag characters, private use, unassigned, noncharacters
//   and lone surrogates
// - \p{Zl} \p{Zp}: the line and paragraph separators
// - \p{Default_Ignorable_Code_Point}: variation selectors, Hangul fillers, the grapheme joiner,
//   invisible operators and others that a screen is told not to draw
// - U+2800 (blank Braille) and U+1D159 (empty music note): "letters" that look like nothing
// The lookaheads in front let through what people do see:
// - one emoji style selector (U+FE0E or U+FE0F) right after a character that can be an emoji. Digits,
//   # and * count only in a keycap: elsewhere the selector could split a secret past the filter.
// - the Arabic, Syriac and Kaithi number signs, which are "format" characters that are drawn
// A joined emoji needs U+200D, which stays hidden: it was refused before this list too.
// Every part looks at a fixed number of characters, so matching is linear.
const HIDDEN =
  /(?!(?<=(?![#*0-9])\p{Emoji})[\uFE0E\uFE0F])(?!(?<=[#*0-9])[\uFE0E\uFE0F]\u20E3)(?![\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/gu;

// `keep` names the hidden characters that are wanted here, such as line breaks and tabs.
export function replaceHidden(text: string, keep: string, show: (ch: string) => string): string {
  return text.replace(HIDDEN, (ch) => (keep.includes(ch) ? ch : show(ch)));
}

export const removeHidden = (text: string, keep: string) => replaceHidden(text, keep, () => "");
