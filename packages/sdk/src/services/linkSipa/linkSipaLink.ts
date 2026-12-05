/**
 * A link SIPA link: the URL fragment that carries a link's key and the two values its L1 address
 * commits to beside it. Whoever holds the fragment can claim the link.
 */
import type { Address, Hex } from "viem"
import { getAddress, hexToBytes, toHex } from "viem"
import { privateKeyToAddress } from "viem/accounts"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import {
  linkSipaTransferClaim,
  predictLinkSipaAddressLocally,
  signLinkSipaClaim,
  type LinkSipaArgs,
} from "@obsidion/l1-contracts/link_sipa.js"
import { buildLinkSipaClaimOperation } from "@obsidion/l1-contracts/link_sipa_operation.js"
import { base64UrlToBytes, bytesToBase64Url } from "../paylink/link/linkLocator.js"

export interface LinkSipaLink {
  /** The link's private key. It signs where the balance goes. */
  key: Hex
  funder: Address
  /** Unix seconds. */
  expiry: bigint
}

// Bump to change the layout: version ‖ key ‖ funder ‖ expiry, big-endian.
const LINK_VERSION = 1
const KEY_BYTES = 32
const FUNDER_BYTES = 20
const EXPIRY_BYTES = 8
const LINK_BYTES = 1 + KEY_BYTES + FUNDER_BYTES + EXPIRY_BYTES

export function encodeLinkSipaLink(link: LinkSipaLink): string {
  const bytes = new Uint8Array(LINK_BYTES)
  bytes[0] = LINK_VERSION
  bytes.set(hexToBytes(link.key), 1)
  bytes.set(hexToBytes(link.funder), 1 + KEY_BYTES)
  new DataView(bytes.buffer).setBigUint64(1 + KEY_BYTES + FUNDER_BYTES, link.expiry)
  return bytesToBase64Url(bytes)
}

/** The link a fragment carries, or undefined for any other fragment. */
export function decodeLinkSipaLink(fragment: string): LinkSipaLink | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(fragment)) return undefined
  const bytes = base64UrlToBytes(fragment)
  if (bytes.length !== LINK_BYTES || bytes[0] !== LINK_VERSION) return undefined
  const funder = 1 + KEY_BYTES
  const expiry = funder + FUNDER_BYTES
  return {
    key: toHex(bytes.subarray(1, funder)),
    funder: getAddress(toHex(bytes.subarray(funder, expiry))),
    expiry: new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(expiry),
  }
}

/** The values the link's L1 address commits to. */
export function linkSipaArgsOf(link: LinkSipaLink): LinkSipaArgs {
  return { linkKey: privateKeyToAddress(link.key), funder: link.funder, expiry: link.expiry }
}

/** The link's L1 address under `factory`. */
export function linkSipaAddressOf(factory: Address, link: LinkSipaLink): Address {
  return predictLinkSipaAddressLocally(factory, linkSipaArgsOf(link))
}

/**
 * The L1 operation that sends the link's whole balance of `token` to `target`, signed by the
 * link's key with no relayer tip. A relayer runs it once it is broadcast on L2.
 */
export async function linkSipaTransferOperation(args: {
  factory: Address
  chainId: bigint
  link: LinkSipaLink
  token: Address
  target: Address
}): Promise<BroadcastL1Operation> {
  const linkArgs = linkSipaArgsOf(args.link)
  const claim = linkSipaTransferClaim(args.token, args.target, 0n)
  const address = predictLinkSipaAddressLocally(args.factory, linkArgs)
  const signature = await signLinkSipaClaim(args.link.key, address, args.chainId, claim)
  return buildLinkSipaClaimOperation(args.factory, linkArgs, claim, signature)
}
