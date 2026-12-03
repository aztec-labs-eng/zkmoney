import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AccountRecord } from "@obsidion/sdk"
import type { Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import type { AnchorTier, CandidateProbe } from "../../core/services/resolveRecoveredMsk"
import { AccountServiceClient } from "../../oxide/accountServiceClient"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import type { L2AddressOn, OxideIdentityDeps } from "../../oxide/oxideIdentityGeneration"
import { registryCandidateProbe } from "../../oxide/registryCandidateProbe"
import { bootstrapKeyProvider } from "./registrationAdapters"
import type { RegistrationConfig } from "./registrationFacts"

/** What the probes read of the config: the account-service, and whether it runs without its gate. */
type ProbeConfig = Pick<RegistrationConfig, "accountServiceUrl" | "accountServiceTestMode">

/**
 * The on-chain anchor a browser that has never held an account can ask: the L1 Registry record
 * registration wrote. The account contract is private, so nothing on L2 can be looked up, and a
 * nameless account has no record here at all. Every generation the deployment still publishes is
 * asked, because the factory of the generation a user registered under predicts their account and
 * a later factory does not.
 */
function registryTier(
  generations: OxideIdentityDeps,
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
): AnchorTier[] {
  return [{ name: "registry", probes: [registryCandidateProbe(generations, addressesFor)] }]
}

/** The account record a candidate's master key seals, read from the Noticeboard. */
export type RecordRead = (msk: Fr) => Promise<AccountRecord | undefined>

/**
 * The account record a registration or rotation broadcast sealed under the master key: only the
 * key's holder can have written it, and it outlives account-service's claim records.
 */
export function recordCandidateProbe(read: RecordRead): CandidateProbe {
  return async (msk) => ((await read(msk)) ? "anchored" : "absent")
}

/**
 * A sign-in's anchors, in trust order: the Registry, then the account record, then
 * account-service's claim records. A passkey that signed up and never paid has no Registry record;
 * its registration broadcast sealed an account record under its master key, and its tag was
 * reserved through account-service under the same bootstrap key, so the claim records name it too.
 * The Registry decides first, so an anchor that cannot answer only ever reaches the keys it has
 * never seen registered.
 */
export function anchorTiers(
  config: ProbeConfig,
  now: () => number,
  generations: OxideIdentityDeps,
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
  records?: RecordRead,
): AnchorTier[] {
  const tiers = registryTier(generations, addressesFor)
  if (records) tiers.push({ name: "record", probes: [recordCandidateProbe(records)] })
  if (!config.accountServiceTestMode) {
    tiers.push({ name: "reservation", probes: [reservationCandidateProbe(config, now)] })
  }
  return tiers
}

/** One reservation lookup, reply included. */
const RESERVATION_TIMEOUT_MS = 15_000

/** The name hashes account-service has claimed under `bootstrap`, asked fresh; any non-answer throws. */
export function reservedNameHashes(
  bootstrap: PrivateKeyAccount,
  config: ProbeConfig,
  now: () => number,
): Promise<Hex[]> {
  return new AccountServiceClient(config.accountServiceUrl, {
    bootstrapProvider: bootstrapKeyProvider(bootstrap),
    now,
  }).claimedNames({ timeoutMs: RESERVATION_TIMEOUT_MS })
}

/**
 * Account-service's claim ledger, for a signup whose tag is claimed but not registered. Only a
 * candidate's own bootstrap key can file or read claims under it, so any claim anchors and none is
 * `absent`; a lookup that cannot answer aborts. Left out in account-service test mode, where every
 * web claim shares one keyId and both candidates would look like its holder.
 */
export function reservationCandidateProbe(
  config: ProbeConfig,
  now: () => number,
  lookup = reservedNameHashes,
): CandidateProbe {
  return async (msk) =>
    (await lookup(deriveBootstrapKey(msk), config, now)).length > 0 ? "anchored" : "absent"
}

/** A bound grant names only the bootstrap key that first used it. */
export async function boundNameGrantOwner(
  nameHash: Hex,
  token: string,
  bootstrap: PrivateKeyAccount,
  config: ProbeConfig,
): Promise<boolean> {
  const details = await new AccountServiceClient(config.accountServiceUrl, {
    readOnly: true,
    timeoutMs: RESERVATION_TIMEOUT_MS,
  }).availableNameDetails(nameHash, token, bootstrap.address)
  return details.grantBound === true && details.grantValid === true
}

export function boundGrantCandidateProbe(
  config: ProbeConfig,
  nameHash: Hex,
  token: string,
  lookup = boundNameGrantOwner,
): CandidateProbe {
  return async (msk) =>
    (await lookup(nameHash, token, deriveBootstrapKey(msk), config)) ? "anchored" : "absent"
}

/** A sign-in's outside anchors, with a presented bound grant before the claim ledger. */
export function enterTiers(
  config: ProbeConfig,
  now: () => number,
  generations: OxideIdentityDeps,
  grant?: { nameHash: Hex; token: string },
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
  records?: RecordRead,
): AnchorTier[] {
  const tiers = anchorTiers(config, now, generations, addressesFor, records)
  if (grant && !config.accountServiceTestMode)
    tiers.splice(tiers.length - 1, 0, {
      name: "name-grant",
      probes: [boundGrantCandidateProbe(config, grant.nameHash, grant.token)],
    })
  return tiers
}
