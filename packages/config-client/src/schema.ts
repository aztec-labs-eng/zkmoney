import { z } from "zod"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { assetSymbol, fullGitSha, httpUrl, isoInstant, l1Address, profileId } from "./fields.js"

export const VERSION_ENTRY_SCHEMA_VERSION = "1"

export const PROFILE_NETWORKS = ["sandbox", "testnet", "mainnet"] as const
export type ProfileNetwork = (typeof PROFILE_NETWORKS)[number]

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

const words = z.string().min(1).max(80)

const prose = z.string().min(1).max(600)

const termsLink = z.strictObject({
  label: words,
  url: httpUrl.refine((url) => url.startsWith("https://"), "must be https"),
})

const holdingWords = z.strictObject({
  rateName: words,
  new: z.boolean().optional(),
  yieldFrom: words,
  moveBack: words,
  risk: words,
  provider: words,
  terms: z.array(termsLink).min(1).max(4),
})

export type HoldingWords = z.infer<typeof holdingWords>

const assetWords = z.strictObject({
  name: words,
  symbol: assetSymbol,
  about: words,
  description: prose.optional(),
  priceFrom: words,
  risk: words,
  provider: words.optional(),
  terms: z.array(termsLink).min(1).max(4).optional(),
})

export type AssetWords = z.infer<typeof assetWords>

const swapHop = z.strictObject({ fee: z.int().min(1).max(999_999), token: l1Address })

const investPortal = z.strictObject({
  id: featureId,
  portal: l1Address,
  base: l1Address.optional(),
  conversion: z.string().min(1).optional(),
  price: z.looseObject({ kind: z.string().min(1) }),
  market: z.looseObject({ kind: z.string().min(1) }).optional(),
  path: z.array(swapHop).min(1).max(4).optional(),
  maxSlippageBps: z.int().min(1).max(1000).optional(),
  pairs: z.array(swapHop).max(4).optional(),
  pool: l1Address.optional(),
})

export type ConfigInvestPortal = z.infer<typeof investPortal>

const l1ContractEntry = z.strictObject({
  address: l1Address,
})

const l2ContractEntry = z.strictObject({
  address: field32.optional(),
  classId: field32,
  meta: z.record(z.string(), z.unknown()).optional(),
})

const contractEntry = z.union([l1ContractEntry, l2ContractEntry])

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

export function isL2ContractEntry(entry: ConfigContractEntry): entry is ConfigL2ContractEntry {
  return "classId" in entry
}

const sharedSchema = z.strictObject({
  l1ChainId: z.int().positive(),
  xmtpEnv: z.enum(["local", "dev", "production"]),
  rollupVersion: z.string().regex(/^\d+$/, "on-chain rollupVersion as a decimal string"),
  previousGenerationProfile: versionProfileUrl.nullable().optional(),
})

const versionSchema = z.strictObject({
  schemaVersion: z.literal(VERSION_ENTRY_SCHEMA_VERSION),
  gitSha: fullGitSha.optional(),
  deployedAt: isoInstant,
  nodeUrl: httpUrl,
  l1RpcUrl: httpUrl,
  accountServiceUrl: httpUrl,
  zkmoneyApiUrl: httpUrl.optional(),
  paylinkDomain: httpUrl,
  oxide: z.strictObject({
    manifestUrl: httpUrl,
    portal: l1Address,
    expectedGitSha: fullGitSha.optional(),
  }),
  assets: z
    .array(
      z.strictObject({
        symbol: assetSymbol,
        portal: l1Address,
        expectedGitSha: fullGitSha.optional(),
      }),
    )
    .optional(),
  holdings: z.array(featureId).optional(),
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
  invest: z.array(featureId).optional(),
  holdingCopy: z.record(featureId, holdingWords).optional(),
  investCopy: z.record(featureId, assetWords).optional(),
  artifactManifestSha256: sha256.optional(),
  contracts: z.record(contractName, contractEntry),
  vkeys: z
    .strictObject({
      zkJwtVkeyHash: field32,
    })
    .optional(),
})

export type ConfigVersion = z.infer<typeof versionSchema>

export type UnknownConfigVersion = { schemaVersion: string } & Record<string, unknown>
export type ConfigVersionEntry = ConfigVersion | UnknownConfigVersion

const ENTRY_SCHEMA_MARKER = /^[1-9]\d*$/

export function isVersionSchemaMarker(value: unknown): value is string {
  return typeof value === "string" && ENTRY_SCHEMA_MARKER.test(value)
}

export function isSupportedVersion(entry: unknown): entry is ConfigVersion {
  return versionSchema.safeParse(entry).success
}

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
    for (const issue of parsed.error.issues) ctx.issues.push(issue as z.core.$ZodRawIssue)
  })
  .transform((entry) => entry as ConfigVersionEntry)

const baseSchema = z.strictObject({
  profileId,
  network: z.enum(PROFILE_NETWORKS),
  publishedAt: isoInstant,
  expiresAt: isoInstant.optional(),
  gitSha: fullGitSha.optional(),
  shared: sharedSchema,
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
    if (!isSupportedVersion(version)) continue
    if (Object.keys(version.contracts).length === 0) {
      ctx.issues.push({
        code: "custom",
        message: `version "${id}" has no contracts`,
        input: version.contracts,
        path: ["versions", id, "contracts"],
      })
    }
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
