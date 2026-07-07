/**
 * XMTP binding envelope — the signed value published into an account's
 * OxideAccount KV slot (`XMTP_KV_KEY`) so a sender can resolve a recipient's
 * XMTP address forward from their tag.
 *
 * Layout (packed, fixed 86 bytes):
 *   version      1 byte    (currently 1)
 *   xmtpAddress  20 bytes
 *   sig          65 bytes  EIP-191 personal_sign, r‖s‖v
 *
 * `sig` is produced by the XMTP EOA over
 *   OBSIDION_XMTP_BINDING:<version>:<chainId>:<account>
 * (account lowercased). A reader recovers the signer and accepts the binding
 * ONLY if it equals the packed `xmtpAddress` — proving the holder of that XMTP
 * key authorized binding it to THIS account on THIS chain. That defeats an
 * account publishing a foreign inbox to misdirect notifications, and both
 * cross-account and cross-chain replay, since the signed message names the
 * account and the chain. The signature is used only for recovery, so there is
 * no malleability concern.
 */
import { getAddress, hashMessage, recoverAddress, type Address, type Hex } from "viem"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { signEip191, type XmtpSignerMaterial } from "./xmtpCrypto.js"

/** Current envelope version. */
export const XMTP_BINDING_VERSION = 1
/** Fixed packed size: version(1) + address(20) + sig(65). */
export const XMTP_BINDING_ENVELOPE_LENGTH = 86
const BINDING_DOMAIN = "OBSIDION_XMTP_BINDING"

export interface XmtpBindingContext {
  /** The L1 OxideAccount address the binding is published under. */
  account: Address
  /** The L1 chain id the account lives on. */
  chainId: number
}

function bindingMessage(version: number, { account, chainId }: XmtpBindingContext): string {
  return `${BINDING_DOMAIN}:${version}:${chainId}:${account.toLowerCase()}`
}

export interface BuildXmtpBindingArgs extends XmtpBindingContext {
  /** The account's derived XMTP signer material (`deriveXmtpSigner`). */
  xmtpMaterial: XmtpSignerMaterial
}

/**
 * Build the packed, signed binding envelope for publication under `XMTP_KV_KEY`.
 * Pure and synchronous — no XMTP client, only the derived signer material.
 */
export function buildXmtpBinding({ xmtpMaterial, account, chainId }: BuildXmtpBindingArgs): Hex {
  const message = bindingMessage(XMTP_BINDING_VERSION, { account, chainId })
  const sig = signEip191(xmtpMaterial.privateKey, message)

  const packed = new Uint8Array(XMTP_BINDING_ENVELOPE_LENGTH)
  packed[0] = XMTP_BINDING_VERSION
  packed.set(hexToBytes(xmtpMaterial.address.slice(2)), 1)
  packed.set(hexToBytes(sig.slice(2)), 21)
  return `0x${bytesToHex(packed)}`
}

/**
 * Decode + verify a binding envelope read from an account's KV slot. Returns the
 * bound XMTP address ONLY if the signature recovers to it over the message
 * naming `ctx.account` and `ctx.chainId`. Returns null on any malformed input,
 * version mismatch, or signature mismatch — NEVER throws (callers treat a bad
 * binding as "no reachable address", not an error).
 */
export async function verifyXmtpBinding(
  value: Hex,
  ctx: XmtpBindingContext,
): Promise<{ xmtpAddress: Address } | null> {
  let bytes: Uint8Array
  try {
    if (typeof value !== "string" || !value.startsWith("0x")) return null
    bytes = hexToBytes(value.slice(2))
  } catch {
    return null
  }
  if (bytes.length !== XMTP_BINDING_ENVELOPE_LENGTH) return null
  if (bytes[0] !== XMTP_BINDING_VERSION) return null

  let xmtpAddress: Address
  let signature: Hex
  try {
    xmtpAddress = getAddress(`0x${bytesToHex(bytes.slice(1, 21))}`)
    signature = `0x${bytesToHex(bytes.slice(21, 86))}`
  } catch {
    return null
  }

  let recovered: Address
  try {
    recovered = await recoverAddress({
      hash: hashMessage(bindingMessage(XMTP_BINDING_VERSION, ctx)),
      signature,
    })
  } catch {
    return null
  }
  return recovered.toLowerCase() === xmtpAddress.toLowerCase() ? { xmtpAddress } : null
}
