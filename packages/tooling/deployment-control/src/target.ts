import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"

type Values = Record<string, string | undefined>

export function generationForSource(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, "packages/contracts/package.json"), "utf8"))
  const version =
    pkg.dependencies?.["@aztec/aztec.js"] ?? pkg.dependencies?.["@aztec-labs/aztec.js"]
  const major = /^v?(\d+)\./.exec(version ?? "")?.[1]
  if (!major || !["5", "6"].includes(major)) throw new Error("Unsupported source Aztec generation")
  return `v${major}`
}

export interface ResolvedTarget {
  [key: string]: any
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

function endpoint(value: string | undefined, label: string): string | undefined {
  if (!value) return undefined
  const url = new URL(value)
  if (url.protocol !== "https:" || url.username || url.password || /[\r\n]/.test(value))
    throw new Error(`Invalid ${label}`)
  return value.replace(/\/$/, "")
}

export function resolveTarget(
  root: string,
  selection: string,
  generation?: string,
  env: Values = process.env,
): ResolvedTarget {
  if (["dev", "staging", "prod"].includes(selection)) {
    const base = JSON.parse(readFileSync(join(root, `targets/${selection}.json`), "utf8"))
    return {
      ...base,
      target: selection,
      environment: selection,
      installation: null,
      generation: generation ?? generationForSource(root),
      profilePrefix: selection,
      resourcePrefix: `obsidion-${selection}`,
      stateBucket: selection === "dev" ? "zkmoney-tfstate-dev" : `obsidion-tfstate-${selection}`,
      stateKey: `iac/envs/${selection}/app/terraform.tfstate`,
      terraformRoot: "zkmoney-app",
    }
  }
  env = {
    PLAYGROUND_AWS_ACCOUNT_ID: "537528034684",
    PLAYGROUND_STATE_BUCKET: "zkmoney-tfstate-dev",
    ...Object.fromEntries(
      Object.entries(env).filter(([, value]) => value !== "" && value !== undefined),
    ),
  }
  const installation = /^playground\/([a-z](?:[a-z0-9-]{0,18}[a-z0-9])?)$/.exec(selection)?.[1]
  if (!installation)
    throw new Error("Target must be dev, staging, prod, or playground/<installation>")
  if (!/^\d{12}$/.test(env.PLAYGROUND_AWS_ACCOUNT_ID ?? ""))
    throw new Error("PLAYGROUND_AWS_ACCOUNT_ID is required")
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.PLAYGROUND_STATE_BUCKET ?? ""))
    throw new Error("PLAYGROUND_STATE_BUCKET is required")
  const selectedGeneration = generation ?? env.MANIFEST_AZTEC_VERSION ?? generationForSource(root)
  if (selectedGeneration !== generationForSource(root))
    throw new Error("MANIFEST_AZTEC_VERSION must match the checked-out source generation")
  const prefix = `playground-${installation}`
  const domain = `${installation}.playground.zk.money`
  const portal = env.OXIDE_PORTAL?.toLowerCase()
  if (portal && !/^0x(?!0{40}$)[a-fA-F0-9]{40}$/.test(portal))
    throw new Error("Invalid Oxide Portal")
  const region = env.PLAYGROUND_AWS_REGION || "eu-west-2"
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) throw new Error("Invalid playground AWS region")
  // Two adjacent ALB priorities per installation. AWS reports a collision for the operator to resolve.
  const listenerPriority =
    1000 + (createHash("sha256").update(installation).digest().readUInt32BE(0) % 24000) * 2
  return {
    target: selection,
    environment: "playground",
    installation,
    generation: selectedGeneration,
    profilePrefix: prefix,
    resourcePrefix: `obsidion-${prefix}`,
    ssmPrefix: `/obsidion/playground/deployments/${installation}`,
    awsAccountId: env.PLAYGROUND_AWS_ACCOUNT_ID!,
    awsRegion: region,
    stateBucket: env.PLAYGROUND_STATE_BUCKET,
    stateKey: `iac/envs/playground/deployments/${installation}/terraform.tfstate`,
    terraformRoot: "playground-app",
    network: "testnet",
    domain,
    walletOrigin: `https://wallet.${domain}`,
    passkeyRpId: domain,
    configProfileUrl: `https://cdn.${domain}/profiles/${selectedGeneration}/current.json`,
    expectedProfileId: `${prefix}-${selectedGeneration}`,
    paylinkDomain: `https://wallet.${domain}`,
    listenerPriority,
    registrationMode: "test",
    assets: [],
    l1RpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    shared: { l1ChainId: 11155111, xmtpEnv: "dev" },
    nodeUrl: endpoint(env.NODE_URL, "Aztec node URL"),
    v5ArchiveNodeUrl: endpoint(env.V5_ARCHIVE_NODE_URL, "v5 archive node URL"),
    oxide: { manifestUrl: endpoint(env.OXIDE_MANIFEST_URL, "Oxide manifest URL"), portal },
  }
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
      PAYLINK_DOMAIN: target.paylinkDomain,
      VITE_CONFIG_PROFILE_URL: target.configProfileUrl,
      VITE_CONFIG_EXPECTED_PROFILE_ID: target.expectedProfileId,
      VITE_PASSKEY_ENVIRONMENT: "playground",
      VITE_PASSKEY_INSTALLATION: target.installation,
      VITE_WALLET_URL: target.walletOrigin,
      VITE_ACCOUNT_SERVICE_URL: `https://account.${target.domain}`,
      VITE_NODE_URL: target.nodeUrl ?? "",
      VITE_V5_ARCHIVE_NODE_URL: target.v5ArchiveNodeUrl ?? "",
      VITE_NETWORK: "testnet",
      VITE_ACCOUNT_SERVICE_TEST_MODE: "true",
      VITE_ADMISSION_GATE: "false",
      VITE_ZKMONEY_API_URL: "/svc/usage",
      VITE_METRICS_ENVIRONMENT: "staging",
    })
  for (const value of Object.values(values))
    if (/[\r\n]/.test(value)) throw new Error("Multiline deployment input")
  return values
}
