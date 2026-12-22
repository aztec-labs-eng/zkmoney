import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex } from "viem"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { RegistrationSipaSeed } from "../../oxide/oxideRegistration"
import { createRegistrationSipaDeriver } from "../../oxide/oxideRegistrationDeps"
import type { IdentityView } from "../account/identity"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import type { Page } from "../page/page"
import { loadRecords } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"
import type { RegistrationFacts } from "./registrationFacts"
import { isTerminalRegistrationPhase, type PendingRegistrationRecord } from "./registrationRecord"
import type { RegistrationStore } from "./registrations"

export const seededRegistrationSalt =
  (deposits: Pick<SipaDeposits, "get">) =>
  async (sipaAddress: Address): Promise<Hex | undefined> => {
    const record = await deposits.get(sipaAddress)
    return (record?.messageSecret || undefined) as Hex | undefined
  }

export function makeRegistrationDepositSeeder(
  deposits: Pick<SipaDeposits, "apply">,
  env: { feeToken: string; l1ChainId: number; networkId: string; now: () => number },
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
        amountAtomic: "0",
        tokenSymbol: WALLET_TOKEN_SYMBOL,
        startTime: env.now(),
        tokenAddress: env.feeToken as Address,
        intent: "registration",
      },
    })
  }
}

export interface RegistrationSeedStores {
  sipaDeposits: Pick<SipaDeposits, "view" | "apply">
  registrations: Pick<RegistrationStore, "view">
  identity: ReadonlyStore<IdentityView>
  auth: { getSecretKey(): Promise<Fr | undefined> }
}

function fundsBearing(record: PendingRegistrationRecord): boolean {
  return (
    record.phase === "confirmed" ||
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined ||
    record.fundingTxHash !== undefined
  )
}

export async function healRegistrationDeposits(
  own: RegistrationSeedStores,
  page: RegistrationFacts & Pick<Page, "now">,
  networkId: string,
): Promise<number> {
  const identity = own.identity.get().value
  if (!identity) return 0
  const secret = await own.auth.getSecretKey()
  if (!secret) return 0
  const fees = new Map(
    (await loadRecords(own.sipaDeposits.view)).map((d) => [
      d.sipaAddress.toLowerCase(),
      d.registrationFee,
    ]),
  )
  const candidates = (await loadRecords(own.registrations.view)).filter(
    (r) =>
      r.l2Address.toLowerCase() === identity.address.toLowerCase() &&
      (fundsBearing(r) || !isTerminalRegistrationPhase(r.phase)) &&
      fees.get(r.sipaAddress.toLowerCase()) === undefined,
  )
  if (candidates.length === 0) return 0

  const { tuple, env, publicClient } = await page.chain.oxideEnv.read()
  const derive = createRegistrationSipaDeriver({
    publicClient,
    env,
    tuple,
  })
  const seeder = makeRegistrationDepositSeeder(own.sipaDeposits, {
    feeToken: env.feeToken,
    l1ChainId: env.l1ChainId,
    networkId,
    now: page.now,
  })
  let seeded = 0
  for (const record of candidates) {
    const healed = await bestEffort(
      "registration.depositUnseeded",
      (async () => {
        const derivation = await derive({
          owner: record.account as Address,
          nameHash: record.nameHash,
          l2Address: record.l2Address,
          fee: BigInt(record.fee),
          masterSecret: secret,
        })
        if (derivation.sipaAddress.toLowerCase() !== record.sipaAddress.toLowerCase()) return false
        await seeder({
          sipaAddress: derivation.sipaAddress,
          messageSecret: derivation.sharedSecretSalt,
          recipientHash: derivation.recipientCommitment,
          origin: derivation.origin,
          recipientL2Address: record.l2Address,
          registrationFee: BigInt(record.fee),
        })
        return true
      })().catch((error: unknown) => {
        throw new WalletError("registration.depositUnseeded", record.tag, { cause: error })
      }),
    )
    if (healed) seeded += 1
  }
  if (seeded > 0) console.info(`[registrationDepositSeed] healed ${seeded} registration deposit(s)`)
  return seeded
}
