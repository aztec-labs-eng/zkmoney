import {
  type Address,
  type PublicClient,
  decodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddress,
  namehash,
  stringToBytes,
  toHex,
  zeroAddress,
  type Hex,
} from "viem"

/**
 * Destination resolution. A deposit address is single-use: resolve right before sending, never
 * cache, never show one the user could copy and reuse (see docs/bridge/sipa-deposits.md).
 *
 * The read is the standard ENSIP-10 wildcard call, `resolve(dnsEncodedName, addr(node))`. The
 * zk.money Resolver reverts with EIP-3668 `OffchainLookup`; viem's `readContract` performs the
 * gateway round trip and the `resolveWithProof` callback on its own, so the proof check runs on
 * chain and this page trusts nothing the gateway says.
 */

export const DEFAULT_ENS_DOMAIN = "zk.money"

export type Destination =
  | { kind: "address"; address: Address }
  | { kind: "tag"; tag: string; name: string }

/**
 * Classifies the typed destination. A 0x address is taken as is. Anything else is a tag:
 * lowercase, a leading `@` and a trailing `.<domain>` dropped, then composed under `domain`.
 */
export function parseDestination(input: string, domain = DEFAULT_ENS_DOMAIN): Destination | null {
  const raw = input.trim()
  if (raw === "") return null
  if (raw.startsWith("0x")) {
    return isAddress(raw) ? { kind: "address", address: getAddress(raw) } : null
  }
  let tag = raw.toLowerCase().replace(/^@/, "")
  const suffix = `.${domain.toLowerCase()}`
  if (tag.endsWith(suffix)) tag = tag.slice(0, -suffix.length)
  if (!/^[a-z0-9](?:[a-z0-9-]{0,62})$/.test(tag)) return null
  return { kind: "tag", tag, name: `${tag}.${domain}` }
}

/** DNS wire format for a name: `[len][label]…[0]`, as ENSIP-10 `resolve` expects. */
export function dnsEncode(name: string): Hex {
  const labels = name.split(".").filter((l) => l.length > 0)
  const parts: number[] = []
  for (const label of labels) {
    const bytes = stringToBytes(label)
    if (bytes.length > 255) throw new Error(`label too long: ${label}`)
    parts.push(bytes.length, ...bytes)
  }
  parts.push(0)
  return toHex(new Uint8Array(parts))
}

const resolverAbi = [
  {
    type: "function",
    name: "resolve",
    stateMutability: "view",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    outputs: [{ type: "bytes" }],
  },
] as const

const addrAbi = [
  {
    type: "function",
    name: "addr",
    stateMutability: "view",
    inputs: [{ name: "node", type: "bytes32" }],
    outputs: [{ type: "address" }],
  },
] as const

/** The `addr(node)` calldata `resolve` wraps. */
export function addrCalldata(name: string): Hex {
  return encodeFunctionData({ abi: addrAbi, functionName: "addr", args: [namehash(name)] })
}

/**
 * Resolver reverts worth a sentence of their own. Selectors of the Resolver's custom errors (the
 * oxide `Errors` library), matched on the revert signature so an unregistered tag reads as such.
 */
const RESOLVER_REVERTS: Record<string, string> = {
  "0x9a66e130": "No zk.money account has this tag.", // Resolver__UserNotFound()
}

export function explainResolverError(e: unknown, name: string): Error {
  const err = e as { cause?: { signature?: string }; shortMessage?: string; message?: string }
  const sig = err.cause?.signature
  if (sig && RESOLVER_REVERTS[sig]) return new Error(RESOLVER_REVERTS[sig])
  return new Error(`Could not resolve ${name}: ${err.shortMessage ?? err.message ?? String(e)}`)
}

/** Resolves `name` to a fresh deposit address. Throws on the zero address. */
export async function resolveDepositAddress(
  client: PublicClient,
  resolver: Address,
  name: string,
): Promise<Address> {
  let result: Hex
  try {
    result = await client.readContract({
      address: resolver,
      abi: resolverAbi,
      functionName: "resolve",
      args: [dnsEncode(name), addrCalldata(name)],
    })
  } catch (e) {
    throw explainResolverError(e, name)
  }
  const [address] = decodeAbiParameters([{ type: "address" }], result)
  if (address.toLowerCase() === zeroAddress) {
    throw new Error(`No deposit address for ${name}. Check the tag.`)
  }
  return getAddress(address)
}
