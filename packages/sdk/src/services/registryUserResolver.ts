/**
 * Registry User-record read — the forward-resolution primitive behind
 * send-to-tag. Composes the Registry's two reads: `readUserAddress`
 * (nameHash → account address) then `getUser` (account address → User
 * struct), returning the recipient's on-chain record or `null` when the name
 * is unregistered.
 *
 * Lives in sdk because these are contract reads; front-core never originates a
 * contract call — it composes this primitive with the wire-nameHash builder in
 * `RegistryTagResolver`.
 */

import type { Address, Hex, PublicClient } from "viem"
import { getUser, readUserAddress, type K1PointArg } from "@oxide/l1-contracts"

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

export interface RegistryUserRecord {
  /**
   * The recipient's L1 OxideAccount address (resolved from `nameHash`). This is
   * the KV-store host — the forward XMTP read (`readXmtpBinding`) hangs off it.
   */
  account: Address
  /** The recipient's Aztec L2 account address (32-byte field element as hex). */
  l2Address: Hex
  /**
   * The recipient's secp256k1 SIPA deposit key (`K1Point`, x‖y serialization)
   * used to derive stealth deposit addresses. This is NOT the legacy Aztec
   * `masterTaggingPublicKey` — different key, different curve (secp256k1 vs
   * Grumpkin), different serialization. The old field name must never be reused
   * for this value.
   */
  sipaStealthPublicKey: K1PointArg
  /** Rollup the record is scoped to; a mismatch means the recipient is stale. */
  rollupVersion: bigint
  resolver: Address
}

/**
 * Read the Registry User record for `nameHash`. Returns `null` ONLY when the
 * name is unregistered (`userByNameHash` reads the zero address); any RPC /
 * transport failure propagates as a throw. The forward-resolution contract
 * treats null as a permanent absence and a throw as a retryable transport
 * error, so the two must never be conflated.
 */
export async function readUserByNameHash(
  publicClient: PublicClient,
  registry: Address,
  nameHash: Hex,
): Promise<RegistryUserRecord | null> {
  const account = await readUserAddress(publicClient, registry, nameHash)
  if (account.toLowerCase() === ZERO_ADDRESS) return null
  const user = await getUser(publicClient, registry, account)
  return {
    account,
    l2Address: user.l2Address,
    sipaStealthPublicKey: user.stealthPublicKey,
    rollupVersion: user.rollupVersion,
    resolver: user.resolver,
  }
}
