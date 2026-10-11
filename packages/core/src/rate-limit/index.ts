// Who a rate limiter charges for a client address. One host or home holds at least an IPv6 /64, so
// charging each IPv6 address separately lets one client reset its budget by switching address.

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const IPV4_TAIL = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/
const HEXTET = /^[0-9a-f]{1,4}$/

function ipv4Octets(text: string): number[] | null {
  const match = IPV4.exec(text)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  return octets.every((octet) => octet <= 255) ? octets : null
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
function ipv6Groups(text: string): number[] | null {
  let hex = text.toLowerCase()
  const tail = IPV4_TAIL.exec(hex)
  if (tail) {
    const octets = ipv4Octets(tail[2]!)
    if (!octets) return null
    const [a, b, c, d] = octets as [number, number, number, number]
    hex = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = hex.split("::")
  if (halves.length > 2) return null
  const split = (part: string): string[] => (part === "" ? [] : part.split(":"))
  const head = split(halves[0]!)
  const rest = halves.length === 2 ? split(halves[1]!) : []
  const missing = 8 - head.length - rest.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null
  const groups = [...head, ...Array<string>(missing).fill("0"), ...rest]
  return groups.every((group) => HEXTET.test(group))
    ? groups.map((group) => parseInt(group, 16))
    : null
}

/**
 * The rate-limit subject for a client address: IPv4 (including IPv4-mapped IPv6) as dotted quad,
 * IPv6 as its /64. Anything unparseable comes back unchanged, so it is still charged on its own.
 */
export function rateLimitSubject(address: string): string {
  let text = address.trim()
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1)
  const zone = text.indexOf("%")
  if (zone !== -1) text = text.slice(0, zone)

  const v4 = ipv4Octets(text)
  if (v4) return v4.join(".")

  const groups = text.includes(":") ? ipv6Groups(text) : null
  if (!groups) return address
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [high, low] = [groups[6]!, groups[7]!]
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".")
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`
}
