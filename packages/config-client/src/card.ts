import { z } from "zod"

const digest = z.string().regex(/^0x[0-9a-fA-F]{64}$/)
const endpoint = z.url().refine((value) => {
  const url = new URL(value)
  return (
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
  )
}, "Card endpoint requires HTTPS")
/** Absence disables card activation. Deployment identity and capability evidence come from the profile. */
export const cardProgramSchema = z.strictObject({
  programId: z.uuid(),
  gatewayUrl: endpoint,
  audience: z.string().min(1).max(256),
  chain: z.string().min(1).max(128),
  gatewaySigningKey: digest,
  derivation: z.literal("card-v1"),
  deployment: z.strictObject({
    vaultClassId: digest,
    configurationHash: digest,
    verifier: digest,
    token: digest,
    registry: digest,
  }),
  provider: z.strictObject({
    profile: z.string().min(1),
    capabilityEvidence: digest,
    applications: z.boolean(),
    confidentialPresentation: z.boolean(),
    disputes: z.boolean(),
  }),
  credential: z.strictObject({ profile: z.string().min(1), verifierEvidence: digest }),
  asset: z.strictObject({ symbol: z.string().min(1), decimals: z.number().int().min(0).max(36) }),
})
export type CardProgram = z.infer<typeof cardProgramSchema>
