import { z } from "zod"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { assetSymbol, fullGitSha, httpUrl, isoInstant, l1Address, profileId } from "./fields.js"

/**
 * The store serves one document per published version at `profiles/<generation>/<x.y.z>.json` — this
 * shape, carrying that entry alone — and `current.json` beside them, a copy of the live one. The id
 * names the tier + rollup generation, `network` the chain; a new rollup is a NEW generation prefix,
 * never a new version.
 */

/**
 * Shape marker per `versions` entry: an unknown marker parses opaquely and fails typed at
 * resolution ("app update required"), so a pinned consumer keeps booting.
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

const field32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "expected 32-byte 0x-hex value")
const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "expected lowercase SHA-256 value")
const versionProfileUrl = httpUrl.refine(
  (value) => !new URL(value).pathname.endsWith("/current.json"),
  "profile reference must not name mutable current.json",
)

/**
 * Our deployment id, spelled like the `CONTRACT_SERVICE_VERSION` it succeeds; only uniqueness
 * matters — `current`, not ordering, picks the live one.
 */
const versionId = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "version id: x.y.z (no leading zeros)")

export function isConfigVersionId(value: unknown): value is string {
  return versionId.safeParse(value).success
}

const contractName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/, "contract name: camelCase identifier")

const featureId = z.string().min(1)

/** A line of text a wallet shows as it is: bounded, so a document cannot break a layout. */
const words = z.string().min(1).max(80)

/** A paragraph a wallet shows as it is: longer than `words`, still bounded for a layout. */
const prose = z.string().min(1).max(600)

/** A page a user opens from the wallet: https on every network. */
const termsLink = z.strictObject({
  label: words,
  url: httpUrl.refine((url) => url.startsWith("https://"), "must be https"),
})

/** What the wallet calls a holding. */
const holdingWords = z.strictObject({
  /** Names the yield, under the holding's asset. */
  rateName: words,
  /** Tags the holding as new. */
  new: z.boolean().optional(),
  /** Where the yield comes from. */
  yieldFrom: words,
  /** When funds can move back to Main; the wallet adds how long a move takes. */
  moveBack: words,
  /** How risky the holding is, in a few words. */
  risk: words,
  /** Who runs the holding, named in its terms. */
  provider: words,
  /** The provider's terms a move in accepts. */
  terms: z.array(termsLink).min(1).max(4),
})

export type HoldingWords = z.infer<typeof holdingWords>

/** What the wallet calls an investing asset. */
const assetWords = z.strictObject({
  name: words,
  /** What the wallet calls the token, which may differ from the token's own symbol. */
  symbol: assetSymbol,
  about: words,
  /** What the asset is, in one paragraph; a build that reads it shows it in place of `about`. */
  description: prose.optional(),
  /** Where the dollar price comes from. */
  priceFrom: words,
  risk: words,
  /** Who issues the token, named in its terms. */
  provider: words.optional(),
  terms: z.array(termsLink).min(1).max(4).optional(),
})

export type AssetWords = z.infer<typeof assetWords>

/** One pool of a swap path: its fee tier and the token it pays. */
const swapHop = z.strictObject({ fee: z.int().min(1).max(999_999), token: l1Address })

/**
 * An investing asset: `portal`'s token, priced in dollars by `price`. With `base` and
 * `conversion`, it is bought from `base`'s token; without them, it is only deposited and
 * withdrawn. `market` names where its market cap, volume and supply are read; without it, the
 * wallet shows none. `conversion`, `price.kind` and `market.kind` are open, so a kind a later
 * build adds does not fail this parse. The bounds on `path`, `pairs` and `maxSlippageBps` hold
 * for every kind: a kind that needs others carries them under a new key. `pool` is the one pool
 * a conversion that exchanges on a single pool, such as `Curve`, trades it on.
 */
const investPortal = z.strictObject({
  id: featureId,
  portal: l1Address,
  base: l1Address.optional(),
  conversion: z.string().min(1).optional(),
  price: z.looseObject({ kind: z.string().min(1) }),
  market: z.looseObject({ kind: z.string().min(1) }).optional(),
  path: z.array(swapHop).min(1).max(4).optional(),
  maxSlippageBps: z.int().min(1).max(1000).optional(),
  /** Direct pools from the held token to another token, each one hop. */
  pairs: z.array(swapHop).max(4).optional(),
  pool: l1Address.optional(),
})

export type ConfigInvestPortal = z.infer<typeof investPortal>

/**
 * L2 requires `classId` (`address` optional — a class can exist with no instance); L1 is
 * `{address}` alone, a separate shape so an L2 entry cannot omit its class and validate.
 * `meta` is per-contract config, validated fail-closed by its consumer.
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

/** Derived from the class (per link, per user, or once) — the document check rejects an address row. */
export const PER_INSTANCE_CONTRACTS = [
  "paylinkDirect",
  "paylinkEmail",
  "obsidionAccountAlpha",
  "obsidionAccountAlphaTest",
  "linkLocator",
  "noticeboard",
] as const

export type ConfigContractEntry = z.infer<typeof contractEntry>
export type ConfigL1ContractEntry = z.infer<typeof l1ContractEntry>
export type ConfigL2ContractEntry = z.infer<typeof l2ContractEntry>

/** Presence of `classId` separates the two: an L1 entry has no class to verify against. */
export function isL2ContractEntry(entry: ConfigContractEntry): entry is ConfigL2ContractEntry {
  return "classId" in entry
}

// Strict objects everywhere; the one loose shape is an unknown-schema version entry.
const sharedSchema = z.strictObject({
  l1ChainId: z.int().positive(),
  xmtpEnv: z.enum(["local", "dev", "production"]),
  /** The rollup every version here runs on. A different rollup is a different document. */
  rollupVersion: z.string().regex(/^\d+$/, "on-chain rollupVersion as a decimal string"),
  /** The final profile of the generation this one replaced. */
  previousGenerationProfile: versionProfileUrl.nullable().optional(),
})

/**
 * A self-contained snapshot of one deployment; `shared` holds what no deployment can change. The
 * name is the wallet's own version stream, unrelated to oxide's deployment labels.
 */
const versionSchema = z.strictObject({
  /** The shape of this entry — see VERSION_ENTRY_SCHEMA_VERSION. */
  schemaVersion: z.literal(VERSION_ENTRY_SCHEMA_VERSION),
  /** The obsidion commit this deployment was cut from — ours, distinct from `oxide.expectedGitSha`. */
  gitSha: fullGitSha.optional(),
  /** A reference point (ordering, incident timelines), not an audit record. */
  deployedAt: isoInstant,
  nodeUrl: httpUrl,
  l1RpcUrl: httpUrl,
  /** Obsidion's own account-service. Oxide's manifest has a same-named field for their resolver-side service; these are different deployments. */
  accountServiceUrl: httpUrl,
  zkmoneyApiUrl: httpUrl.optional(),
  /** The tier's wallet origin, e.g. `https://wallet.staging.zk.money`. Required, but nothing reads it at runtime: the wallet mints links on its own origin. */
  paylinkDomain: httpUrl,
  // Oxide by pointer, never copied. `expectedGitSha` is optional here but required on mainnet by
  // the document check — a missing pin would degrade the same-sha gate to schema-only.
  oxide: z.strictObject({
    manifestUrl: httpUrl,
    /** The pinned deployment's portal in `<env>.v4.json`. */
    portal: l1Address,
    expectedGitSha: fullGitSha.optional(),
  }),
  /**
   * Display metadata for the wallet's assets: a symbol and a place in the list for the deployment found by portal in
   * `oxide`'s manifest. The deposit tokens come from the pinned forwarding table's rows; an asset only names and
   * orders a row, and adds or removes none. Withdrawals and savings find an asset's deployment by its portal. The
   * wallet token (DAI) is `oxide`'s own deployment, where names and registration live, and no other asset is;
   * `oxide` stays for clients that predate this field.
   */
  assets: z
    .array(
      z.strictObject({
        symbol: assetSymbol,
        portal: l1Address,
        expectedGitSha: fullGitSha.optional(),
      }),
    )
    .optional(),
  /**
   * The holdings the wallet shows, in order: each names a holding feature of `oxide`'s pinned
   * deployment, or a savings portal of `portals`. One the deployment lacks does not show. Absent or
   * empty: none show. Never an Invest id: a client that predates `invest` prunes
   * `portals.invest` and would refuse the whole document.
   */
  holdings: z.array(featureId).optional(),
  /**
   * What each portal of `oxide`'s pinned deployment is to the wallet. `main`: the portals whose
   * tokens the deposit surfaces offer, `oxide.portal` among them. `savings`: each holds `portal`'s
   * token over `base`'s, under an `id` that `holdings` lists it by. A manifest feature of that id
   * supplies its contracts. `invest`: the investing assets, each bought from a Main portal's
   * token when it names one as its `base`. A portal in none shows nowhere, but for the fee
   * token's. Absent: the manifest's features split the rows, and the deposit surfaces offer only
   * the Main rows that `assets` names.
   * `conversion` is open, so a kind a later build adds does not fail this one's parse.
   */
  portals: z
    .strictObject({
      main: z.array(l1Address).min(1),
      savings: z.array(
        z.strictObject({
          id: featureId,
          portal: l1Address,
          base: l1Address,
          conversion: z.string().min(1),
        }),
      ),
      invest: z.array(investPortal).optional(),
    })
    .optional(),
  /** The investing assets the wallet shows, in order, by their `portals.invest` id. */
  invest: z.array(featureId).optional(),
  /**
   * What the wallet calls each holding, by its id: a feature's, or a `portals.savings` entry's. A
   * holding without an entry shows its chain figures alone. Present, it names every listed holding.
   */
  holdingCopy: z.record(featureId, holdingWords).optional(),
  /** What the wallet calls each investing asset, by its id. Present, it names every listed one. */
  investCopy: z.record(featureId, assetWords).optional(),
  /**
   * Exact bytes at `artifacts/<generation>/<version>.json`; absent on profiles predating catalogs.
   * Pre-field clients prune this as an additive version key in their served-profile wire parser;
   * they keep booting with their old artifact behavior but do not gain manifest resolution.
   */
  artifactManifestSha256: sha256.optional(),
  /**
   * The L2 address a registration and a record update name as the recipient of the NamePortal's
   * message, which the ClaimFPC's registration gate reads. Every ClaimFPC of the rollup is
   * configured with it, so it outlives a ClaimFPC redeploy. Absent on versions that predate it.
   */
  namePortalRecipient: field32.optional(),
  /**
   * Both layers, one map. Key sets differ per version by design — a version predating a
   * contract omits it. The OxideAccountFactory is oxide's and lives in their manifest, not here.
   */
  contracts: z.record(contractName, contractEntry),
  /**
   * The zkJWT vkey hash the email paylink claim compared. Nothing writes or reads it now; versions
   * published before still carry it, so the strict version schema still accepts it.
   */
  vkeys: z
    .strictObject({
      zkJwtVkeyHash: field32,
    })
    .optional(),
})

export type ConfigVersion = z.infer<typeof versionSchema>

/** Tolerated at parse; RESOLVING one is the typed failure — "app update required", not "corrupt". */
export type UnknownConfigVersion = { schemaVersion: string } & Record<string, unknown>
export type ConfigVersionEntry = ConfigVersion | UnknownConfigVersion

const ENTRY_SCHEMA_MARKER = /^[1-9]\d*$/

/** Marker grammar alone: a well-formed unknown marker is "app update required", else invalid. */
export function isVersionSchemaMarker(value: unknown): value is string {
  return typeof value === "string" && ENTRY_SCHEMA_MARKER.test(value)
}

/**
 * Full validation, not a marker comparison; takes `unknown` so hand-built junk cannot crash the
 * guard that exists for it.
 */
export function isSupportedVersion(entry: unknown): entry is ConfigVersion {
  return versionSchema.safeParse(entry).success
}

/**
 * Dispatch on the entry's own marker: a supported entry's issues are re-raised with precise paths
 * (kept prunable for the wire path); an unknown marker leaves the entry opaque.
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
  // Sound: supported entries validated against versionSchema; unknown ones are the loose envelope.
  .transform((entry) => entry as ConfigVersionEntry)

const baseSchema = z.strictObject({
  profileId,
  network: z.enum(PROFILE_NETWORKS),
  publishedAt: isoInstant,
  expiresAt: isoInstant.optional(),
  /** Commit the DOCUMENT was published from (the publish CLI stamps it); versions carry their own. */
  gitSha: fullGitSha.optional(),
  shared: sharedSchema,
  /**
   * The live version — named, not inferred, so rollback and prepublication stay expressible.
   * Append-only is operator POLICY, not enforcement. Must name a key of
   * `versions` (checked below).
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
      message: `current "${p.current}" is not a version in this document (${Object.keys(
        p.versions,
      ).join(", ")})`,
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
    if (Object.keys(version.contracts).length === 0) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" has no contracts`,
        input: version.contracts,
        path: ["versions", id, "contracts"],
      })
    }
    // Either union branch can smuggle an address in — read the parsed entry, not the branch.
    for (const name of PER_INSTANCE_CONTRACTS) {
      const entry = version.contracts[name]
      if (entry && "address" in entry && entry.address !== undefined) {
        ctx.issues.push({
          code: "custom",
          message:
            `version "${id}" states an address for "${name}" — a per-instance contract is ` +
            `derived from its class and carries no fleet-wide address`,
          input: entry,
          path: ["versions", id, "contracts", name, "address"],
        })
      }
    }
    // Omitting the pin would degrade the mainnet same-sha gate to schema-only; the 40-zero sha
    // stays the sentinel and fails closed at the manifest gate, not here.
    if (p.network === "mainnet" && !version.oxide.expectedGitSha) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" has no oxide.expectedGitSha — a mainnet document must pin the oxide cut`,
        input: version.oxide,
        path: ["versions", id, "oxide", "expectedGitSha"],
      })
    }
    const flag = (message: string, input: unknown, ...path: (string | number)[]) =>
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" ${message}`,
        input,
        path: ["versions", id, ...path],
      })
    const investIds = version.portals?.invest?.map((entry) => entry.id)
    if (version.portals) {
      const { main, savings, invest = [] } = version.portals
      const refuse = (message: string, ...path: (string | number)[]) =>
        flag(message, version.portals, "portals", ...path)
      const own = savings.find((entry) => entry.portal.toLowerCase() === entry.base.toLowerCase())
      if (own) refuse(`names the savings portal ${own.id} over itself`)
      const ids = savings.map((entry) => entry.id)
      const twice = ids.find((entry, i) => ids.indexOf(entry) !== i)
      if (twice !== undefined) refuse(`names two savings portals ${twice}`)
      const mains = new Set(main.map((portal) => portal.toLowerCase()))
      if (!mains.has(version.oxide.portal.toLowerCase()))
        refuse("leaves oxide.portal out of portals.main")
      const both = savings.find((entry) => mains.has(entry.portal.toLowerCase()))
      if (both) refuse(`lists the portal ${both.portal} as Main and as savings`)
      const savingsPortals = new Set(savings.map((entry) => entry.portal.toLowerCase()))
      invest.forEach((entry, i) => {
        const portal = entry.portal.toLowerCase()
        const base = entry.base?.toLowerCase()
        const swap = (["conversion", "path", "maxSlippageBps", "pairs", "pool"] as const).find(
          (key) => entry[key] !== undefined,
        )
        if (base === undefined && swap !== undefined)
          refuse(`gives ${entry.id} a ${swap} and no base to buy it from`, "invest", i, swap)
        if (base !== undefined && entry.conversion === undefined)
          refuse(`buys ${entry.id} from a base with no conversion`, "invest", i, "conversion")
        if (invest.findIndex((other) => other.id === entry.id) !== i)
          refuse(`names two Invest portals ${entry.id}`, "invest", i, "id")
        if (ids.includes(entry.id))
          refuse(`names ${entry.id} as savings and as Invest`, "invest", i, "id")
        if (portal === base)
          refuse(`names the Invest portal ${entry.id} over itself`, "invest", i, "base")
        if (mains.has(portal))
          refuse(`lists the portal ${entry.portal} as Main and as Invest`, "invest", i, "portal")
        if (savingsPortals.has(portal))
          refuse(`lists the portal ${entry.portal} as savings and as Invest`, "invest", i, "portal")
        if (invest.findIndex((other) => other.portal.toLowerCase() === portal) !== i)
          refuse(`lists the portal ${entry.portal} as two Invest assets`, "invest", i, "portal")
        if (base !== undefined && !mains.has(base))
          refuse(
            `buys ${entry.id} from ${entry.base}, which portals.main does not name`,
            "invest",
            i,
            "base",
          )
      })
      const holdings = version.holdings ?? []
      const unnamed = holdings.findIndex((holding) => !ids.includes(holding))
      const holding = holdings[unnamed]
      if (holding !== undefined && investIds?.includes(holding))
        flag(
          `lists the Invest asset ${holding} as a holding, ` +
            "which a client that predates Invest refuses",
          holdings,
          "holdings",
          unnamed,
        )
      else if (holding !== undefined)
        refuse(`lists the holding ${holding}, which portals.savings does not name`)
    }
    if (version.invest) {
      if (!investIds) flag("lists invest with no portals.invest", version.invest, "invest")
      else
        version.invest.forEach((asset, i, listed) => {
          if (listed.indexOf(asset) !== i)
            flag(`lists the Invest asset ${asset} twice`, version.invest, "invest", i)
          if (!investIds.includes(asset))
            flag(
              `lists the Invest asset ${asset}, which portals.invest does not name`,
              version.invest,
              "invest",
              i,
            )
        })
    }
    if (version.invest && version.investCopy) {
      for (const asset of new Set(version.invest)) {
        if (Object.hasOwn(version.investCopy, asset)) continue
        flag(
          `lists the Invest asset ${asset} with no words in investCopy`,
          version.investCopy,
          "investCopy",
        )
      }
    }
    if (version.holdings && version.holdingCopy) {
      for (const holding of version.holdings) {
        if (Object.hasOwn(version.holdingCopy, holding)) continue
        ctx.issues.push({
          code: "custom",
          message: `version "${id}" lists the holding ${holding} with no words in holdingCopy`,
          input: version.holdingCopy,
          path: ["versions", id, "holdingCopy"],
        })
      }
    }
    const assets = version.assets ?? []
    const isOxides = (portal: string) => portal.toLowerCase() === version.oxide.portal.toLowerCase()
    const walletToken = assets.find((asset) => asset.symbol === WALLET_TOKEN_SYMBOL)
    if (version.assets && !(walletToken && isOxides(walletToken.portal))) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" lists no ${WALLET_TOKEN_SYMBOL} asset at oxide's own deployment (${version.oxide.portal})`,
        input: version.assets,
        path: ["versions", id, "assets"],
      })
    }
    const symbols = new Set<string>()
    const portals = new Set<string>()
    assets.forEach((asset, index) => {
      const at = (field: string) => ["versions", id, "assets", index, field]
      const issue = (message: string, field: string) =>
        ctx.issues.push({
          code: "custom",
          message: `version "${id}" ${message}`,
          input: asset,
          path: at(field),
        })
      if (symbols.has(asset.symbol)) issue(`lists the ${asset.symbol} asset twice`, "symbol")
      if (portals.has(asset.portal.toLowerCase()))
        issue(`lists the portal ${asset.portal} for two assets`, "portal")
      symbols.add(asset.symbol)
      portals.add(asset.portal.toLowerCase())
      if (asset.symbol !== WALLET_TOKEN_SYMBOL && isOxides(asset.portal))
        issue(
          `puts ${asset.symbol} at oxide's own deployment, which is ${WALLET_TOKEN_SYMBOL}'s`,
          "portal",
        )
      if (p.network === "mainnet" && !asset.expectedGitSha)
        issue(
          `has no expectedGitSha for ${asset.symbol} — a mainnet document must pin the oxide cut`,
          "expectedGitSha",
        )
      if (isOxides(asset.portal) && asset.expectedGitSha !== version.oxide.expectedGitSha)
        issue(`pins ${asset.symbol} to oxide's deployment at another oxide cut`, "expectedGitSha")
    })
  }

  // Every network but sandbox serves real users, so every endpoint must be https — keyed on
  // `network` so a document cannot opt itself out via a self-declared tier.
  if (p.network !== "sandbox") {
    const urls: [string, string][] = []
    if (p.shared.previousGenerationProfile) {
      urls.push(["shared.previousGenerationProfile", p.shared.previousGenerationProfile])
    }
    for (const [id, version] of Object.entries(p.versions)) {
      if (!isSupportedVersion(version)) continue
      urls.push([`versions.${id}.nodeUrl`, version.nodeUrl])
      urls.push([`versions.${id}.l1RpcUrl`, version.l1RpcUrl])
      urls.push([`versions.${id}.accountServiceUrl`, version.accountServiceUrl])
      if (version.zkmoneyApiUrl) urls.push([`versions.${id}.zkmoneyApiUrl`, version.zkmoneyApiUrl])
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
