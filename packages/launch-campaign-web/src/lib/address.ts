/** A truncated address split into the parts the UI styles differently. */
export interface TruncatedAddress {
  /** The "0x" prefix, rendered at lower contrast. */
  prefix: string
  /** Leading characters after the prefix, rendered at higher weight. */
  leadHighlight: string
  /** The rest of the leading run, rendered at normal contrast. */
  lead: string
  /** Trailing run before the final highlighted characters. */
  tail: string
  /** Final characters, rendered at higher weight. */
  tailHighlight: string
}

const LEAD_LENGTH = 9
const TAIL_LENGTH = 9
/** The spec prose says 4 highlighted characters; its worked example bolds 5. The frames win. */
const HIGHLIGHT = 5

/**
 * Splits an address for display as `0x` **4a888** `F23d7D...0E3d` **a6A9f** — ellipsis with no
 * brackets, de-emphasised prefix, highlighted first characters after it. Returns null for
 * anything too short to truncate, which the caller shows verbatim.
 */
export function truncateAddress(address: string): TruncatedAddress | null {
  const value = address.trim()
  if (!value.toLowerCase().startsWith("0x")) return null
  const body = value.slice(2)
  if (body.length <= LEAD_LENGTH + TAIL_LENGTH) return null
  return {
    prefix: value.slice(0, 2),
    leadHighlight: body.slice(0, HIGHLIGHT),
    lead: body.slice(HIGHLIGHT, LEAD_LENGTH),
    tail: body.slice(body.length - TAIL_LENGTH, body.length - HIGHLIGHT),
    tailHighlight: body.slice(body.length - HIGHLIGHT),
  }
}

/** Whether `value` looks like a complete EVM address, i.e. is worth looking up. */
export function isAddressLike(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim())
}
