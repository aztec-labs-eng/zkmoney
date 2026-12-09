/** The sign an amount field shows before the figure, and never passes on. */
export const SIGN = "$"

/** What the field shows for a value: the sign before a figure, and nothing for none. */
export function withSign(value: string): string {
  return value && SIGN + value
}

/** The value behind what the field shows: the text without the sign the field put before it. */
export function withoutSign(text: string): string {
  return text.startsWith(SIGN) ? text.slice(SIGN.length) : text
}
