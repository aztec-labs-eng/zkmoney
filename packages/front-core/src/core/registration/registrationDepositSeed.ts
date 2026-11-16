/**
 * Self-initiated intent tracking for registration deposits (sipa-intents.md §Wallet): the discovery
 * note carries no intent type, so a registration deposit's claim inputs must be recorded by the
 * wallet itself — this seeder writes them into the SIPA rail's store, whose known-address scan then
 * reads the L1 sweep and claims the bridged funds. `healRegistrationDeposits` covers records from
 * before the seeder existed (or whose seed was lost): with the wallet unlocked it re-derives each
 * custodial registration and seeds the ones whose address still re-derives.
 */

import type { Address, Hex } from "viem"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  loadRecords,
  createRegistrationSipaDeriver,
  isTerminalRegistrationPhase,
  type IdentityView,
  type PendingRegistrationRecord,
  type ReadonlyStore,
  type RegistrationSipaSeed,
  type RegistrationStore,
  type SipaDeposits,
} from "@obsidion/front-core"
import type { WebAlphaAuthService } from "../../platform/auth/WebAlphaAuthService"
import type { PageFacts } from "../../session/pageChain"

/** The salt seeded with a registration address on this device, if any. */
export const seededRegistrationSalt =
  (deposits: Pick<SipaDeposits, "get">) =>
  async (sipaAddress: Address): Promise<Hex | undefined> => {
    const record = await deposits.get(sipaAddress)
    return (record?.messageSecret || undefined) as Hex | undefined
  }

/** Seed claim inputs or backfill a missing fee without replacing an existing deposit's progress. */
export function makeRegistrationDepositSeeder(
  deposits: Pick<SipaDeposits, "apply">,
  env: { feeToken: string; l1ChainId: number; networkId: string },
): (seed: RegistrationSipaSeed) => Promise<void> {
  return async (seed) => {
    await deposits.apply(seed.sipaAddress, {
      type: "seeded",
      fields: {
        sipaAddress: seed.sipaAddress as Address,
        phase: "broadcast",
        registrationFee: seed.registrationFee.toString(),
        recipientL2Address: seed.recipientL2Address,
        messageSecret: seed.messageSecret,
        recipientHash: seed.recipientHash,
        recoveryAddress: seed.origin.protocol === "legacy-eoa" ? seed.origin.recoveryAddress : "",
        origin: seed.origin,
        l1ChainId: env.l1ChainId,
        networkId: env.networkId,
        amount: "0",
        tokenSymbol: WALLET_TOKEN_SYMBOL,
        startTime: Date.now(),
        tokenAddress: env.feeToken as Address,
        intent: "registration",
      },
    })
  }
}
