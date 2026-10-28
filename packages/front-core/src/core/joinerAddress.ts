/**
 * The L2 account address a member states when accepting an invite. Only the joiner can state it
 * authoritatively, so the creator seats this instead of resolving the address itself — a stale
 * contact entry would otherwise seat a member under an address they do not control, and their own
 * device's roster lookup would then fail.
 *
 * Peer-supplied, so it is validated before it is stored. A malformed value drops on its own and the
 * join still lands; consumers fall back to tag resolution when the field is absent.
 */
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

const ADDRESS_HEX = /^0x[0-9a-fA-F]{64}$/

/** Canonical lowercase form, or `undefined` when the value is not an Aztec address. Never throws. */
export function sanitizeJoinerAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || !ADDRESS_HEX.test(value)) return undefined
  try {
    return AztecAddress.fromStringUnsafe(value).toString()
  } catch {
    return undefined
  }
}
