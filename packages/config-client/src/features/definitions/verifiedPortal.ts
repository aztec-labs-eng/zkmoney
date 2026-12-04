import { z } from "zod"
import {
  OxideManifestValidationError,
  VERIFIED_PROJECT,
  verifiedRoutes,
  type OxideDeployment,
  type VerifiedRoutes,
} from "@obsidion/core/oxide"
import { defineFeature, type FeatureEntry } from "../define.js"
import { resolveOxideRole } from "../oxideRole.js"

/**
 * The SIPA contracts of the verified feature. Its bridge is checked by `verifiedRoutes`, since a
 * role's `bridges` resolve among plain bridges only.
 */
const VERIFIED_ROLE = {
  project: VERIFIED_PROJECT,
  contracts: ["depositSIPAFactory", "forwardingTable", "depositSIPAImplementation"],
} as const

/** The Verified account: deposits through a verified portal, admitted by a zkPassport proof. */
export const verifiedPortalFeature = defineFeature({
  id: "verifiedPortal",
  schema: z.strictObject({
    /** The service domain the zkPassport request names, which the proof binds. */
    domain: z.hostname(),
    /** The request accepts mock passports. */
    devMode: z.literal(true).optional(),
  }),
  oxide: { verified: VERIFIED_ROLE },
})

export type VerifiedPortal = FeatureEntry<typeof verifiedPortalFeature>

/** The verified bridge and SIPA set `portal` binds in the pinned `deployment`; absent, none. */
export function verifiedPortalRoutes(
  portal: VerifiedPortal,
  deployment: OxideDeployment,
): VerifiedRoutes | undefined {
  const feature = resolveOxideRole(deployment, VERIFIED_ROLE, portal.oxide.verified)
  if ("code" in feature) return undefined
  try {
    return verifiedRoutes(deployment, feature)
  } catch (err) {
    if (err instanceof OxideManifestValidationError) return undefined
    throw err
  }
}
