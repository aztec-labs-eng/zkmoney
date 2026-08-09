import { readFileSync, writeFileSync } from "fs"
import { resolve } from "path"
import { fileURLToPath } from "url"
import { type ConfigBand, type ConfigProfile, parseConfigProfile } from "./schema.ts"

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const FIELD = /^0x[0-9a-fA-F]{64}$/

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requiredRecord(value: unknown, name: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`deployment ledger: missing ${name}`)
  return value
}

export interface ReconcileProfileOptions {
  profile: ConfigProfile
  ledger: unknown
  contractVersion: string
  network: "sandbox" | "testnet" | "mainnet"
  bandId: string
}

/**
 * Project the client-safe subset of the legacy deployed-contracts registry into one config band.
 * The registry remains a deployment checkpoint during migration; a published config profile is
 * the public read model. Empty legacy slots are rejected rather than carried forward.
 */
export function reconcileProfileFromLedger(options: ReconcileProfileOptions): ConfigProfile {
  const ledger = requiredRecord(options.ledger, "root")
  const version = requiredRecord(ledger[options.contractVersion], `version ${options.contractVersion}`)
  const existingBand = options.profile.bands[options.bandId]
  if (!existingBand) throw new Error(`profile ${options.profile.profileId} has no band ${options.bandId}`)

  const l2: Record<string, string> = {}
  const artifactHashes: Record<string, string> = {}
  for (const [name, entry] of Object.entries(version)) {
    if (name === "l1Addresses" || !isRecord(entry)) continue
    const address = isRecord(entry.address) ? entry.address[options.network] : undefined
    if (typeof address !== "string" || !FIELD.test(address)) continue
    l2[name] = address
    if (typeof entry.artifactHash === "string" && FIELD.test(entry.artifactHash)) {
      artifactHashes[name] = entry.artifactHash
    }
  }
  if (Object.keys(l2).length === 0) {
    throw new Error(`deployment ledger: version ${options.contractVersion} has no deployed ${options.network} L2 contracts`)
  }

  // Older ledger versions keep L1 addresses at the root, where they are not tied to a
  // rollup band. Never let those overwrite a band's portal. If a deploy records a complete
  // network-specific L1 section in its own version, it is safe to project that too.
  const versionL1Record = isRecord(version.l1Addresses) ? version.l1Addresses[options.network] : undefined
  const versionL1 =
    isRecord(versionL1Record) &&
    typeof versionL1Record.token === "string" &&
    L1_ADDRESS.test(versionL1Record.token) &&
    typeof versionL1Record.portal === "string" &&
    L1_ADDRESS.test(versionL1Record.portal)
    ? {
        token: versionL1Record.token,
        portal: versionL1Record.portal,
        ...(typeof versionL1Record.factory === "string" && L1_ADDRESS.test(versionL1Record.factory)
          ? { factory: versionL1Record.factory }
          : {}),
        ...(typeof versionL1Record.paymaster === "string" && L1_ADDRESS.test(versionL1Record.paymaster)
          ? { paymaster: versionL1Record.paymaster }
          : {}),
      }
    : undefined
  const nextSharedL1 = versionL1
    ? { token: versionL1.token, ...(versionL1.factory ? { factory: versionL1.factory } : {}), ...(versionL1.paymaster ? { paymaster: versionL1.paymaster } : {}) }
    : options.profile.shared.l1
  const band: ConfigBand = {
    ...existingBand,
    l1: versionL1 ? { ...existingBand.l1, portal: versionL1.portal } : existingBand.l1,
    l2,
    artifactHashes,
  }

  return parseConfigProfile({
    ...options.profile,
    shared: { ...options.profile.shared, l1: nextSharedL1 },
    bands: { ...options.profile.bands, [options.bandId]: band },
  })
}

function parseArgs(argv: string[]) {
  let profilePath: string | undefined
  let ledgerPath: string | undefined
  let contractVersion: string | undefined
  let network: ReconcileProfileOptions["network"] | undefined
  let bandId: string | undefined
  let outputPath: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--profile") profilePath = argv[++i]
    else if (arg === "--ledger") ledgerPath = argv[++i]
    else if (arg === "--version") contractVersion = argv[++i]
    else if (arg === "--network") network = argv[++i] as ReconcileProfileOptions["network"]
    else if (arg === "--band") bandId = argv[++i]
    else if (arg === "--out") outputPath = argv[++i]
    else throw new Error(`unknown argument: ${arg}`)
  }
  if (!profilePath || !ledgerPath || !contractVersion || !network || !bandId) {
    throw new Error("--profile, --ledger, --version, --network, and --band are required")
  }
  if (!(["sandbox", "testnet", "mainnet"] as string[]).includes(network)) throw new Error(`invalid network ${network}`)
  return { profilePath, ledgerPath, contractVersion, network, bandId, outputPath }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const profile = parseConfigProfile(JSON.parse(readFileSync(args.profilePath, "utf8")))
  const profileNext = reconcileProfileFromLedger({
    profile,
    ledger: JSON.parse(readFileSync(args.ledgerPath, "utf8")),
    contractVersion: args.contractVersion,
    network: args.network,
    bandId: args.bandId,
  })
  const body = `${JSON.stringify(profileNext, null, 2)}\n`
  if (args.outputPath) writeFileSync(args.outputPath, body)
  else process.stdout.write(body)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
