import { isAddress } from "viem"
import {
  featureBridge,
  isAllZeroHex,
  type OxideBridge,
  type OxideDeployment,
} from "@obsidion/core/oxide"
import type { OxideVerification, OxideVerificationTier, SipaGeneration } from "@obsidion/core/types"

/** The Oxide project that deploys the verified SIPA factory. */
const VERIFIED_PROJECT = "verified"

/** The role the Oxide feature binds its bridge in. */
const BRIDGE_ROLE = "dai"

/**
 * What the features document's `verifiedDeposits` says: the Oxide feature it binds, by its id, and
 * the service domain and dev mode its zkPassport requests name.
 */
export interface VerifiedDepositsProfile {
  oxide: { verified: string }
  domain: string
  devMode?: boolean
}

/**
 * The DepositAuth tier a verified deposit takes: the wallet's zkPassport request proves this tier's
 * policy. Found by ID, not by place, since the manifest lists only the tiers with a limit at the
 * portal.
 */
const VERIFIED_TIER = 0

/** The bound bridge's `VERIFIED_TIER`, with the DepositAuth that authorizes deposits under it. */
export type VerifiedTier = Pick<OxideVerification, "depositAuth"> & OxideVerificationTier

/** Where a verified deposit goes: its bridge, and the SIPA contracts that sweep into its portal. */
export interface VerifiedRoutes {
  /** The bound bridge. Its portal takes a deposit that `verification`'s DepositAuth authorizes. */
  bridge: OxideBridge & { verification: Readonly<VerifiedTier> }
  /** The factory a verified SIPA address derives under, listed on the bridge's row. */
  sipaFactory: string
  /** The implementation the factory's clones delegate to. */
  depositImplementation: string
  /** The deployment's own forwarding table, which the factory commits to. */
  forwardingTable: string
  /** The sets of the factories this one replaced, newest first: their addresses stay theirs. */
  priorSipaGenerations?: readonly SipaGeneration[]
}

const l1Address = (value: string | undefined) =>
  value && isAddress(value, { strict: false }) && !isAllZeroHex(value) ? value : undefined

const verifiedTier = (
  verification: Readonly<OxideVerification> | undefined,
): VerifiedTier | undefined => {
  const tier = verification?.tiers.find((t) => t.tier === VERIFIED_TIER)
  return verification && tier && { depositAuth: verification.depositAuth, ...tier }
}

/**
 * The route `profile` binds in `deployment`. Null while the feature is off, when the deployment
 * lists no such Oxide feature or no usable table, and when the bound bridge has no `verification`
 * with a `VERIFIED_TIER`.
 */
export function selectVerifiedRoutes(
  deployment: OxideDeployment,
  profile: VerifiedDepositsProfile | undefined,
): VerifiedRoutes | null {
  const feature = profile && deployment.features?.find(({ id }) => id === profile.oxide.verified)
  if (feature?.project !== VERIFIED_PROJECT) return null
  const bridge = featureBridge(deployment, feature, BRIDGE_ROLE)
  const verification = verifiedTier(bridge?.tuple.verification)
  const sipaFactory = l1Address(feature.contracts.depositSIPAFactory)
  const depositImplementation = l1Address(feature.contracts.depositSIPAFactoryImplementation)
  const forwardingTable = l1Address(deployment.forwardingTable)
  if (!bridge || !verification || !sipaFactory || !depositImplementation || !forwardingTable)
    return null
  return {
    bridge: { ...bridge, verification },
    sipaFactory,
    depositImplementation,
    forwardingTable,
    ...(feature.priorSipaGenerations ? { priorSipaGenerations: feature.priorSipaGenerations } : {}),
  }
}
