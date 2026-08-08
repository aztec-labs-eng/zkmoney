import { z } from "zod"

/**
 * Config-profile document schema (schemaVersion 1).
 *
 * One document per profile; the object key in the bucket is `profiles/<profileId>.json` and the
 * filename MUST equal the profileId — stable profiles get readable ids ("testnet"), ephemeral
 * stacks get opaque ones, and both resolve identically. `network` is a closed enum inside the
 * body: an ephemeral env is a new profile on an existing network, never a new network value, so
 * preview envs can never side-step mainnet fail-closed logic.
 */

export const PROFILE_SCHEMA_VERSION = "1"

export const PROFILE_CLASSES = ["production", "staging", "ephemeral"] as const
export type ProfileClass = (typeof PROFILE_CLASSES)[number]

export const PROFILE_NETWORKS = ["sandbox", "testnet", "mainnet"] as const
export type ProfileNetwork = (typeof PROFILE_NETWORKS)[number]

/** l1ChainId is derived state: pinning it to the network keeps the enum authoritative. */
export const NETWORK_L1_CHAIN_IDS: Record<ProfileNetwork, number> = {
  sandbox: 31337,
  testnet: 11155111,
  mainnet: 1,
}

const nonEmpty = z.string().min(1)
const l1Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected 20-byte 0x-hex L1 address")
const field32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 32-byte 0x-hex value")
const fullGitSha = z.string().regex(/^[0-9a-f]{40}$/, "expected full 40-char lowercase git sha")
const isoInstant = z.iso.datetime({ offset: true })
const httpUrl = z.url({ protocol: /^https?$/ })

// CCIP-style gateway URL; placeholders are substituted before URL-parsing.
const templateUrl = nonEmpty.refine((s) => {
  try {
    new URL(s.replaceAll("{sender}", "x").replaceAll("{data}", "x"))
    return true
  } catch {
    return false
  }
}, "expected a URL (may contain {sender}/{data} placeholders)")

const profileId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "profileId: lowercase alphanumeric + dashes, max 64 chars")
const bandId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,31}$/, "band id: lowercase alphanumeric + [._-], max 32 chars")
const contractName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/, "contract name: camelCase identifier")

// Every object is strict: an unrecognized key is a schema bump, not a silent passenger. This is
// also what makes `shared.l2` unrepresentable — every L2 contract is deployed per band.
const sharedL1Schema = z.strictObject({
  token: l1Address,
  factory: l1Address.optional(),
  paymaster: l1Address.optional(),
})

const sharedSchema = z.strictObject({
  l1ChainId: z.int().positive(),
  l1RpcUrl: httpUrl,
  accountServiceUrl: httpUrl,
  emailRegistryUrl: httpUrl,
  zkmoneyApiUrl: httpUrl,
  googleClientId: nonEmpty,
  ensDomain: nonEmpty,
  xmtpEnv: z.enum(["local", "dev", "production"]),
  l1: sharedL1Schema,
})

const bandSchema = z.strictObject({
  rollupVersion: z.string().regex(/^\d+$/, "on-chain rollupVersion as a decimal string"),
  nodeUrl: httpUrl,
  resolverGatewayUrl: templateUrl.optional(),
  // Oxide by pointer, never copied: everything oxide publishes is fetched from its own manifest.
  oxide: z.strictObject({
    manifestUrl: httpUrl,
    stack: nonEmpty,
  }),
  l1: z.strictObject({
    portal: l1Address,
    exitSubsidyManager: l1Address.optional(),
  }),
  // Exactly the set obsidion deploys. Absent = key absent — "" never passes.
  l2: z.record(contractName, field32),
  // Parallel map, not nested: key sets legitimately differ from l2.
  artifactHashes: z.record(contractName, field32),
  // Advisory drift comparators — a client warns against its baked copy, never adopts.
  pins: z
    .strictObject({
      expectedGitSha: fullGitSha.optional(),
    })
    .optional(),
})

export type ConfigBand = z.infer<typeof bandSchema>

const baseSchema = z.strictObject({
  schemaVersion: z.literal(PROFILE_SCHEMA_VERSION),
  profileId,
  class: z.enum(PROFILE_CLASSES),
  network: z.enum(PROFILE_NETWORKS),
  publishedAt: isoInstant,
  expiresAt: isoInstant.optional(),
  gitSha: fullGitSha.optional(),
  // Top-level pointer, not per-band status: cutover is one atomic field edit and two canonicals
  // are unrepresentable. A band removed from `bands` is retired.
  canonical: bandId,
  shared: sharedSchema,
  bands: z.record(bandId, bandSchema),
})

export const configProfileSchema = baseSchema.check((ctx) => {
  const p = ctx.value

  if (Object.keys(p.bands).length === 0) {
    ctx.issues.push({ code: "custom", message: "bands must not be empty", input: p.bands, path: ["bands"] })
  }
  if (!(p.canonical in p.bands)) {
    ctx.issues.push({
      code: "custom",
      message: `canonical "${p.canonical}" is not a key of bands (${Object.keys(p.bands).join(", ")})`,
      input: p.canonical,
      path: ["canonical"],
    })
  }
  const expectedChainId = NETWORK_L1_CHAIN_IDS[p.network]
  if (p.shared.l1ChainId !== expectedChainId) {
    ctx.issues.push({
      code: "custom",
      message: `l1ChainId ${p.shared.l1ChainId} does not match network "${p.network}" (expected ${expectedChainId})`,
      input: p.shared.l1ChainId,
      path: ["shared", "l1ChainId"],
    })
  }
  if (p.class === "ephemeral" && !p.expiresAt) {
    ctx.issues.push({
      code: "custom",
      message: "ephemeral profiles require expiresAt",
      input: p,
      path: ["expiresAt"],
    })
  }
  if (p.expiresAt && Date.parse(p.expiresAt) <= Date.parse(p.publishedAt)) {
    ctx.issues.push({
      code: "custom",
      message: "expiresAt must be after publishedAt",
      input: p.expiresAt,
      path: ["expiresAt"],
    })
  }

  // Durable classes serve real users: every endpoint must be https. Ephemeral/sandbox profiles
  // may point at localhost.
  if (p.class !== "ephemeral") {
    const urls: [string, string][] = [
      ["shared.l1RpcUrl", p.shared.l1RpcUrl],
      ["shared.accountServiceUrl", p.shared.accountServiceUrl],
      ["shared.emailRegistryUrl", p.shared.emailRegistryUrl],
      ["shared.zkmoneyApiUrl", p.shared.zkmoneyApiUrl],
    ]
    for (const [id, band] of Object.entries(p.bands)) {
      urls.push([`bands.${id}.nodeUrl`, band.nodeUrl])
      urls.push([`bands.${id}.oxide.manifestUrl`, band.oxide.manifestUrl])
      if (band.resolverGatewayUrl) urls.push([`bands.${id}.resolverGatewayUrl`, band.resolverGatewayUrl])
    }
    for (const [path, url] of urls) {
      if (!url.startsWith("https://")) {
        ctx.issues.push({
          code: "custom",
          message: `${path} must be https on a ${p.class} profile`,
          input: url,
          path: path.split("."),
        })
      }
    }
  }
})

export type ConfigProfile = z.infer<typeof configProfileSchema>

export type ParseMode = "strict" | "client"

/**
 * strict — authoring/publish gate: everything must be well-formed, unknown class is an error.
 * client — consumer gate: a missing/unknown class degrades to "ephemeral" so the allowed-classes
 * check downstream refuses it in a release build (fail closed, loudly, at boot).
 */
export function parseConfigProfile(data: unknown, mode: ParseMode = "strict"): ConfigProfile {
  if (mode === "client" && data !== null && typeof data === "object" && !Array.isArray(data)) {
    const cls = (data as Record<string, unknown>).class
    if (typeof cls !== "string" || !(PROFILE_CLASSES as readonly string[]).includes(cls)) {
      data = { ...(data as Record<string, unknown>), class: "ephemeral" satisfies ProfileClass }
    }
  }
  return configProfileSchema.parse(data)
}

/** Formats a ZodError into one line per issue, for CLI + server error surfaces. */
export function formatProfileIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")
}
