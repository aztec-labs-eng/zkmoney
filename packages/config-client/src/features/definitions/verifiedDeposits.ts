import { z } from "zod"
import { defineFeature, type FeatureEntry } from "../define.js"

/**
 * The verified SIPA factory and the implementation its clones delegate to, listed on the row of the
 * bridge it binds. That bridge's portal takes the authorized deposits they sweep.
 */
const VERIFIED_ROLE = {
  project: "verified",
  contracts: ["depositSIPAFactory", "depositSIPAFactoryImplementation"],
  bridges: ["dai"],
  verification: true,
} as const

/** Verified deposits: deposits a zkPassport credential authorizes, up to its tier's limit. */
export const verifiedDepositsFeature = defineFeature({
  id: "verifiedDeposits",
  schema: z.strictObject({
    /** The service domain the zkPassport request names, which the proof binds. */
    domain: z.hostname(),
    /** The request accepts mock passports. */
    devMode: z.literal(true).optional(),
  }),
  oxide: { verified: VERIFIED_ROLE },
})

export type VerifiedDeposits = FeatureEntry<typeof verifiedDepositsFeature>
