import type { Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import {
  AccountServiceClient,
  deriveBootstrapKey,
  registryCandidateProbe,
  type AnchorTier,
  type BootstrapKeyProvider,
  type CandidateProbe,
  type OxideIdentityDeps,
  type ResolvedMsk,
} from "@obsidion/front-core"
import { getConfig, type WebWalletConfig } from "../../config/env"
import { AmbiguousPasskeyError, NoWalletForPasskeyError } from "@obsidion/passkey-web"
import { verifyAdmission } from "../identity/admission"

/**
 * The on-chain anchor a browser that has never held an account can ask: the L1 Registry record
 * registration wrote. The account contract is private, so nothing on L2 can be looked up, and a
 * nameless account has no record here at all. Every generation the deployment still publishes is
 * asked, because the factory of the generation a user registered under predicts their account and
 * a later factory does not.
 */
function registryTier(generations: OxideIdentityDeps): AnchorTier[] {
  return [{ name: "registry", probes: [registryCandidateProbe(generations)] }]
}

/**
 * The campaign's own record of the signup, for a hand-off whose deposit has not registered the
 * name yet. The campaign signed the user up under the bootstrap key it derived from the same
 * passkey, so it has seen exactly one candidate: granted or queued is `anchored`, never-seen is
 * `absent`, and a campaign that cannot answer aborts the flow.
 */
export function campaignCandidateProbe(verify = verifyAdmission): CandidateProbe {
  return async (msk) => {
    const check = await verify(deriveBootstrapKey(msk))
    if (check.status === "unavailable") {
      throw new Error("The campaign could not confirm this passkey's signup")
    }
    return check.status === "unknown" ? "absent" : "anchored"
  }
}

/**
 * The hand-off's anchors, in trust order: the Registry, then the campaign's signup record wherever a
 * campaign is configured, whether or not its admission gate is armed — a passkey that signed up and
 * never paid has no Registry record, and only the campaign can tell that apart from a passkey with
 * no account at all. The Registry decides first, so a campaign that cannot answer only ever reaches
 * the keys it has never seen registered.
 */
export function anchorTiers(config: WebWalletConfig, generations: OxideIdentityDeps): AnchorTier[] {
  const tiers = registryTier(generations)
  if (config.campaignUrl) tiers.push({ name: "campaign", probes: [campaignCandidateProbe()] })
  return tiers
}

/** One reservation lookup, reply included. */
const RESERVATION_TIMEOUT_MS = 15_000

/** Account-service request auth signed by the bootstrap key itself. */
export function bootstrapKeyProvider(bootstrap: PrivateKeyAccount): BootstrapKeyProvider {
  return {
    subject: bootstrap.address.toLowerCase(),
    signClientDataHash: (hash) =>
      bootstrap.sign({ hash: `0x${Buffer.from(hash).toString("hex")}` as Hex }),
  }
}

/** The name hashes account-service has claimed under `bootstrap`, asked fresh; any non-answer throws. */
export function reservedNameHashes(bootstrap: PrivateKeyAccount): Promise<Hex[]> {
  return new AccountServiceClient(getConfig().accountServiceUrl, {
    bootstrapProvider: bootstrapKeyProvider(bootstrap),
  }).claimedNames({ timeoutMs: RESERVATION_TIMEOUT_MS })
}

/**
 * Account-service's claim ledger, for a signup whose tag is claimed but not registered and which
 * the campaign never saw. Only a candidate's own bootstrap key can file or read claims under it, so
 * any claim anchors and none is `absent`; a lookup that cannot answer aborts.
 */
export function reservationCandidateProbe(lookup = reservedNameHashes): CandidateProbe {
  return async (msk) => ((await lookup(deriveBootstrapKey(msk))).length > 0 ? "anchored" : "absent")
}

/** A bound grant names only the bootstrap key that first used it. */
export async function boundNameGrantOwner(
  nameHash: Hex,
  token: string,
  bootstrap: PrivateKeyAccount,
  config: WebWalletConfig = getConfig(),
): Promise<boolean> {
  const details = await new AccountServiceClient(config.accountServiceUrl, {
    readOnly: true,
    timeoutMs: RESERVATION_TIMEOUT_MS,
  }).availableNameDetails(nameHash, token, bootstrap.address)
  return details.grantBound === true && details.grantValid === true
}

export function boundGrantCandidateProbe(
  nameHash: Hex,
  token: string,
  lookup = boundNameGrantOwner,
): CandidateProbe {
  return async (msk) =>
    (await lookup(nameHash, token, deriveBootstrapKey(msk))) ? "anchored" : "absent"
}

/**
 * A sign-in's anchors: Registry, a presented bound grant, campaign, then claim ledger. The grant
 * names the passkey that first used this link. Account-service anchors stay out of test mode,
 * where every web claim shares one keyId.
 */
export function enterTiers(
  config: WebWalletConfig,
  generations: OxideIdentityDeps,
  grant?: { nameHash: Hex; token: string },
): AnchorTier[] {
  const tiers = anchorTiers(config, generations)
  if (!config.accountServiceTestMode) {
    if (grant)
      tiers.splice(1, 0, {
        name: "name-grant",
        probes: [boundGrantCandidateProbe(grant.nameHash, grant.token)],
      })
    tiers.push({ name: "reservation", probes: [reservationCandidateProbe()] })
  }
  return tiers
}

/** The resolver's non-answers as the errors the screens show. */
export function requireResolved(result: ResolvedMsk): Extract<ResolvedMsk, { kind: "resolved" }> {
  if (result.kind === "unknown") throw new NoWalletForPasskeyError()
  if (result.kind === "ambiguous") throw new AmbiguousPasskeyError()
  return result
}
