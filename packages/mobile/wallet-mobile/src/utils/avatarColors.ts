/**
 * Deterministic two-colour gradient pair derived from a contact tag. Same tag
 * always maps to the same gradient on any device, so contacts have a stable
 * visual identity across surfaces (chat bubbles, amount cards, headers).
 */

const PALETTE: ReadonlyArray<readonly [string, string]> = [
  ["#A000FF", "#FE708B"], // purple → coral
  ["#A000FF", "#0099FF"], // purple → cyan
  ["#0099FF", "#56E79D"], // cyan → mint
  ["#FF7A00", "#FE708B"], // orange → coral
  ["#EED04E", "#FF7A00"], // gold → orange
  ["#56E79D", "#0099FF"], // mint → cyan
  ["#FE708B", "#A000FF"], // coral → purple
  ["#9907FF", "#2E6DFE"], // deep purple → deep blue
]

function hashString(input: string): number {
  let h = 0
  for (let i = 0; i < input.length; i++) {
    h = (h << 5) - h + input.charCodeAt(i)
    h |= 0
  }
  return Math.abs(h)
}

/** Returns a two-hex-string gradient for the given tag. */
export function avatarColorsForTag(tag: string): [string, string] {
  const idx = hashString(tag.toLowerCase()) % PALETTE.length
  const pair = PALETTE[idx]
  return [pair[0], pair[1]]
}
