/**
 * Finds this wallet's registration addresses from its keys alone, for a device with no
 * registration record. An address commits to its fee and salt, and both have moved since addresses
 * were handed out, so every fee the account service has signed is tried under the self-SIPA key's
 * salt and under the resolver salt addresses used before it.
 */
import type { Address, Hex } from "viem"
import { REGISTRATION_SIGNED_FEES } from "@obsidion/core/constants"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { composeWireNameHash } from "../../core/services/wireDomain"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { deriveRegistrationAddress } from "../../oxide/oxideRegistration"
import { legacyRegistrationSalt } from "../../oxide/oxideRegistrationDeps"
import type { Page } from "../page/page"
import { l1MulticallClient, type OxideEnv, type PageChainConfig } from "../page/pageChain"
import type { QueryEntry } from "../runtime/query"
import type { SipaDeposits } from "../deposits/sipaDeposits"
import { registrationAddressDeps } from "./registrationAdapters"
import type { RegistrationPage } from "./registrationFacts"

/** What a wallet's registration addresses derive under: the page's registration facts, its L1 and
 *  the resolver its oxide env names. */
export type CandidatePage = Pick<Page, "now"> & {
  config: RegistrationPage["config"] & Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">
  chain: Omit<RegistrationPage["chain"], "oxideEnv"> & { oxideEnv: QueryEntry<OxideEnv> }
}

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
  page: CandidatePage,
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
  const [owner, scheduleFee, { resolver }] = await Promise.all([
    deps.l1.predictAccountAddress(deps.env.factory, deriveBootstrapKey(secret).address as Address),
    deps.scheduleFee(),
    page.chain.oxideEnv.read(),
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
