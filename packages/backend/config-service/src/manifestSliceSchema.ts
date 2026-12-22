import { z } from "zod"

const HEX_FIELD = /^0x[0-9a-fA-F]{64}$/

const classId = z.string().regex(HEX_FIELD, "must be a 32-byte hex field")
const l2Address = z.string().regex(HEX_FIELD, "must be a 32-byte hex address")

const instanceEntry = z.looseObject({ address: l2Address, classId })
const classOnlyEntry = z.strictObject({ classId })

const CLAIM_FPC_MAX_RAILS = 4

const claimFpcPolicyManifest = z
  .looseObject({
    version: z.literal(2),
    rails: z
      .array(z.looseObject({ name: z.string().min(1), gate: z.string().min(1) }))
      .min(1)
      .max(CLAIM_FPC_MAX_RAILS),
  })
  .refine(
    (manifest) => new Set(manifest.rails.map((rail) => rail.name)).size === manifest.rails.length,
    "rail names must be unique",
  )

const claimFpcEntry = z.looseObject({
  address: l2Address,
  classId,
  meta: z.looseObject({
    configHash: z.string().min(1),
    policyManifest: claimFpcPolicyManifest,
  }),
})

const envelopeEntry = z.union([instanceEntry, classOnlyEntry])

export const manifestEnvelopeSchema = z.strictObject({
  network: z.string().min(1),
  slot: z.string().min(1),
  gitSha: z.string().regex(/^[0-9a-f]{40}$/, "must be a full lowercase commit sha"),
  oxide: z.strictObject({
    manifestUrl: z.string().min(1),
    portal: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte 0x-hex L1 address"),
    rollupVersion: z.string().min(1).optional(),
    timestamp: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), "must be a parseable instant"),
    gitSha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "must be a full lowercase commit sha")
      .optional(),
  }),
  contracts: z.object({ claimFpc: claimFpcEntry }).catchall(envelopeEntry),
  vkeys: z.unknown().optional(),
})

export type ManifestEnvelope = z.infer<typeof manifestEnvelopeSchema>
export type ManifestEnvelopeEntry = z.infer<typeof envelopeEntry>

export function parseManifestEnvelope(value: unknown): ManifestEnvelope {
  const result = manifestEnvelopeSchema.safeParse(value)
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n")
    throw new Error(`deployment manifest envelope is invalid:\n${issues}`)
  }
  return result.data
}
