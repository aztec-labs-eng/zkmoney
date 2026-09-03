import { z } from "zod"

/**
 * Runtime schema for the deployment manifest's contracts envelope — the file `deployContracts`
 * emits under MANIFEST_SLICE_PATH. The writer's shape lives as TypeScript interfaces in
 * `packages/backend/src/manifestSlice.ts`, which the config host cannot import (it pulls Aztec
 * artifact machinery), so the consumer validates the wire form here instead of asserting a type.
 */

const HEX_FIELD = /^0x[0-9a-fA-F]{64}$/
const HEX_L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

const classId = z.string().regex(HEX_FIELD, "must be a 32-byte hex field")
const l2Address = z.string().regex(HEX_FIELD, "must be a 32-byte hex address")

const instanceEntry = z.looseObject({ address: l2Address, classId })
const classOnlyEntry = z.strictObject({ classId })
// No current writer emits an L1 entry; kept so a legacy envelope's accountFactory (and a future
// obsidion-owned L1 contract) still parses through the catchall union.
const l1Entry = z.strictObject({
  address: z.string().regex(HEX_L1_ADDRESS, "must be a 20-byte hex address"),
})

/**
 * Rail slots one ClaimFPC deployment holds — claim_fpc's `MAX_RAILS`. A manifest declaring more
 * names a rail the contract has no slot for.
 */
const CLAIM_FPC_MAX_RAILS = 4

/**
 * The published rails, which are what clients resolve a declared rail name against. Rail ORDER is
 * the `rail_id` the entrypoints take, so the array is part of the deployment's identity. Names must
 * be unique: a client declaring one of two identically named rails would ride whichever came first.
 */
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

/** claimFpc's config is load-bearing (sponsorship dies without it) — the envelope must carry the bound config identity. */
const claimFpcEntry = z.looseObject({
  address: l2Address,
  classId,
  meta: z.looseObject({
    configHash: z.string().min(1),
    policyManifest: claimFpcPolicyManifest,
  }),
})

const envelopeEntry = z.union([instanceEntry, classOnlyEntry, l1Entry])

export const manifestEnvelopeSchema = z.strictObject({
  network: z.string().min(1),
  slot: z.string().min(1),
  gitSha: z.string().regex(/^[0-9a-f]{40}$/, "must be a full lowercase commit sha"),
  oxide: z.strictObject({
    manifestUrl: z.string().min(1),
    stack: z.string().min(1),
    portal: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte 0x-hex L1 address"),
    timestamp: z
      .string()
      .refine((value) => !Number.isNaN(Date.parse(value)), "must be a parseable instant"),
    gitSha: z
      .string()
      .regex(/^[0-9a-f]{40}$/, "must be a full lowercase commit sha")
      .optional(),
  }),
  // claimFpc is structural: every consumer dies without it, so its absence is an invalid
  // envelope, not a missing profile entry.
  contracts: z.object({ claimFpc: claimFpcEntry }).catchall(envelopeEntry),
  vkeys: z.strictObject({ zkJwtVkeyHash: z.string().regex(HEX_FIELD) }),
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
