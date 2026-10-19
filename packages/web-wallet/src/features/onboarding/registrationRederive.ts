/**
 * Finds this wallet's registration addresses from its keys alone, for a device with no
 * registration record. An address commits to its fee and salt, and both have moved since addresses
 * were handed out, so every fee the account service has signed is tried under the self-SIPA key's
 * salt, then under the resolver salt addresses used before it.
 */
import type { Address, Hex } from "viem"
import { REGISTRATION_SIGNED_FEES } from "@obsidion/core/constants"
import {
  composeWireNameHash,
  deriveBootstrapKey,
  deriveRegistrationAddress,
  fetchSignupResolverRecord,
  legacyRegistrationSalt,
  readSipaBalance,
  SIPADepositStore,
} from "@obsidion/front-core"
import type { Fr } from "@aztec/aztec.js/fields"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient, oxideEnvFor } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { walletStorage } from "../../platform/storage/walletStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { sipaFundingTokens } from "../deposit/loadDepositFacts"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { registrationAddressDeps } from "./oxideOnboarding"
import { getPendingStore } from "./webRegistration"

export type RegistrationAddress = Awaited<ReturnType<typeof deriveRegistrationAddress>>

type Deps = Awaited<ReturnType<typeof registrationAddressDeps>>

export interface RederiveOptions {
  /** The candidates to seed out of one round. A round that keeps none moves on to the next. */
  keep: (candidates: RegistrationAddress[]) => Promise<RegistrationAddress[]>
  /** A fee to try after the known ones, both salts. */
  quotedFee?: (deps: Deps, owner: Address, nameHash: Hex) => Promise<bigint | undefined>
}

/** Seeds the registration addresses `keep` picks for `handle`; returns how many. */
export async function seedRederivedRegistrations(
  config: WebWalletConfig,
  secret: Fr,
  handle: string,
  l2Address: Hex,
  opts: RederiveOptions,
): Promise<number> {
  const deps = await registrationAddressDeps(handle, secret, l2Address, config)
  const owner = await deps.l1.predictAccountAddress(
    deps.env.factory,
    deriveBootstrapKey(secret).address as Address,
  )
  const nameHash = composeWireNameHash(handle, deps.env.ensDomain)
  const round = async (fees: readonly bigint[], salt?: Hex) => {
    const derived = await Promise.all(
      fees.map((fee) => deriveRegistrationAddress(deps, owner, nameHash, fee, salt)),
    )
    const kept = await opts.keep(derived)
    for (const found of kept) await deps.seedSipaDeposit(found.seed)
    return kept.length
  }
  const fees = [...new Set([await deps.scheduleFee(), ...REGISTRATION_SIGNED_FEES])]
  const viaKey = await round(fees)
  if (viaKey > 0) return viaKey
  const { tuple, publicClient } = await oxideEnvFor(config)
  const resolver = await fetchSignupResolverRecord(publicClient, tuple, config.network)
  const legacySalt = legacyRegistrationSalt(secret, resolver.resolverPublicKey, nameHash)
  const viaLegacy = await round(fees, legacySalt)
  if (viaLegacy > 0 || !opts.quotedFee) return viaLegacy
  const quoted = await opts.quotedFee(deps, owner, nameHash)
  if (quoted === undefined) return 0
  return (await round([quoted])) || round([quoted], legacySalt)
}

const DISCOVERED_KEY = "webwallet.registration.rederived"

/**
 * On a device that never saw this wallet's registration, seeds the registration addresses that hold
 * funds, so the deposit sync and recovery track them. A broadcast note covers an address that was
 * published; this covers one that never was. No claim is asked for: that would reserve the name.
 * Runs once per wallet and name, and again only after a failed run.
 */
export async function discoverRegistrationDeposits(config: WebWalletConfig): Promise<number> {
  const identity = loadWalletIdentity()
  const secret = await getAuthService()?.getSecretKey?.()
  if (!identity?.handle || !secret) return 0
  const l2 = identity.address.toLowerCase()
  const key = `${DISCOVERED_KEY}.${l2}.${identity.handle}`
  if (walletStorage.getItem(key)) return 0
  const store = SIPADepositStore.get(webStorage)
  await store.load()
  const known =
    getPendingStore()
      .list()
      .some((r) => r.l2Address.toLowerCase() === l2) ||
    store
      .list()
      .some((r) => r.intent === "registration" && r.recipientL2Address.toLowerCase() === l2)
  let seeded = 0
  if (!known) {
    const publicClient = l1PublicClient(config)
    const { env } = await oxideEnvFor(config)
    const tokens = sipaFundingTokens(config.network, env.feeToken as Address)
    seeded = await seedRederivedRegistrations(
      config,
      secret,
      identity.handle,
      identity.address as Hex,
      {
        keep: async (found) => {
          const balances = await Promise.all(
            found.map((f) => readSipaBalance(publicClient, f.derivation.sipaAddress, tokens)),
          )
          return found.filter((_, i) => balances[i] > 0n)
        },
      },
    )
    if (seeded > 0) console.info(`[registrationRederive] found ${seeded} registration deposit(s)`)
  }
  walletStorage.setItem(key, "1")
  return seeded
}
