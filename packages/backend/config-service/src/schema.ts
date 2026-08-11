import { z } from "zod"

/**
 * One document per profile, stored at `profiles/<profileId>.json` with filename == profileId.
 * `network` is a closed enum: an ephemeral env is a new profile on an existing network, never a new
 * network value, so preview envs cannot side-step mainnet fail-closed logic.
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

const profileId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "profileId: lowercase alphanumeric + dashes, max 64 chars")
const bandId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,31}$/, "band id: lowercase alphanumeric + [._-], max 32 chars")
const contractName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/, "contract name: camelCase identifier")

/**
 * One entry per contract the wallet needs to know about.
 *
 * `classId` is required and `address` is not: a contract can have a class without a canonical
 * instance (paylinks are deployed per link, alphaAccount per user), but an entry with no class is
 * an entry the wallet cannot verify. Served class ids are only sound because profiles are signed —
 * the signature is what stops whoever can write the bucket from swapping in a class of their own.
 *
 * `meta` is the deliberate exception to strict-object-everywhere: it is per-contract config with no
 * other home, and its shape is owned by whoever consumes it, not by this schema. Consumers must
 * validate their own payload fail-closed — `parseClaimFpcPolicyManifest` in @obsidion/sdk is the
 * pattern (it recomputes the policy root and rejects any entry that does not reproduce it).
 */
const contractEntry = z.strictObject({
  address: field32.optional(),
  classId: field32,
  meta: z.record(z.string(), z.unknown()).optional(),
})

export type ConfigContractEntry = z.infer<typeof contractEntry>

// Every object is strict: an unrecognized key is a schema bump, not a silent passenger. This is
// also what makes `shared.l2` unrepresentable — every L2 contract is deployed per band.
const sharedL1Schema = z.strictObject({
  // Obsidion deploys and owns the 4337 account factory on every tier. The rest of the L1 surface is
  // either oxide's (token, portal, registry — reached through the manifest pointer) or the bundler's
  // (paymaster, entryPoint), so neither belongs here.
  factory: l1Address,
})

const sharedSchema = z.strictObject({
  l1ChainId: z.int().positive(),
  l1RpcUrl: httpUrl,
  /** Obsidion's own account-service. Oxide's manifest has a same-named field for their resolver-side service; these are different deployments. */
  accountServiceUrl: httpUrl,
  zkmoneyApiUrl: httpUrl,
  /** Origin the wallet composes claim/request links against, e.g. `https://paylink.test.zk.money`. */
  paylinkDomain: httpUrl,
  xmtpEnv: z.enum(["local", "dev", "production"]),
  l1: sharedL1Schema,
})

const bandSchema = z.strictObject({
  rollupVersion: z.string().regex(/^\d+$/, "on-chain rollupVersion as a decimal string"),
  // Per band, never shared: each band is a different rollup.
  nodeUrl: httpUrl,
  // Oxide by pointer, never copied: everything oxide publishes is fetched from its own manifest.
  // `expectedGitSha` is advisory and sits with the pointer it qualifies — a client warns when the
  // live manifest has moved off it, and never adopts.
  oxide: z.strictObject({
    manifestUrl: httpUrl,
    stack: nonEmpty,
    expectedGitSha: fullGitSha.optional(),
  }),
  // Key sets differ per band by design — a band predating a contract simply omits it.
  contracts: z.record(contractName, contractEntry),
  // Hashes, never full vkeys: the circuit is compiled into each app, so served bytes could only
  // match-or-fail against the bundled copy. A hash gives the same cross-app skew detection, and both
  // apps check their bundled vkey against it at boot.
  vkeys: z
    .strictObject({
      zkJwtVkeyHash: field32,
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

  // A band with no contracts tells a consumer nothing it can act on.
  for (const [id, band] of Object.entries(p.bands)) {
    if (Object.keys(band.contracts).length === 0) {
      ctx.issues.push({
        code: "custom",
        message: `band "${id}" has no contracts`,
        input: band.contracts,
        path: ["bands", id, "contracts"],
      })
    }
  }

  // Durable classes serve real users: every endpoint must be https. Ephemeral/sandbox profiles
  // may point at localhost.
  if (p.class !== "ephemeral") {
    const urls: [string, string][] = [
      ["shared.l1RpcUrl", p.shared.l1RpcUrl],
      ["shared.accountServiceUrl", p.shared.accountServiceUrl],
      ["shared.zkmoneyApiUrl", p.shared.zkmoneyApiUrl],
      ["shared.paylinkDomain", p.shared.paylinkDomain],
    ]
    for (const [id, band] of Object.entries(p.bands)) {
      urls.push([`bands.${id}.nodeUrl`, band.nodeUrl])
      urls.push([`bands.${id}.oxide.manifestUrl`, band.oxide.manifestUrl])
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

export function formatProfileIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")
}
