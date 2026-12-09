import { readFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import {
  resolvePlaygroundBridgeSource,
  type PlaygroundBridgeSelection,
} from "./playground_bridge_source.ts"

type Values = Record<string, string | undefined>

type Relayer = "shared" | "dedicated"

type PlaygroundWalletInput = {
  scope: string
  manifestUrl: string
  sha256: string
  portal: string
  accountFactory: string
}

type PlaygroundTemplate = {
  domain: string
  network: string
  l1ChainId: number
  l1RpcUrl: string
  awsAccountId: string
  awsRegion: string
  stateBucket: string
  registrationMode: string
  shared: { xmtpEnv: string }
  policy: {
    relayer: Relayer
    resolverRequired: true
    peripheryRecipe: { name: string; walletBridgeKeys: string[] }
  }
}

function readPlaygroundTemplate(root: string): PlaygroundTemplate {
  return JSON.parse(readFileSync(join(root, "targets/playground.json"), "utf8"))
}

function readPlaygroundWalletInput(
  file: string,
  target: ReturnType<typeof playgroundDestination>,
): PlaygroundWalletInput {
  const input = JSON.parse(readFileSync(file, "utf8")) as PlaygroundWalletInput
  const address = /^0x(?!0{40}$)[a-f0-9]{40}$/
  if (
    !input ||
    input.scope !== target.profilePrefix ||
    target.generation !== "v6" ||
    !/^[0-9a-f]{64}$/.test(input.sha256) ||
    input.manifestUrl !==
      `https://cdn.${target.domain}/manifest/v6/${target.profilePrefix}/apps/revisions/${input.sha256}.json` ||
    !address.test(input.portal) ||
    !address.test(input.accountFactory)
  )
    throw new Error("Wallet input must pin this playground's immutable app manifest and DAI Portal")
  return input
}

function playgroundDeployment(selection: string): string {
  const deployment = /^playground\/([a-z](?:[a-z0-9-]{0,6}[a-z0-9])?)$/.exec(selection)?.[1]
  if (!deployment)
    throw new Error(
      "Target must be dev, staging, prod, or playground/<deployment> (1-8 lowercase slug characters)",
    )
  return deployment
}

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
  deployment: string | null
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

// Shell readers take fields with `jq -r .field`, which prints "null" for a missing one.
const REQUIRED_TARGET_FIELDS = [
  "target",
  "awsAccountId",
  "awsRegion",
  "network",
  "ssmPrefix",
  "l1RpcUrl",
  "l1ChainId",
  "domain",
  "zkmoneyApi",
] as const

export function resolveTarget(
  root: string,
  selection: string,
  generation?: string,
  env: Values = process.env,
): ResolvedTarget {
  if (["dev", "staging", "prod"].includes(selection)) {
    const file = `targets/${selection}.json`
    const base = JSON.parse(readFileSync(join(root, file), "utf8"))
    for (const field of REQUIRED_TARGET_FIELDS) {
      if (base[field] == null || base[field] === "") throw new Error(`${file} lacks ${field}`)
    }
    const selectedGeneration = generation ?? generationForSource(root)
    const { domain } = base
    return {
      ...base,
      target: selection,
      environment: selection,
      deployment: null,
      generation: selectedGeneration,
      profilePrefix: selection,
      resourcePrefix: `obsidion-${selection}`,
      stateBucket: selection === "dev" ? "zkmoney-tfstate-dev" : `obsidion-tfstate-${selection}`,
      stateKey: `iac/envs/${selection}/app/terraform.tfstate`,
      terraformRoot: "zkmoney-app",
      walletOrigin: `https://wallet.${domain}`,
      configProfileUrl: `https://cdn.${domain}/profiles/${selectedGeneration}/current.json`,
      expectedProfileId: `${selection}-${selectedGeneration}`,
      paylinkDomain: `https://wallet.${domain}`,
      accountServiceUrl: `https://account.${domain}`,
      zkmoneyApiUrl: base.zkmoneyApi ? `https://api.${domain}` : null,
    }
  }
  const deployment = playgroundDeployment(selection)
  const target = playgroundDestination(
    root,
    deployment,
    readPlaygroundTemplate(root),
    generation,
    env,
  )
  const walletInput = env.PLAYGROUND_WALLET_INPUT
    ? readPlaygroundWalletInput(env.PLAYGROUND_WALLET_INPUT, target)
    : undefined
  const portal = env.OXIDE_PORTAL?.toLowerCase() || undefined
  if (!walletInput && portal && !/^0x(?!0{40}$)[a-fA-F0-9]{40}$/.test(portal))
    throw new Error("Invalid Oxide Portal")
  return {
    ...target,
    nodeUrl: endpoint(env.NODE_URL || env.PLYG_V6_NODE_URL, "Aztec node URL"),
    v5ArchiveNodeUrl: endpoint(
      env.V5_ARCHIVE_NODE_URL || env.PLYG_V5_ARCHIVE_NODE_URL,
      "v5 archive node URL",
    ),
    oxide: walletInput
      ? { manifestUrl: walletInput.manifestUrl, portal: walletInput.portal }
      : { manifestUrl: endpoint(env.OXIDE_MANIFEST_URL, "Oxide manifest URL"), portal },
    ...(walletInput
      ? { appManifest: { sha256: walletInput.sha256, accountFactory: walletInput.accountFactory } }
      : {}),
  }
}

function playgroundDestination(
  root: string,
  deployment: string,
  template: PlaygroundTemplate,
  generation: string | undefined,
  env: Values,
) {
  const awsAccountId = env.PLYG_AWS_ACCOUNT_ID || template.awsAccountId
  const stateBucket = env.PLYG_STATE_BUCKET || template.stateBucket
  if (!/^\d{12}$/.test(awsAccountId)) throw new Error("PLYG_AWS_ACCOUNT_ID is required")
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(stateBucket))
    throw new Error("PLYG_STATE_BUCKET is required")
  const sourceGeneration = generationForSource(root)
  const selectedGeneration = generation ?? (env.MANIFEST_AZTEC_VERSION || sourceGeneration)
  if (selectedGeneration !== sourceGeneration)
    throw new Error("MANIFEST_AZTEC_VERSION must match the checked-out source generation")
  const prefix = `plyg-${deployment}`
  const domain = `${deployment}.${template.domain}`
  const region = env.PLYG_AWS_REGION || template.awsRegion
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) throw new Error("Invalid playground AWS region")
  // Two adjacent ALB priorities per deployment. AWS reports a collision for the operator to resolve.
  const listenerPriority =
    1000 + (createHash("sha256").update(deployment).digest().readUInt32BE(0) % 24000) * 2
  return {
    target: `playground/${deployment}`,
    environment: "playground",
    deployment,
    generation: selectedGeneration,
    profilePrefix: prefix,
    resourcePrefix: `obsidion-${prefix}`,
    ssmPrefix: `/obsidion/plyg/deployments/${deployment}`,
    awsAccountId,
    awsRegion: region,
    stateBucket,
    stateKey: `iac/envs/plyg/deployments/${deployment}/terraform.tfstate`,
    terraformRoot: "playground/app",
    network: template.network,
    domain,
    walletOrigin: `https://wallet.${domain}`,
    passkeyRpId: domain,
    configProfileUrl: `https://cdn.${domain}/profiles/${selectedGeneration}/current.json`,
    expectedProfileId: `${prefix}-${selectedGeneration}`,
    paylinkDomain: `https://wallet.${domain}`,
    accountServiceUrl: `https://account.${domain}`,
    zkmoneyApi: false,
    zkmoneyApiUrl: null,
    listenerPriority,
    registrationMode: template.registrationMode,
    l1RpcUrl: template.l1RpcUrl,
    l1ChainId: template.l1ChainId,
    shared: template.shared,
  }
}

export async function resolvePlaygroundBridgeTarget(
  root: string,
  selection: string,
  input: PlaygroundBridgeSelection & { relayer?: string },
  env: Values = process.env,
  fetcher: typeof fetch = fetch,
) {
  const deployment = playgroundDeployment(selection)
  const template = readPlaygroundTemplate(root)
  const {
    l1ChainId,
    l1RpcUrl: _,
    ...destination
  } = playgroundDestination(root, deployment, template, undefined, env)
  if (destination.generation !== "v6") throw new Error("Playground bridge input requires v6 source")
  const relayer = input.relayer ?? template.policy.relayer
  if (relayer !== "shared" && relayer !== "dedicated") throw new Error("Invalid playground relayer")
  const { source, bytes } = await resolvePlaygroundBridgeSource(root, input, {
    chainId: l1ChainId,
    walletBridgeKeys: template.policy.peripheryRecipe.walletBridgeKeys,
    fetcher,
  })
  return {
    target: {
      source,
      destination: {
        ...destination,
        scope: destination.profilePrefix,
        peripherySsmPrefix: `${destination.ssmPrefix}/periphery/`,
        resolverDomain: `resolver-${deployment}.${template.domain}`,
        cdnDomain: `cdn.${destination.domain}`,
      },
      policy: {
        ...template.policy,
        relayer,
      },
    },
    bytes,
  }
}
