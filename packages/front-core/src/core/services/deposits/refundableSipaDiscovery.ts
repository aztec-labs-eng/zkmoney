/** Reconstruct SIPA identities from broadcaster notes within the same rollup/deployment version. */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { EthAddress } from "@aztec/foundation/eth-address"
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

import { deriveRecoveryCommitment } from "@obsidion/sdk"
import type { Address, Hex } from "viem"

import { computeSIPAAddress, computeStealthRecipientHash } from "./sipa"
import type { RefundableSipaNote, RefundableSipaSource } from "./refundableDeposits"

/**
 * This helper is intentionally intra-rollup: the notes, tuple, deposit implementation and address
 * formula must all belong to the same deployed version.
 *
 * The implementation comes from the tuple and nowhere else. `SIPAFactory.implementationFor`
 * is keyed by rollup version, and several generations share one version, so it names the newest
 * generation's implementation rather than the one a retired generation's addresses commit to —
 * reading it here would derive an address no deposit was ever sent to. A tuple that publishes no
 * implementation predates the version-scoped scheme, so its SIPAs have a different address preimage
 * and are not derivable by this formula either: fail loudly rather than report zero balances.
 */
export async function deriveRefundableSipaSources(args: {
  notes: readonly RefundableSipaNote[]
  recipientL2Address: string
  /** The user's L1 OxideAccount — every SIPA's recovery commitment binds to it. */
  oxideAccount: Address
  tuple: OxideEnvTuple
}): Promise<RefundableSipaSource[]> {
  const { sipaFactory, rollupVersion, depositSIPAImplementation } = args.tuple
  if (!sipaFactory || !/^\d+$/.test(rollupVersion)) {
    throw new Error("oxide tuple lacks sipaFactory / numeric rollupVersion")
  }
  if (!depositSIPAImplementation || isAllZeroHex(depositSIPAImplementation)) {
    throw new Error(
      `oxide tuple for portal ${args.tuple.portal} publishes no depositSIPAImplementation — its ` +
        "SIPA addresses cannot be derived, and the factory's version pointer names another " +
        "generation's implementation",
    )
  }

  const recipient = AztecAddress.fromStringUnsafe(args.recipientL2Address)
  const implementation = EthAddress.fromString(depositSIPAImplementation)
  const seen = new Set<string>()
  const out: RefundableSipaSource[] = []
  for (const note of args.notes) {
    const secret = Fr.fromString(note.messageSecret)
    const secretKey = secret.toString().toLowerCase()
    if (seen.has(secretKey)) continue
    seen.add(secretKey)
    const recipientCommitment = await computeStealthRecipientHash(secret, recipient)
    const recoveryCommitment = deriveRecoveryCommitment(
      secret.toString() as Hex,
      args.oxideAccount,
    )
    // Deposit intentData is the 32-byte recipient commitment; intentHash = keccak256 of it.
    const intentHash = keccak256(recipientCommitment.toBuffer())
    out.push({
      sipaAddress: computeSIPAAddress({
        sipaFactory: EthAddress.fromString(sipaFactory),
        implementation,
        intentHash,
        recoveryCommitment: Buffer.from(recoveryCommitment.slice(2), "hex"),
        rollupVersion: BigInt(rollupVersion),
        resweepable: note.resweepable,
      }).toString(),
      recipientL2Address: args.recipientL2Address,
      messageSecret: secret.toString(),
      origin: "broadcaster-note",
    })
  }
  return out
}
