/**
 * Finds this wallet's registration addresses from its keys alone, for a device with no
 * registration record. An address commits to its fee and salt, and both have moved since addresses
 * were handed out, so every fee the account service has signed is tried under the self-SIPA key's
 * salt and under the resolver salt addresses used before it.
 */
import type { Address, Hex } from "viem"
import { REGISTRATION_SIGNED_FEES } from "@obsidion/core/constants"
import {
  composeWireNameHash,
  createOxideL1Reader,
  deriveBootstrapKey,
  deriveRegistrationAddress,
  legacyRegistrationSalt,
  readyValue,
  type SipaDeposits,
} from "@obsidion/front-core"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { PageFacts } from "../../session/pageChain"
import { groupsIsolated } from "../../config/isolation"
import { l1MulticallClient, l1PublicClient } from "../../config/oxideTuple"
import { registrationAddressDeps } from "./registrationDeps"

/** What every registration address of one wallet and name derives from. */
export interface RegistrationCandidates {
  deps: Awaited<ReturnType<typeof registrationAddressDeps>>
  owner: Address
  nameHash: Hex
  /** The schedule's fee and every fee the account service has signed. */
  fees: readonly bigint[]
  salts: readonly (Hex | undefined)[]
}

export async function registrationCandidates(
  page: PageFacts,
  networkId: string,
  secret: Fr,
  handle: string,
  l2Address: Hex,
  deposits: Pick<SipaDeposits, "apply">,
): Promise<RegistrationCandidates> {
  // Every candidate's address is one predictSIPA read; the multicall client sends them as one.
  const deps = await registrationAddressDeps(
    handle,
    secret,
    l2Address,
    page,
    networkId,
    deposits,
    l1MulticallClient(page.config),
  )
  // With groups isolated, the account address is read in a request of its own. The candidates'
  // multicall carries the name, and one request with both would link the account to the name.
  const accountReader = groupsIsolated()
    ? createOxideL1Reader(l1PublicClient(page.config))
    : deps.l1
  const [owner, scheduleFee, { resolver }] = await Promise.all([
    accountReader.predictAccountAddress(
      deps.env.factory,
      deriveBootstrapKey(secret).address as Address,
    ),
    deps.scheduleFee(),
    readyValue(page.chain.oxideEnv),
  ])
  const nameHash = composeWireNameHash(handle, deps.env.ensDomain)
  return {
    deps,
    owner,
    nameHash,
    fees: [...new Set([scheduleFee, ...REGISTRATION_SIGNED_FEES])],
    salts: [undefined, legacyRegistrationSalt(secret, resolver.resolverPublicKey, nameHash)],
  }
}

/**
 * Seeds every address at `fees` under both salts, so the deposit sync watches it, and returns them.
 * The seeder leaves an address already tracked as it is. No claim is asked for: that would reserve
 * the name.
 */
export async function seedRegistrationCandidates(
  c: RegistrationCandidates,
  fees = c.fees,
): Promise<Address[]> {
  const derived = await Promise.all(
    c.salts.flatMap((salt) =>
      fees.map((fee) => deriveRegistrationAddress(c.deps, c.owner, c.nameHash, fee, salt)),
    ),
  )
  for (const { seed } of derived) await c.deps.seedSipaDeposit(seed)
  return derived.map((d) => d.derivation.sipaAddress)
}
