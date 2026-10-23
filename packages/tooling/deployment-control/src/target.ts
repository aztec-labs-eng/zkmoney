import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

type Json = Record<string, any>

function object(value: unknown, label: string): Json {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`)
  return value as Json
}

function text(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Invalid ${label}`)
  return value
}

function url(value: unknown, label: string): string {
  const parsed = new URL(text(value, /^https:\/\/[^\s]+$/, label))
  if (parsed.username || parsed.password || parsed.hash || parsed.search)
    throw new Error(`Invalid ${label}`)
  return parsed.toString().replace(/\/$/, "")
}

const slug = /^[a-z](?:[a-z0-9-]{0,18}[a-z0-9])?$/
const hash = /^[a-f0-9]{40}$/
const nonzeroAddress = /^0x(?!0{40}$)[a-fA-F0-9]{40}$/

export function generationForSource(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, "packages/contracts/package.json"), "utf8"))
  const version =
    pkg.dependencies?.["@aztec/aztec.js"] ?? pkg.dependencies?.["@aztec-labs/aztec.js"]
  const major = /^v?(\d+)\./.exec(version ?? "")?.[1]
  if (!major || !["5", "6"].includes(major)) throw new Error("Unsupported source Aztec generation")
  return `v${major}`
}

export interface ResolvedTarget extends Json {
  target: string
  environment: string
  installation: string | null
  generation: string
  profilePrefix: string
  resourcePrefix: string
  ssmPrefix: string
  awsAccountId: string
  awsRegion: string
}

export function resolveTarget(
  root: string,
  selection: string,
  generation?: string,
): ResolvedTarget {
  const match = /^(dev|staging|prod)(?:\/([a-z0-9-]+))?$/.exec(selection)
  if (!match) throw new Error("Target must be dev, staging, prod, or dev/<installation>")
  const environment = match[1]!
  const installation = match[2] === "default" ? undefined : match[2]
  if (
    installation &&
    (environment !== "dev" || !slug.test(installation) || installation.length > 20)
  ) {
    throw new Error("Named installations require dev and a lowercase slug of at most 20 characters")
  }
  const base = object(
    JSON.parse(readFileSync(join(root, `targets/${environment}.json`), "utf8")),
    "environment",
  )
  text(base.awsAccountId, /^\d{12}$/, "AWS account")
  text(base.awsRegion, /^[a-z]{2}-[a-z]+-\d$/, "AWS region")
  const selectedGeneration = generation ?? generationForSource(root)
  text(selectedGeneration, /^v[56]$/, "generation")
  const target = installation ? `${environment}/${installation}` : environment
  const common = {
    ...base,
    awsAccountId: base.awsAccountId as string,
    awsRegion: base.awsRegion as string,
    target,
    environment,
    installation: installation ?? null,
    generation: selectedGeneration,
    profilePrefix: installation ? `${environment}-${installation}` : environment,
    resourcePrefix: `obsidion-${environment}${installation ? `-${installation}` : ""}`,
    stateBucket: environment === "dev" ? "zkmoney-tfstate-dev" : `obsidion-tfstate-${environment}`,
    stateKey: installation
      ? `iac/envs/${environment}/deployments/${installation}/terraform.tfstate`
      : `iac/envs/${environment}/app/terraform.tfstate`,
    ssmPrefix: installation ? `${base.ssmPrefix}/deployments/${installation}` : base.ssmPrefix,
  }
  if (!installation) return common as ResolvedTarget
  if (base.network !== "testnet") throw new Error("Named dev deployments require testnet")
  const directory = join(root, "deployments/dev")
  const document = object(
    JSON.parse(readFileSync(join(directory, `${installation}.json`), "utf8")),
    "installation",
  )
  if (document.schemaVersion !== 1 || document.installation !== installation)
    throw new Error("Installation identity mismatch")
  text(document.owner, /^\S.{0,119}$/, "installation owner")
  const registrationMode = document.registrationMode ?? "campaign"
  text(registrationMode, /^(campaign|test)$/, "registration mode")
  const priority = document.listenerPriority
  if (!Number.isInteger(priority) || priority < 1000 || priority > 49998)
    throw new Error("listenerPriority must be 1000..49998")
  const siblings = readdirSync(directory).filter(
    (name) => name.endsWith(".json") && !name.endsWith(".example.json"),
  )
  for (const file of siblings) {
    if (file === `${installation}.json`) continue
    const other = JSON.parse(readFileSync(join(directory, file), "utf8"))
    if (Math.abs(other.listenerPriority - priority) < 2)
      throw new Error(`ALB priority overlaps ${file}`)
  }
  const binding = object(
    object(document.generations, "generations")[selectedGeneration],
    `${selectedGeneration} binding`,
  )
  const nodeUrl = url(binding.nodeUrl, "Aztec node URL")
  const oxide = object(binding.oxide, "oxide binding")
  const manifestUrl = url(oxide.manifestUrl, "Oxide manifest URL")
  text(oxide.portal, nonzeroAddress, "Oxide portal")
  text(oxide.expectedGitSha, hash, "Oxide source pin")
  text(binding.rollupVersion, /^\d+$/, "rollup version")
  text(binding.nameRegistry, nonzeroAddress, "installation NameRegistry")
  for (const file of siblings) {
    if (file === `${installation}.json`) continue
    const other = JSON.parse(readFileSync(join(directory, file), "utf8"))
    for (const otherBinding of Object.values(other.generations ?? {}) as Json[]) {
      if (otherBinding.oxide?.portal?.toLowerCase() === oxide.portal.toLowerCase()) {
        throw new Error(`Oxide portal is shared with sibling installation ${file}`)
      }
      if (otherBinding.nameRegistry?.toLowerCase() === binding.nameRegistry.toLowerCase()) {
        throw new Error(`NameRegistry is shared with sibling installation ${file}`)
      }
    }
  }
  const assets = binding.assets ?? []
  if (!Array.isArray(assets)) throw new Error("assets must be an array")
  for (const asset of assets) {
    text(asset.symbol, /^[A-Za-z][A-Za-z0-9]{0,15}$/, "asset symbol")
    text(asset.portal, nonzeroAddress, "asset portal")
  }
  const domain = `${installation}.dev.zk.money`
  return {
    ...common,
    listenerPriority: priority,
    owner: document.owner,
    registrationMode,
    domain,
    walletOrigin: `https://wallet.${domain}`,
    passkeyRpId: domain,
    configProfileUrl: `https://cdn.${domain}/profiles/${selectedGeneration}/current.json`,
    expectedProfileId: `${common.profilePrefix}-${selectedGeneration}`,
    paylinkDomain: binding.paylinkDomain
      ? url(binding.paylinkDomain, "paylink domain")
      : `https://wallet.${domain}`,
    oxide: { ...oxide, manifestUrl },
    nodeUrl,
    nameRegistry: binding.nameRegistry,
    assets,
    shared: { ...base.shared, rollupVersion: binding.rollupVersion },
  } as ResolvedTarget
}

export function targetEnvironment(target: ResolvedTarget): Record<string, string> {
  const values: Record<string, string> = {
    TARGET_ENVIRONMENT: target.environment,
    TARGET_PROFILE_PREFIX: target.profilePrefix,
    TARGET_RESOURCE_PREFIX: target.resourcePrefix,
    TARGET_INSTALLATION: target.installation ?? "",
  }
  if (target.installation)
    Object.assign(values, {
      MANIFEST_AZTEC_VERSION: target.generation,
      OXIDE_MANIFEST_URL: target.oxide.manifestUrl,
      OXIDE_PORTAL: target.oxide.portal,
      PAYLINK_DOMAIN: target.paylinkDomain,
      VITE_CONFIG_PROFILE_URL: target.configProfileUrl,
      VITE_CONFIG_EXPECTED_PROFILE_ID: target.expectedProfileId,
      VITE_PASSKEY_ENVIRONMENT: "dev",
      VITE_PASSKEY_INSTALLATION: target.installation,
      VITE_WALLET_URL: target.walletOrigin,
      VITE_ACCOUNT_SERVICE_URL: `https://account.${target.domain}`,
      VITE_NODE_URL: target.nodeUrl,
      VITE_NETWORK: "testnet",
      VITE_ACCOUNT_SERVICE_TEST_MODE: String(target.registrationMode === "test"),
      VITE_ADMISSION_GATE: String(target.registrationMode !== "test"),
      VITE_ZKMONEY_API_URL: "/svc/usage",
      VITE_METRICS_ENVIRONMENT: "dev",
    })
  for (const [key, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error(`Multiline deployment input: ${key}`)
  }
  return values
}
