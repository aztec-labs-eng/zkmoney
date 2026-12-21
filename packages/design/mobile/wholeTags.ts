/** Holds a hyphen to the letter after it: U+2060, the word joiner, which shows nothing. */
const JOIN = "\u2060"

/**
 * Text whose @tags never break across lines: a line that runs out breaks before a tag, so
 * "Request from @cleo-park" wraps as "Request from" and "@cleo-park", never after "@cleo-".
 */
export function keepTagsWhole(text: string): string {
  return text.replace(/@[\w-]+/g, (tag) => tag.replaceAll("-", "-" + JOIN))
}
