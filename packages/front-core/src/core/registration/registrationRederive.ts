/**
 * Finds this wallet's registration addresses from its keys alone, for a device with no
 * registration record. An address commits to its fee and salt, and both have moved since addresses
 * were handed out, so every fee the account service has signed is tried under the self-SIPA key's
 * salt and under the resolver salt addresses used before it.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { REGISTRATION_SIGNED_FEES } from "@obsidion/core/constants"
import type { Address, Hex, PublicClient } from "viem"
import type { QueryEntry } from "../../engine/runtime/query"
import type { SipaDeposits } from "../../engine/deposits/sipaDeposits"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { deriveRegistrationAddress } from "../../oxide/oxideRegistration"
import { legacyRegistrationSalt } from "../../oxide/oxideRegistrationDeps"
import { composeWireNameHash } from "../services/wireDomain"
import {
  registrationAddressDeps,
  type RegistrationEnvRead,
  type RegistrationPage,
} from "./registrationDeps"

/** A front whose registration env names the resolver operator older addresses were salted under. */
export interface RederivePage {
  config: RegistrationPage["config"]
  chain: Omit<RegistrationPage["chain"], "oxideEnv"> & {
    oxideEnv: QueryEntry<
      RegistrationEnvRead & {
        resolver: { resolverPublicKey: Parameters<typeof legacyRegistrationSalt>[1] }
      }
    >
  }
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

/** Every candidate's address is one predictSIPA read; a multicall `l1Client` sends them as one. */
export async function registrationCandidates(
  page: RederivePage,
  networkId: string,
  secret: Fr,
  handle: string,
  l2Address: Hex,
  deposits: Pick<SipaDeposits, "apply">,
  l1Client: PublicClient,
): Promise<RegistrationCandidates> {
  const deps = await registrationAddressDeps(
    handle,
    secret,
    l2Address,
    page,
    networkId,
    deposits,
    l1Client,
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
