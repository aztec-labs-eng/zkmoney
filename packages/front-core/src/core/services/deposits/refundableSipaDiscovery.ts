/** Reconstruct SIPA identities from `SIPA` events within the same rollup/deployment version. */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { isAllZeroHex, sipaFactoryFor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { WalletError } from "../../../engine/errors"

import { computeLegacySIPAAddress as computeSIPAAddress } from "@obsidion/l1-contracts/legacy_sipa_address.js"
import { computeSIPAAddress as computeAccountSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
import {
  computeStealthRecipientHash,
  deriveRecoveryAddress,
  isIntentGeneration,
  type SipaK1Point,
} from "@obsidion/sdk"
import type { RefundableSipaEvent, RefundableSipaSource } from "./refundableDeposits"

/**
 * This helper is intentionally intra-rollup: the events, tuple, deposit implementation and address
 * formula must all belong to the same deployed version.
 *
 * The implementations and the forwarding table come from the tuple and nowhere else.
 * `SIPAFactory.implementationFor` names the implementation the owner points new SIPAs at, not the
 * one a retired generation's addresses commit to — reading it here would derive an address no
 * deposit was ever sent to. A tuple that publishes no implementation has SIPAs with a different
 * address preimage, not derivable by this formula either: fail loudly rather than report zero
 * balances.
 *
 * The tuple's `sipaRecoveryProtocol` selects the address preimage: a legacy-eoa deployment commits
 * to the stealth recovery address, an account deployment commits to the recovery commitment of
 * the owner's L1 account, which the caller supplies as `recoveryAccount`. An intent-factory address
 * also commits to the rollup version and the forwarding table.
 */
export async function deriveRefundableSipaSources(args: {
  events: readonly RefundableSipaEvent[]
  recipientL2Address: string
  stealthPublicKey: SipaK1Point
  tuple: OxideEnvTuple
  recoveryAccount?: string
}): Promise<RefundableSipaSource[]> {
  const { rollupVersion, depositSIPAImplementation } = args.tuple
  const depositFactory = sipaFactoryFor(args.tuple, "deposit")
  const usesIntentFactory = isIntentGeneration(args.tuple)
  const accountProtocol = args.tuple.sipaRecoveryProtocol === "account"
  if (accountProtocol && !args.recoveryAccount) {
    throw new WalletError(
      "invariant",
      `oxide tuple for portal ${args.tuple.portal} uses the account recovery protocol; SIPA ` +
        "discovery needs the owner's recovery account",
    )
  }
  if (!depositFactory || (usesIntentFactory && !/^\d+$/.test(rollupVersion))) {
    throw new WalletError(
      "config.invalid",
      "oxide tuple lacks a SIPA factory / numeric rollupVersion",
    )
  }
  const { forwardingTable } = args.tuple
  if (accountProtocol && usesIntentFactory && (!forwardingTable || isAllZeroHex(forwardingTable))) {
    throw new WalletError(
      "config.invalid",
      `oxide tuple for portal ${args.tuple.portal} publishes no forwardingTable — its SIPA ` +
        "addresses cannot be derived",
    )
  }
  if (!depositSIPAImplementation || isAllZeroHex(depositSIPAImplementation)) {
    throw new WalletError(
      "config.invalid",
      `oxide tuple for portal ${args.tuple.portal} publishes no depositSIPAImplementation — its ` +
        "SIPA addresses cannot be derived, and the factory's version pointer names another " +
        "generation's implementation",
    )
  }

  const recipient = AztecAddress.fromStringUnsafe(args.recipientL2Address)
  const deposit = {
    factory: EthAddress.fromString(depositFactory),
    implementation: EthAddress.fromString(depositSIPAImplementation),
  }
  // Registration is the other intent the wallet announces to itself.
  const registration = args.tuple.registrationSIPAImplementation
  const registrationFactory = sipaFactoryFor(args.tuple, "registration")
  const otherDerivations =
    registration && !isAllZeroHex(registration) && registrationFactory
      ? [
          {
            factory: EthAddress.fromString(registrationFactory),
            implementation: EthAddress.fromString(registration),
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
    const derivations = carried.equals(depositIntentHash) ? [deposit] : otherDerivations
    if (!derivations.length) {
      throw new WalletError(
        "config.invalid",
        `oxide tuple for portal ${args.tuple.portal} publishes no registration SIPA ` +
          "implementation, so a SIPA announced with another intent cannot be derived",
      )
    }
    for (const { factory, implementation } of derivations) {
      const common = {
        sipaFactory: factory,
        implementation,
        intentHash: carried,
        resweepable: event.resweepable,
      }
      const recoveryCommitment = () =>
        deriveRecoveryCommitment(secret, EthAddress.fromString(args.recoveryAccount!))
      const sipaAddress = (
        !accountProtocol
          ? computeSIPAAddress({
              ...common,
              rollupVersion: BigInt(rollupVersion),
              recoveryAddress: deriveRecoveryAddress(args.stealthPublicKey, secret),
            })
          : usesIntentFactory
          ? computeIntentSIPAAddress({
              ...common,
              recoveryCommitment: recoveryCommitment(),
              rollupVersion: BigInt(rollupVersion),
              forwardingTable: EthAddress.fromString(forwardingTable!),
            })
          : computeAccountSIPAAddress({ ...common, recoveryCommitment: recoveryCommitment() })
      ).toString()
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
