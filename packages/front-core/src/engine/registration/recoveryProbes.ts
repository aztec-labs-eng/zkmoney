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

type ProbeConfig = Pick<RegistrationConfig, "accountServiceUrl" | "accountServiceTestMode">

function registryTier(
  generations: OxideIdentityDeps,
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
): AnchorTier[] {
  return [{ name: "registry", probes: [registryCandidateProbe(generations, addressesFor)] }]
}

export type RecordRead = (msk: Fr) => Promise<AccountRecord | undefined>

export function recordCandidateProbe(read: RecordRead): CandidateProbe {
  return async (msk) => ((await read(msk)) ? "anchored" : "absent")
}

export function anchorTiers(
  config: ProbeConfig,
  now: () => number,
  generations: OxideIdentityDeps,
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
  records?: RecordRead,
): AnchorTier[] {
  const tiers = registryTier(generations, addressesFor)
  if (records) tiers.push({ name: "record", probes: [recordCandidateProbe(records)] })
  tiers.push({ name: "reservation", probes: [reservationCandidateProbe(config, now)] })
  return tiers
}

const RESERVATION_TIMEOUT_MS = 15_000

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

export function reservationCandidateProbe(
  config: ProbeConfig,
  now: () => number,
  lookup = reservedNameHashes,
): CandidateProbe {
  return async (msk) =>
    (await lookup(deriveBootstrapKey(msk), config, now)).length > 0 ? "anchored" : "absent"
}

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
