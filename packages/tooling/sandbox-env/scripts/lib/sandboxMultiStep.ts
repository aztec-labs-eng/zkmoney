/**
 * The `MultiStepExecutor` every executor-rail move runs through, and its adapters: oxide's
 * `multistep` feature project, applied by Etherplan at oxide's pin.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { keccak256, type Address, type Hex, type PublicClient } from "viem"
import { REPO_ROOT } from "../sandboxPaths.js"
import { applyOxideFeature } from "./etherplan.js"
import { MULTI_STEP_KEY, multiStepFeature } from "./holdingFeatures.js"
import type { SandboxFeature } from "../sandboxManifest.js"

/** The contracts the project's adapters bind at construction, which its seed names. */
export const MULTI_STEP_EXTERNALS = [
  "uniswapUniversalRouter",
  "weth",
  "acrossSpokePool",
  "cctpTokenMessenger",
  "usdc",
] as const
export type MultiStepExternal = (typeof MULTI_STEP_EXTERNALS)[number]

/**
 * Sky's DaiUsds, which the project's `skyConverterAdapter` binds. At oxide's pin the project deploys
 * that adapter on chain 1 alone; oxide d0f2e956 (#1599) deploys it wherever the variable is set.
 */
export const SKY_DAI_USDS = "skyDaiUsds" as const

type Externals = Partial<Record<MultiStepExternal | typeof SKY_DAI_USDS, Address>>

/** Oxide's seed of its mainnet `multistep` feature. */
export const MAINNET_MULTI_STEP_SEED = resolve(
  REPO_ROOT,
  "vendor/oxide/environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json",
)

/** The externals a seed names: on a fork of mainnet, the executor binds mainnet's, as oxide's does. */
export function seedExternals(seed: unknown): Record<MultiStepExternal, Address> {
  const variables = (seed as { variables?: Record<string, unknown> } | null)?.variables ?? {}
  return Object.fromEntries(
    MULTI_STEP_EXTERNALS.map((name) => {
      const address = variables[`${name}Address`]
      if (typeof address !== "string") throw new Error(`the multistep seed names no ${name}`)
      return [name, address as Address]
    }),
  ) as Record<MultiStepExternal, Address>
}

export const mainnetExternals = (): Record<MultiStepExternal, Address> =>
  seedExternals(JSON.parse(readFileSync(MAINNET_MULTI_STEP_SEED, "utf8")))

/** The canonical CREATE2 factory Etherplan deploys through. */
const CREATE2_FACTORY: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
const CREATE2_FACTORY_CODE: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"

/**
 * Bound in place of each external the sandbox lacks: it has code on every chain Etherplan deploys
 * on, so the adapter deploys, and no sandbox route calls it.
 */
export const ABSENT_EXTERNAL = CREATE2_FACTORY

/** Anvil has the CREATE2 factory from genesis; the E2E world's L1 gets it etched. */
async function ensureCreate2Factory(
  client: Pick<PublicClient, "getCode" | "request">,
): Promise<void> {
  const code = await client.getCode({ address: CREATE2_FACTORY })
  if (code && code !== "0x") return
  await (client.request as (args: { method: string; params: unknown[] }) => Promise<unknown>)({
    method: "anvil_setCode",
    params: [CREATE2_FACTORY, CREATE2_FACTORY_CODE],
  })
}

/** Each external's address and code hash, as the project's variables name them. */
export async function externalVariables(
  client: Pick<PublicClient, "getCode">,
  externals: Externals,
): Promise<Record<string, string>> {
  const variables: Record<string, string> = {}
  const names = externals[SKY_DAI_USDS]
    ? [...MULTI_STEP_EXTERNALS, SKY_DAI_USDS]
    : MULTI_STEP_EXTERNALS
  for (const name of names) {
    const address = externals[name] ?? ABSENT_EXTERNAL
    const code = await client.getCode({ address })
    if (!code || code === "0x") throw new Error(`multistep external ${name} ${address} has no code`)
    variables[`${name}Address`] = address
    variables[`${name}CodeHash`] = keccak256(code)
  }
  return variables
}

export async function deployMultiStep(params: {
  client: Pick<PublicClient, "getCode" | "getChainId" | "getBlock" | "request">
  rpcUrl: string
  deployerKey: Hex
  deployer: Address
  /** Etherplan's state for this sandbox; each chain keeps its own below it. */
  stateRoot: string
  externals?: Externals
}): Promise<SandboxFeature> {
  await ensureCreate2Factory(params.client)
  const [chainId, genesis, externals] = await Promise.all([
    params.client.getChainId(),
    params.client.getBlock({ blockNumber: 0n }),
    externalVariables(params.client, params.externals ?? {}),
  ])
  const contracts = await applyOxideFeature({
    project: MULTI_STEP_KEY,
    rpcUrl: params.rpcUrl,
    deployerKey: params.deployerKey,
    deployer: params.deployer,
    variables: { mixer: "obsidion/sandbox/fea-multistep", chainId, ...externals },
    stateDir: `${params.stateRoot}/${genesis.hash}/${MULTI_STEP_KEY}`,
  })
  return multiStepFeature(contracts, externals)
}
