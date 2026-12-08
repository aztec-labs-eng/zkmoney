import { isAddress } from "viem"
import {
  featureBridge,
  isAllZeroHex,
  type OxideBridge,
  type OxideDeployment,
} from "@obsidion/core/oxide"
import type { OxideVerification } from "@obsidion/core/types"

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

/** Where a verified deposit goes: its bridge, and the SIPA contracts that sweep into its portal. */
export interface VerifiedRoutes {
  /** The bound bridge. Its portal takes a deposit that `verification`'s DepositAuth authorizes. */
  bridge: OxideBridge & { verification: Readonly<OxideVerification> }
  /** The factory a verified SIPA address derives under, listed on the bridge's row. */
  sipaFactory: string
  /** The implementation the factory's clones delegate to. */
  depositImplementation: string
  /** The deployment's own forwarding table, which the factory commits to. */
  forwardingTable: string
}

const l1Address = (value: string | undefined) =>
  value && isAddress(value, { strict: false }) && !isAllZeroHex(value) ? value : undefined

/**
 * The route `profile` binds in `deployment`. Null while the feature is off, when the deployment
 * lists no such Oxide feature or no usable table, and when the bound bridge has no `verification`.
 */
export function selectVerifiedRoutes(
  deployment: OxideDeployment,
  profile: VerifiedDepositsProfile | undefined,
): VerifiedRoutes | null {
  const feature = profile && deployment.features?.find(({ id }) => id === profile.oxide.verified)
  if (feature?.project !== VERIFIED_PROJECT) return null
  const bridge = featureBridge(deployment, feature, BRIDGE_ROLE)
  const verification = bridge?.tuple.verification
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
  }
}
