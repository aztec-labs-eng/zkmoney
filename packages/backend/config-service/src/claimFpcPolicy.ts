import { z } from "zod"
import { BN254_FR_MODULUS, DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { isSupportedVersion } from "@obsidion/config-client"
import type { ConfigProfile } from "@obsidion/config-client"

/**
 * The ClaimFPC policy manifest as the wallet reads it: every rule of the sdk's
 * `parseClaimFpcPolicyManifest` except recomputing each rail's root, which needs Aztec's poseidon2.
 * The host cannot import the sdk (it pulls the contract artifacts), so the sdk's
 * test/fixtures/claimFpcPolicyManifestParity.json pins these rules to that reader.
 */

/** claim_fpc's `MAX_RAILS`. */
const MAX_RAILS = 4
const POLICY_DEPTH = 6
const POLICY_LEAVES = 1 << POLICY_DEPTH
/** The gates the sdk builds witnesses for. */
const GATES = ["nameClaim", "registration", "none"] as const
const KIND_BY_ADDRESS = 1
const KIND_BY_CLASS = 2
const KIND_BY_SELF = 3
const KIND_BY_ANY = 4
const U128 = 1n << 128n

const HEX_FIELD = /^0x[0-9a-fA-F]{64}$/
const isZero = (field: string) => /^0x0{64}$/.test(field)

const field = z
  .string()
  .regex(HEX_FIELD, { message: "must be a 32-byte hex field", abort: true })
  .refine((value) => BigInt(value) < BN254_FR_MODULUS, "must be below the field modulus")

const entry = z
  .looseObject({
    kind: z.union([
      z.literal(KIND_BY_ADDRESS),
      z.literal(KIND_BY_CLASS),
      z.literal(KIND_BY_SELF),
      z.literal(KIND_BY_ANY),
    ]),
    target: field,
    selector: field,
    maxFee: z
      .string()
      .regex(/^\d+$/, { message: "must be a decimal integer", abort: true })
      .refine((value) => BigInt(value) < U128, "must fit u128"),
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
      new Set(entries.map((e) => `${e.kind}:${e.target}:${e.selector}`.toLowerCase())).size ===
      entries.length,
    "policy entries must be unique by kind, target and selector",
  )

/**
 * Rail ORDER is the `rail_id` the entrypoints take, so the array is part of the deployment's
 * identity. Names must be unique: a client declaring one of two identically named rails would ride
 * whichever came first.
 */
export const claimFpcPolicyManifest = z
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

/** A retired generation is ridden through the same reader when a deployment names its address. */
const claimFpcMeta = z.looseObject({
  policyManifest: claimFpcPolicyManifest,
  retired: z
    .array(
      z.looseObject({
        address: z.string().regex(HEX_FIELD),
        policyManifest: claimFpcPolicyManifest,
      }),
    )
    .optional(),
})

/** Every version's ClaimFPC policy, current and retired, that the wallet would refuse to read. */
export function claimFpcPolicyIssues(profile: ConfigProfile): string[] {
  return Object.entries(profile.versions).flatMap(([versionId, version]) => {
    // A version in a schema this build does not speak is one no wallet of this build resolves.
    if (!isSupportedVersion(version)) return []
    const record = version.contracts[DEFAULT_CONTRACTS.claimFpc]
    if (!record) return []
    const where = `versions.${versionId}.contracts.${DEFAULT_CONTRACTS.claimFpc}.meta`
    const result = claimFpcMeta.safeParse("meta" in record ? record.meta : undefined)
    if (result.success) return []
    return result.error.issues.map(
      (issue) => `${[where, ...issue.path].join(".")}: ${issue.message}`,
    )
  })
}
