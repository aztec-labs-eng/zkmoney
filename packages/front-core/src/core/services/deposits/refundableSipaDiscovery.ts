/** Reconstruct SIPA identities from broadcaster notes within the same rollup/deployment version. */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { OxideEnvTuple } from "@obsidion/core/types"

import {
  computeSIPAAddress,
  computeStealthRecipientHash,
  deriveRecoveryAddress,
  type SipaK1Point,
} from "./sipa"
import type { RefundableSipaNote, RefundableSipaSource } from "./refundableDeposits"

/**
 * This helper is intentionally intra-rollup: the notes, tuple, Registry implementation and address
 * formula must all belong to the same deployed version. Read the immutable implementation once,
 * then derive every note address locally just like normal SIPA sync.
 */
export async function deriveRefundableSipaSources(args: {
  notes: readonly RefundableSipaNote[]
  recipientL2Address: string
  stealthPublicKey: SipaK1Point
  tuple: OxideEnvTuple
  readSipaImplementation: (registry: string) => Promise<string>
}): Promise<RefundableSipaSource[]> {
  const { registry, pool, depositFeeStore, rollupVersion } = args.tuple
  if (!registry || !pool || !depositFeeStore || !/^\d+$/.test(rollupVersion)) {
    throw new Error("oxide tuple lacks registry / pool / depositFeeStore / numeric rollupVersion")
  }

  const recipient = AztecAddress.fromStringUnsafe(args.recipientL2Address)
  const implementation = EthAddress.fromString(await args.readSipaImplementation(registry))
  const seen = new Set<string>()
  const out: RefundableSipaSource[] = []
  for (const note of args.notes) {
    const secret = Fr.fromString(note.messageSecret)
    const secretKey = secret.toString().toLowerCase()
    if (seen.has(secretKey)) continue
    seen.add(secretKey)
    const recipientCommitment = await computeStealthRecipientHash(secret, recipient)
    const recoveryAddress = deriveRecoveryAddress(args.stealthPublicKey, secret)
    out.push({
      sipaAddress: computeSIPAAddress({
        registry: EthAddress.fromString(registry),
        sipaImplementation: implementation,
        recipientCommitment,
        recoveryAddress,
        rollupVersion: BigInt(rollupVersion),
        depositPool: EthAddress.fromString(pool),
        depositFeeStore: EthAddress.fromString(depositFeeStore),
        resweepable: note.resweepable,
      }).toString(),
      recipientL2Address: args.recipientL2Address,
      messageSecret: secret.toString(),
      origin: "broadcaster-note",
    })
  }
  return out
}
