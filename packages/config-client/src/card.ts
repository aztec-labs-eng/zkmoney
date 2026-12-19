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
  /** Candidate native profile only. Registry observations remain the authority for each execution. */
  fastWithdrawal: z
    .strictObject({
      profile: z.literal("native_secp256k1_v1_candidate"),
      protocolVersion: digest,
      programConfigHash: digest,
      registry: z.strictObject({ address: digest, classId: digest }),
      domain: z.strictObject({
        chainId: digest,
        rollupId: digest,
        programIdHash: digest,
        settlementBuffer: digest,
      }),
      keys: z
        .array(
          z.strictObject({
            revision: z.string().refine((text) => {
              if (text.length > 344) return false
              try {
                const bytes = Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
                return (
                  bytes.length >= 1 &&
                  bytes.length <= 256 &&
                  btoa(String.fromCharCode(...bytes)) === text
                )
              } catch {
                return false
              }
            }, "Card key revision requires canonical Base64"),
            keyId: z.number().int().min(1).max(0xffffffff),
            publicKeyX: digest,
            publicKeyY: digest,
          }),
        )
        .min(1)
        .refine(
          (keys) => new Set(keys.map((key) => key.revision)).size === keys.length,
          "Card key revisions must be unique",
        ),
    })
    .optional(),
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
