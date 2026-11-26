/** Reconstruct SIPA identities from `SIPA` events within the same rollup/deployment version. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"

import { computeAccountSIPAAddress, computeStealthRecipientHash } from "./sipa"
import type { RefundableSipaEvent, RefundableSipaSource } from "./refundableDeposits"

/**
 * This helper is intentionally intra-rollup: the events, tuple, deposit implementation and address
 * formula must all belong to the same deployed version.
 *
 * The factories and implementations come from the tuple and nowhere else, so an address derives
 * under the set that version served. A tuple without per-intent factories has SIPAs with another
 * address preimage, not derivable by this formula: fail loudly rather than report zero balances.
 * Each address commits to the recovery commitment of the owner's L1 account, which the caller
 * supplies as `recoveryAccount`.
 */
export async function deriveRefundableSipaSources(args: {
  events: readonly RefundableSipaEvent[]
  recipientL2Address: string
  tuple: OxideEnvTuple
  recoveryAccount?: string
}): Promise<RefundableSipaSource[]> {
  const { tuple } = args
  const { depositSIPAFactory, depositSIPAImplementation } = tuple
  if (tuple.sipaRecoveryProtocol !== "account" || !args.recoveryAccount) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(
      `oxide tuple for portal ${tuple.portal}: SIPA discovery needs the account recovery ` +
        "protocol and the owner's recovery account",
    )
  }
  if (
    !depositSIPAFactory ||
    isAllZeroHex(depositSIPAFactory) ||
    !depositSIPAImplementation ||
    isAllZeroHex(depositSIPAImplementation)
  ) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(
      `oxide tuple for portal ${tuple.portal} publishes no deposit SIPA factory and ` +
        "implementation — its SIPA addresses cannot be derived",
    )
  }
  const recoveryAccount = EthAddress.fromString(args.recoveryAccount)
  const recipient = AztecAddress.fromStringUnsafe(args.recipientL2Address)
  const deposit = {
    sipaFactory: EthAddress.fromString(depositSIPAFactory),
    implementation: EthAddress.fromString(depositSIPAImplementation),
  }
  // Registration is the other intent the wallet announces to itself.
  const { registrationSIPAFactory, registrationSIPAImplementation } = tuple
  const others =
    registrationSIPAFactory &&
    registrationSIPAImplementation &&
    !isAllZeroHex(registrationSIPAFactory) &&
    !isAllZeroHex(registrationSIPAImplementation)
      ? [
          {
            sipaFactory: EthAddress.fromString(registrationSIPAFactory),
            implementation: EthAddress.fromString(registrationSIPAImplementation),
          },
        ]
      : []
  const seen = new Set<string>()
  const out: RefundableSipaSource[] = []
  for (const event of args.events) {
    const secret = Fr.fromString(event.messageSecret)
    const recipientCommitment = await computeStealthRecipientHash(secret, recipient)
    // Deposit intentData is the 32-byte recipient commitment; intentHash = keccak256 of it.
    const depositIntentHash = keccak256(recipientCommitment.toBuffer())
    // An event that carries no intent predates intent hashes: a deposit.
    const carried =
      event.intentHash && !isAllZeroHex(event.intentHash)
        ? Buffer.from(event.intentHash.slice(2).padStart(64, "0"), "hex")
        : depositIntentHash
    const derivations = carried.equals(depositIntentHash) ? [deposit] : others
    if (!derivations.length) {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
      throw new Error(
        `oxide tuple for portal ${tuple.portal} publishes no registration SIPA factory, so a ` +
          "SIPA announced with another intent cannot be derived",
      )
    }
    for (const source of derivations) {
      const sipaAddress = computeAccountSIPAAddress({
        ...source,
        intentHash: carried,
        recoveryCommitment: deriveRecoveryCommitment(secret, recoveryAccount),
        resweepable: event.resweepable,
      }).toString()
      if (seen.has(sipaAddress.toLowerCase())) continue
      seen.add(sipaAddress.toLowerCase())
      out.push({
        sipaAddress,
        recipientL2Address: args.recipientL2Address,
        messageSecret: secret.toString(),
        recipientCommitment: recipientCommitment.toString(),
      })
    }
  }
  return out
}
