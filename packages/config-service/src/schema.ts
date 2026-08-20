import { z } from "zod"

/**
 * One document per profile, stored at `profiles/<profileId>.json` with filename == profileId. The
 * profile id names the deployment tier and the rollup generation it runs on (`staging-v5`); the
 * `network` enum names the chain, and is closed so a preview env cannot side-step mainnet
 * fail-closed logic by inventing a network value.
 *
 * A migration onto a new rollup is a new document (`staging-v6`), never a new version inside this
 * one — which is why `rollupVersion` sits in `shared`. Within a document versions accumulate and
 * `current` names the live one, so a consumer keeps the same document URL across deployment
 * cutovers; only a rollup migration selects a different document.
 */

/**
 * The version-entry shape, marked on each entry: the `versions` map is append-only across
 * deployments, so one document can come to hold entries of different shapes, and a reader must be
 * able to tell per entry whether it speaks that shape. An entry marked with a schema this build
 * does not know parses opaquely and fails only when resolved — with a typed error a consumer can
 * render as "app update required" — so a consumer pinned to an older entry keeps booting after the
 * entry shape moves on.
 *
 * The envelope deliberately carries no marker of its own: additive envelope growth is absorbed by
 * the wire path's unknown-key pruning, and an envelope a build cannot parse is fatal with or
 * without one — a marker there would version an error message, not a behavior.
 */
export const VERSION_ENTRY_SCHEMA_VERSION = "1"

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
/**
 * For fields compared by instant equality (Date.parse, millisecond-resolution): admit only what
 * the comparator can distinguish, or two admitted values could compare equal while differing.
 */
const isoInstantMs = isoInstant.refine(
  (v) => !/\.\d{4,}/.test(v),
  "at most millisecond precision",
)
const httpUrl = z.url({ protocol: /^https?$/ })

const profileId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "profileId: lowercase alphanumeric + dashes, max 64 chars")
/**
 * Our own deployment identifier, not the aztec generation — that is in the profile id. Spelled like
 * `CONTRACT_SERVICE_VERSION`, which it succeeds (the continuity rationale lives in DESIGN.md §5.3).
 *
 * Ids need only be unique — `current` names the live one, so nothing sorts them. Leading zeros are
 * refused: `0.0.3` and `0.0.03` would be two keys a reader cannot tell apart, and indistinguishable
 * keys are precisely what uniqueness is for. No prerelease or build metadata — this is an
 * identifier, not a semver compatibility claim, and a suffix would invite meaning nothing reads.
 */
const versionId = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "version id: x.y.z (no leading zeros)")
const contractName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/, "contract name: camelCase identifier")

/**
 * One entry per contract the wallet needs to know about, on either layer.
 *
 * On L2, `classId` is required and `address` is not: a contract can have a class without a
 * single deployed instance (paylinks are deployed per link, alphaAccount per user), but an entry
 * with no class is an entry the wallet cannot verify. For the per-instance names themselves the
 * document check goes further and rejects an address outright (PER_INSTANCE_CONTRACTS). On L1
 * the reverse holds — there is no class to verify, only a deployed address — so the two shapes
 * are separate rather than one shape with everything optional, which would let an L2 entry omit
 * its class and still validate.
 *
 * The address widths tell them apart on their own: 20 bytes is L1, 32 is L2.
 *
 * Wallets enforce the served L2 class. The trust model is document authority: a consumer verifies
 * identity (its expected profileId and network) and the served document is then the authority for
 * its content — the store's writer already controls the addresses on every tier, so enforcing the
 * class grants no authority they lack. Mobile alone additionally requires a mainnet document's
 * oxide pointer to equal its baked pair.
 *
 * `meta` is the deliberate exception to strict-object-everywhere: it is per-contract config with no
 * other home, and its shape is owned by whoever consumes it, not by this schema. Consumers must
 * validate their own payload fail-closed — `parseClaimFpcPolicyManifest` in @obsidion/sdk is the
 * pattern (it recomputes the policy root and rejects any entry that does not reproduce it).
 */
const l1ContractEntry = z.strictObject({
  address: l1Address,
})

const l2ContractEntry = z.strictObject({
  address: field32.optional(),
  classId: field32,
  meta: z.record(z.string(), z.unknown()).optional(),
})

const contractEntry = z.union([l1ContractEntry, l2ContractEntry])

/**
 * Contracts with no fleet-wide deployment: every link derives its own escrow and every user their
 * own account from the class, client-side. An address row on one is a category error — there is no
 * instance it could truthfully name, and a consumer could resolve and act on it — so the document
 * check rejects it outright.
 */
export const PER_INSTANCE_CONTRACTS = ["paylinkDirect", "paylinkEmail", "alphaAccount"] as const

export type ConfigContractEntry = z.infer<typeof contractEntry>
export type ConfigL1ContractEntry = z.infer<typeof l1ContractEntry>
export type ConfigL2ContractEntry = z.infer<typeof l2ContractEntry>

/** Presence of `classId` separates the two: an L1 entry has no class to verify against. */
export function isL2ContractEntry(entry: ConfigContractEntry): entry is ConfigL2ContractEntry {
  return "classId" in entry
}

// Every object this build reads is strict: an unrecognized key is a schema bump, not a silent
// passenger. The one deliberate loose shape is a version entry of a schema this build does not
// know — see versionEntrySchema.
const sharedSchema = z.strictObject({
  l1ChainId: z.int().positive(),
  xmtpEnv: z.enum(["local", "dev", "production"]),
  /** The rollup every version here runs on. A different rollup is a different document. */
  rollupVersion: z.string().regex(/^\d+$/, "on-chain rollupVersion as a decimal string"),
})

/**
 * A version is a self-contained snapshot of one deployment: everything that can move between
 * deployments lives here, so reading an older version tells you what it actually shipped with
 * rather than borrowing whatever the current one uses. `shared` holds what no deployment on the
 * profile can change: the chain id, which is pinned to `network`; the rollup, which is what the
 * document is scoped to; and the messaging network, which is enumerated but not pinned — nothing
 * stops a testnet profile naming `production` there.
 *
 * The name collides with the oxide manifest's own `versions` map, which keys oxide's stack. They
 * are different axes: `oxide.stack` is the key into theirs.
 */
const versionSchema = z.strictObject({
  /** The shape of this entry — see VERSION_ENTRY_SCHEMA_VERSION. */
  schemaVersion: z.literal(VERSION_ENTRY_SCHEMA_VERSION),
  /** The obsidion commit this deployment was cut from — ours, distinct from `oxide.expectedGitSha`. */
  gitSha: fullGitSha.optional(),
  /**
   * When this deployment happened, as a reference point rather than a measurement: good enough to
   * order deployments and anchor an incident timeline, not an audit record. A version backfilled
   * from per-contract deploy records is approximate by construction — the record was written per
   * contract, idempotently, so its contracts share no single instant. Pairs with `gitSha`: the
   * commit and the when.
   */
  deployedAt: isoInstant,
  nodeUrl: httpUrl,
  l1RpcUrl: httpUrl,
  /** Obsidion's own account-service. Oxide's manifest has a same-named field for their resolver-side service; these are different deployments. */
  accountServiceUrl: httpUrl,
  zkmoneyApiUrl: httpUrl,
  /** Origin the wallet composes claim/request links against, e.g. `https://paylink.test.zk.money`. */
  paylinkDomain: httpUrl,
  // Oxide by pointer, never copied: everything oxide publishes is fetched from its own manifest.
  // `expectedGitSha` sits with the pointer it qualifies: drift from the live manifest is a warning
  // off mainnet and fatal on it. Optional in the field, but the document check requires it on
  // mainnet documents — a missing pin there would silently degrade the same-sha gate to
  // schema-only.
  oxide: z.strictObject({
    manifestUrl: httpUrl,
    stack: nonEmpty,
    expectedGitSha: fullGitSha.optional(),
    /**
     * The `timestamp` of the manifest entry this deployment was pinned against — the entry
     * identity a git sha cannot be, since oxide has redeployed one commit with an entirely
     * different address set. Publish-stamps are unique per publish and entries are immutable, so
     * any change to the live entry moves this value. It moves on a content-identical republish
     * too: a mismatch means "published since pinned", and telling a republish from a new
     * deployment is the operator's comparison to make. Chosen as the pin because oxide already
     * emits it — there is no canonical form for us to maintain.
     *
     * Three readers. CI's drift guard alerts on a mismatch. The sandbox host refuses to serve a
     * manifest the profile's pin no longer matches — the one reader that can block anything, and
     * only the local manifest route, with regeneration as the remedy. Every consumer's profile
     * fetch runs a fire-and-forget advisory that warns locally and never fails or delays a boot;
     * it is identity-gated (see FetchProfileOptions) so the document-named URL is never fetched
     * for a document the caller is about to reject. Required so a document cannot silently opt
     * out; the epoch instant is the defined sentinel for "no producer has recorded this yet",
     * which readers skip or report informationally rather than compare.
     */
    expectedEntryTimestamp: isoInstantMs,
  }),
  /**
   * Both layers, one map. Obsidion deploys and owns the 4337 `accountFactory` on L1; the rest of
   * the L1 surface is either oxide's (token, portal, registry — reached through the manifest
   * pointer) or the bundler's (paymaster, entryPoint), so neither appears here.
   *
   * Key sets differ per version by design — a version predating a contract simply omits it.
   */
  contracts: z.record(contractName, contractEntry),
  /**
   * Hashes, never full vkeys: the circuit is compiled into each app, so served bytes could only
   * match-or-fail against the bundled copy anyway.
   *
   * Reported, never bound. `PaylinkEmail` takes `vkey_hash` as a parameter and stores it in the
   * escrow note, so what a deposit commits to is the depositor's own bundled hash — which means the
   * skew that breaks a claim is between two clients, not between a client and the chain, and no
   * client can see it alone. This is the only place a client learns what the rest of the fleet
   * compiled. A client that bound the served value instead of its own would let a bad document mint
   * notes nobody can claim, so consumers compare and warn; they never adopt.
   *
   * Omit the block rather than serving a zero hash. Absent means "no claim made" and skips the
   * comparison; a present zero is a claim that nothing hashes to, and reports skew against every
   * client that reads it.
   */
  vkeys: z
    .strictObject({
      zkJwtVkeyHash: field32,
    })
    .optional(),
})

export type ConfigVersion = z.infer<typeof versionSchema>

/**
 * An entry marked with a schema this build does not speak. Tolerated at parse so the document —
 * and every entry this build does speak — stays consumable; resolving one is the failure, typed
 * so a consumer can say "app update required" rather than "corrupt" (see `resolveVersion`).
 */
export type UnknownConfigVersion = { schemaVersion: string } & Record<string, unknown>
export type ConfigVersionEntry = ConfigVersion | UnknownConfigVersion

const ENTRY_SCHEMA_MARKER = /^[1-9]\d*$/

/**
 * The marker grammar on its own, for classifying what full validation rejected: a well-formed
 * marker this build does not know is "app update required", anything else is just invalid.
 */
export function isVersionSchemaMarker(value: unknown): value is string {
  return typeof value === "string" && ENTRY_SCHEMA_MARKER.test(value)
}

/**
 * True only for an entry this build can actually read — full shape validation, not a marker
 * comparison, because the marker alone must not certify a shape nothing validated. Takes
 * `unknown` so the junk a hand-built profile can hold in a slot cannot crash the guard that
 * exists for it; parser output passes by construction (and re-validates trivially).
 */
export function isSupportedVersion(entry: unknown): entry is ConfigVersion {
  return versionSchema.safeParse(entry).success
}

/**
 * Dispatch on the entry's own marker. A supported entry must satisfy the full strict shape, and
 * its issues are re-raised as this object's own so they keep their precise paths — which also
 * keeps unrecognized-key issues prunable for the wire path in client.ts. An unknown marker makes
 * the entry opaque: nothing beyond the marker's grammar is validated, because nothing beyond it
 * is known.
 */
const versionEntrySchema = z
  .looseObject({
    schemaVersion: z
      .string()
      .regex(ENTRY_SCHEMA_MARKER, "version entry schemaVersion: a positive decimal string"),
  })
  .check((ctx) => {
    if (ctx.value.schemaVersion !== VERSION_ENTRY_SCHEMA_VERSION) return
    const parsed = versionSchema.safeParse(ctx.value)
    if (parsed.success) return
    // A finalized issue is a valid raw issue at runtime; the types differ only in optionality.
    for (const issue of parsed.error.issues) ctx.issues.push(issue as z.core.$ZodRawIssue)
  })
  // Sound by the check above: a supported entry validated against versionSchema, an unknown one
  // is exactly the loose envelope.
  .transform((entry) => entry as ConfigVersionEntry)

const baseSchema = z.strictObject({
  profileId,
  network: z.enum(PROFILE_NETWORKS),
  publishedAt: isoInstant,
  expiresAt: isoInstant.optional(),
  /**
   * The commit the DOCUMENT was published from; the publish CLI stamps it. Each version carries
   * its own `gitSha` for the deployment it describes, which is a different question.
   */
  gitSha: fullGitSha.optional(),
  shared: sharedSchema,
  /**
   * The live version. Named, not inferred: version ids order fine, but under a branching id space
   * the maximum stops coinciding with the newest publication — a backport to an older line would
   * be shadowed by a higher id, and nothing in the document would look wrong. Naming it also makes
   * rollback and prepublication expressible at all: `current` may point anywhere in the map, so a
   * bad version is left in place and pointed away from rather than deleted or out-numbered.
   *
   * A cutover is therefore an appended version plus a moved pointer. The map is append-only by
   * operator policy, not by enforcement: nothing here or in the publisher compares a candidate
   * against the previously published document, so removing or rewriting an old version validates.
   * A consumer pinning an explicit version relies on that policy holding. `current` must name a
   * key of `versions` — see the check below, which keeps the pointer from lying about its own
   * document.
   */
  current: versionId,
  versions: z.record(versionId, versionEntrySchema),
})

export const configProfileSchema = baseSchema.check((ctx) => {
  const p = ctx.value

  if (Object.keys(p.versions).length === 0) {
    ctx.issues.push({
      code: "custom",
      message: "versions must not be empty",
      input: p.versions,
      path: ["versions"],
    })
  }
  // Object.hasOwn, not `in`: a `current` of "constructor" must not resolve through the prototype.
  if (!Object.hasOwn(p.versions, p.current)) {
    ctx.issues.push({
      code: "custom",
      message: `current "${p.current}" is not a version in this document (${Object.keys(p.versions).join(", ")})`,
      input: p.current,
      path: ["current"],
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
  if (p.expiresAt && Date.parse(p.expiresAt) <= Date.parse(p.publishedAt)) {
    ctx.issues.push({
      code: "custom",
      message: "expiresAt must be after publishedAt",
      input: p.expiresAt,
      path: ["expiresAt"],
    })
  }

  for (const [id, version] of Object.entries(p.versions)) {
    // Shape rules apply to shapes this build knows; an unknown-schema entry is opaque here.
    if (!isSupportedVersion(version)) continue
    // A version with no contracts tells a consumer nothing it can act on.
    if (Object.keys(version.contracts).length === 0) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" has no contracts`,
        input: version.contracts,
        path: ["versions", id, "contracts"],
      })
    }
    // Per-instance rows are class-only; either union branch can smuggle an address in, so the
    // check reads the parsed entry rather than trusting the branch it landed on.
    for (const name of PER_INSTANCE_CONTRACTS) {
      const entry = version.contracts[name]
      if (entry && "address" in entry && entry.address !== undefined) {
        ctx.issues.push({
          code: "custom",
          message:
            `version "${id}" states an address for "${name}" — a per-instance contract is ` +
            `derived from its class per link or per user and carries no fleet-wide address`,
          input: entry,
          path: ["versions", id, "contracts", name, "address"],
        })
      }
    }
    // Obsidion deploys the account factory on every tier and a wallet cannot onboard without it,
    // so its absence is a broken document rather than a version that predates it. The entry shapes
    // are structurally disjoint but the map does not bind names to layers, so state the layer here.
    const factory = version.contracts.accountFactory
    if (!factory || isL2ContractEntry(factory)) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" must carry an L1 accountFactory entry ({ address })`,
        input: factory,
        path: ["versions", id, "contracts", "accountFactory"],
      })
    } else if (/^0x0{40}$/i.test(factory.address)) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" accountFactory is the zero address`,
        input: factory.address,
        path: ["versions", id, "contracts", "accountFactory", "address"],
      })
    }
    // Mainnet consumers compare the live manifest's gitSha to this pin fatally; a document that
    // omitted it would silently degrade that gate to schema-only. Presence is what the document
    // owes — the 40-zero sha stays the not-yet-recorded sentinel, and a boot against it fails
    // closed at the manifest gate rather than here.
    if (p.network === "mainnet" && !version.oxide.expectedGitSha) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" has no oxide.expectedGitSha — a mainnet document must pin the oxide cut`,
        input: version.oxide,
        path: ["versions", id, "oxide", "expectedGitSha"],
      })
    }
  }

  // Every network but sandbox serves real users over the public internet, so every endpoint must be
  // https. Keying this on `network` rather than a self-declared tier means a document cannot opt
  // itself out.
  if (p.network !== "sandbox") {
    const urls: [string, string][] = []
    for (const [id, version] of Object.entries(p.versions)) {
      if (!isSupportedVersion(version)) continue
      urls.push([`versions.${id}.nodeUrl`, version.nodeUrl])
      urls.push([`versions.${id}.l1RpcUrl`, version.l1RpcUrl])
      urls.push([`versions.${id}.accountServiceUrl`, version.accountServiceUrl])
      urls.push([`versions.${id}.zkmoneyApiUrl`, version.zkmoneyApiUrl])
      urls.push([`versions.${id}.paylinkDomain`, version.paylinkDomain])
      urls.push([`versions.${id}.oxide.manifestUrl`, version.oxide.manifestUrl])
    }
    for (const [path, url] of urls) {
      if (!url.startsWith("https://")) {
        ctx.issues.push({
          code: "custom",
          message: `${path} must be https on a ${p.network} profile`,
          input: url,
          path: path.split("."),
        })
      }
    }
  }
})

export type ConfigProfile = z.infer<typeof configProfileSchema>

export function parseConfigProfile(data: unknown): ConfigProfile {
  return configProfileSchema.parse(data)
}

export function formatProfileIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("\n")
}
