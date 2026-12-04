// A `verified` feature binds a verified bridge to the SIPA contracts that sweep into its portal.
// Those SIPAs commit to a forwarding table of their own, never the deployment's plain one.

import type { SipaGeneration } from "../types/index.js"
import { requireNonZeroL1Address } from "./address.js"
import { featureBridge } from "./deployment.js"
import type { OxideDeployment, OxideFeature, OxideVerifiedBridge } from "./deployment.js"
import { OxideManifestValidationError } from "./validation.js"

/** The manifest project of a verified bridge's feature. */
export const VERIFIED_PROJECT = "verified"

/** The role a verified feature binds its bridge in. */
export const VERIFIED_ROLE = "verified"

export interface VerifiedRoutes {
  /** The feature's id. */
  id: string
  bridge: OxideVerifiedBridge
  /** The SIPA set a verified address derives under. */
  sipaGeneration: SipaGeneration
}

/**
 * The routes of the verified feature whose SIPA set commits to `forwardingTable`; none when no
 * verified feature names it. Throws as {@link verifiedRoutes} does for a malformed one.
 */
export function verifiedRoutesOfTable(
  deployment: OxideDeployment,
  forwardingTable: string,
): VerifiedRoutes | undefined {
  const feature = deployment.features?.find(
    ({ project, contracts }) =>
      project === VERIFIED_PROJECT &&
      contracts.forwardingTable?.toLowerCase() === forwardingTable.toLowerCase(),
  )
  return feature && verifiedRoutes(deployment, feature)
}

/**
 * The verified bridge `feature` binds and its SIPA set. Throws when the feature is of another
 * project, binds no verified bridge of `deployment`, lacks a contract, or shares the plain table.
 */
export function verifiedRoutes(deployment: OxideDeployment, feature: OxideFeature): VerifiedRoutes {
  const refuse = (problem: string) =>
    new OxideManifestValidationError(`oxide env registry: feature ${feature.id} ${problem}`)
  if (feature.project !== VERIFIED_PROJECT) throw refuse(`is a ${feature.project} feature`)
  const id = feature.bridges[VERIFIED_ROLE]
  if (id === undefined) throw refuse(`binds no ${VERIFIED_ROLE} bridge`)
  const bridge = deployment.verifiedBridges?.find((verified) => verified.id === id)
  if (!bridge) {
    throw refuse(
      featureBridge(deployment, feature, VERIFIED_ROLE)
        ? `binds plain bridge ${id}`
        : `binds ${id}, which ${deployment.label} does not list`,
    )
  }
  const contract = (name: string) =>
    requireNonZeroL1Address(feature.contracts[name], `features.${feature.id}.contracts.${name}`)
  const forwardingTable = contract("forwardingTable")
  if (forwardingTable.toLowerCase() === deployment.forwardingTable?.toLowerCase()) {
    throw refuse(`shares the plain forwarding table ${forwardingTable}`)
  }
  return {
    id: feature.id,
    bridge,
    sipaGeneration: {
      depositSIPAFactory: contract("depositSIPAFactory"),
      forwardingTable,
      depositSIPAImplementation: contract("depositSIPAImplementation"),
    },
  }
}
