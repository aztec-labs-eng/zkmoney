import { z } from "zod"
import { BN254_FR_MODULUS, DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { isL2ContractEntry, isSupportedVersion } from "@obsidion/config-client"
import type { ConfigProfile } from "@obsidion/config-client"

/**
 * The ClaimFPC policy manifest as the wallet reads it: every rule of the sdk's
 * `parseClaimFpcPolicyManifest` except recomputing each rail's root, which needs Aztec's poseidon2.
 * The host cannot import the sdk (it pulls the contract artifacts), so the vectors in
 * packages/core/test/fixtures/claimFpcPolicyManifestParity.json pin these rules to that reader.
 */

/** claim_fpc's `MAX_RAILS`. */
const MAX_RAILS = 4
const POLICY_DEPTH = 6
const POLICY_LEAVES = 1 << POLICY_DEPTH
const GATES = ["nameClaim", "registration", "none"] as const
const KIND_BY_ADDRESS = 1
const KIND_BY_CLASS = 2
const KIND_BY_SELF = 3
const KIND_BY_ANY = 4
const U128 = 1n << 128n
const L2_ADDRESS = /^0[xX][0-9a-fA-F]{64}$/

/** What `Fr.fromString` parses: a decimal or 0x-hex string below the field modulus. */
const field = z
  .string()
  .regex(/^(\d+|0[xX][0-9a-fA-F]+)$/, { message: "must be a decimal or hex field", abort: true })
  .refine((value) => BigInt(value) < BN254_FR_MODULUS, "must be below the field modulus")

const isZero = (value: string) => BigInt(value) === 0n

const maxFee = z.unknown().refine((value) => {
  try {
    const fee = BigInt(value as string)
    return fee >= 0n && fee < U128
  } catch {
    return false
  }
}, "must be an integer that fits u128")

const entry = z
  .looseObject({
    kind: z.literal([KIND_BY_ADDRESS, KIND_BY_CLASS, KIND_BY_SELF, KIND_BY_ANY]),
    target: field,
    selector: field,
    maxFee,
  })
  .refine(
    (e) => e.kind !== KIND_BY_SELF || isZero(e.target),
    "a BY_SELF entry carries a zero target",
  )
  .refine(
    (e) => e.kind !== KIND_BY_ANY || (isZero(e.target) && isZero(e.selector)),
    "a BY_ANY entry carries a zero target and selector",
  )

const policy = z
  .looseObject({ root: field, entries: z.array(entry).min(1).max(POLICY_LEAVES) })
  .refine(
    ({ entries }) =>
      new Set(entries.map((e) => `${e.kind}:${BigInt(e.target)}:${BigInt(e.selector)}`)).size ===
      entries.length,
    "policy entries must be unique by kind, target and selector",
  )

/**
 * Rail ORDER is the `rail_id` the entrypoints take, so the array is part of the deployment's
 * identity. Names must be unique: a client declaring one of two identically named rails would ride
 * whichever came first.
 */
export const claimFpcPolicyManifestSchema = z
  .looseObject({
    version: z.literal(2),
    depth: z.literal(POLICY_DEPTH),
    rails: z
      .array(z.looseObject({ name: z.string().min(1), gate: z.enum(GATES), policy }))
      .min(1)
      .max(MAX_RAILS),
  })
  .refine(
    (manifest) => new Set(manifest.rails.map((rail) => rail.name)).size === manifest.rails.length,
    "rail names must be unique",
  )

/** `meta` as the sdk's `loadClaimFpcPolicyAt` and `claimFpcCatalogAddresses` read it. */
const claimFpcMeta = z.looseObject({
  policyManifest: claimFpcPolicyManifestSchema,
  retired: z
    .array(
      z.looseObject({
        address: z.string().regex(L2_ADDRESS, "must be a 32-byte hex address"),
        policyManifest: claimFpcPolicyManifestSchema,
      }),
    )
    .optional(),
})

export function claimFpcPolicyIssues(profile: ConfigProfile): string[] {
  return Object.entries(profile.versions).flatMap(([versionId, version]) => {
    // A version in a schema this build does not speak is one no wallet of this build resolves.
    if (!isSupportedVersion(version)) return []
    const record = version.contracts[DEFAULT_CONTRACTS.claimFpc]
    if (!record) return []
    const where = `versions.${versionId}.contracts.${DEFAULT_CONTRACTS.claimFpc}.meta`
    const result = claimFpcMeta.safeParse(isL2ContractEntry(record) ? record.meta : undefined)
    if (result.success) return []
    return result.error.issues.map(
      (issue) => `${[where, ...issue.path].join(".")}: ${issue.message}`,
    )
  })
}
