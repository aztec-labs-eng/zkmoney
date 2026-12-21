/**
 * The `MultiStepExecutor` every executor-rail move runs through, and its adapters: oxide's
 * `multistep` feature project, applied by Etherplan at oxide's pin, or deployed contract by
 * contract where Etherplan cannot run.
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { deployL1Contract } from "@aztec-labs/ethereum/deploy-l1-contract"
import type { ExtendedViemWalletClient } from "@aztec-labs/ethereum/types"
import {
  AcrossAdapterAbi,
  AcrossAdapterBytecode,
  CctpAdapterAbi,
  CctpAdapterBytecode,
  CheckAdapterAbi,
  CheckAdapterBytecode,
  CurveAdapterAbi,
  CurveAdapterBytecode,
  ERC4626AdapterAbi,
  ERC4626AdapterBytecode,
  LifiIntentAdapterAbi,
  LifiIntentAdapterBytecode,
  MakerPsmAdapterAbi,
  MakerPsmAdapterBytecode,
  MultiStepExecutorAbi,
  MultiStepExecutorBytecode,
  PortalDepositAdapterAbi,
  PortalDepositAdapterBytecode,
  SkyConverterAdapterAbi,
  SkyConverterAdapterBytecode,
  UniswapV3AdapterAbi,
  UniswapV3AdapterBytecode,
  UserOpAdapterAbi,
  UserOpAdapterBytecode,
  WethAdapterAbi,
  WethAdapterBytecode,
} from "@obsidion/l1-contracts/artifacts.js"
import { keccak256, type Abi, type Address, type Hex, type PublicClient } from "viem"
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

/** The seed of the mainnet `multistep` feature, zk.money's copy of oxide's. */
export const MAINNET_MULTI_STEP_SEED = resolve(
  REPO_ROOT,
  "packages/tooling/l1-deployer/environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json",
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

/** The external each adapter calls, which its constructor binds. */
const ADAPTER_EXTERNALS: Readonly<Record<string, MultiStepExternal>> = {
  uniswapV3Adapter: "uniswapUniversalRouter",
  wethAdapter: "weth",
  acrossAdapter: "acrossSpokePool",
  cctpAdapter: "cctpTokenMessenger",
}

/**
 * The feature's contracts, less each adapter bound to {@link ABSENT_EXTERNAL}. The wallet reads
 * an adapter in the manifest as a route it can run, so one that would call the placeholder stays
 * out, and a withdrawal that needs it takes its escrow instead.
 */
export function liveContracts(
  contracts: Readonly<Record<string, Address>>,
  externals: Readonly<Record<string, string>>,
): Record<string, Address> {
  return Object.fromEntries(
    Object.entries(contracts).filter(([id]) => {
      const external = ADAPTER_EXTERNALS[id]
      return !external || externals[`${external}Address`] !== ABSENT_EXTERNAL
    }),
  )
}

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
  externals: Partial<Record<MultiStepExternal, Address>>,
): Promise<Record<string, string>> {
  const variables: Record<string, string> = {}
  for (const name of MULTI_STEP_EXTERNALS) {
    const address = externals[name] ?? ABSENT_EXTERNAL
    const code = await client.getCode({ address })
    if (!code || code === "0x") throw new Error(`multistep external ${name} ${address} has no code`)
    variables[`${name}Address`] = address
    variables[`${name}CodeHash`] = keccak256(code)
  }
  return variables
}

/** The project's variables that name Sky's DAI/USDS converter, with which it deploys the skyConverterAdapter. */
async function skyConverterVariables(
  client: Pick<PublicClient, "getCode">,
  daiUsds: Address | undefined,
): Promise<Record<string, string>> {
  if (!daiUsds) return {}
  const code = await client.getCode({ address: daiUsds })
  if (!code || code === "0x") throw new Error(`the DaiUsds converter ${daiUsds} has no code`)
  return { skyDaiUsdsAddress: daiUsds.toLowerCase(), skyDaiUsdsCodeHash: keccak256(code) }
}

export async function deployMultiStep(params: {
  client: Pick<PublicClient, "getCode" | "getChainId" | "getBlock" | "request">
  rpcUrl: string
  deployerKey: Hex
  deployer: Address
  /** Etherplan's state for this sandbox; each chain keeps its own below it. */
  stateRoot: string
  externals?: Partial<Record<MultiStepExternal, Address>>
  /** Mainnet's DAI/USDS converter, which a Sky move converts through. */
  skyDaiUsds?: Address
}): Promise<SandboxFeature> {
  await ensureCreate2Factory(params.client)
  const [chainId, genesis, externals, sky] = await Promise.all([
    params.client.getChainId(),
    params.client.getBlock({ blockNumber: 0n }),
    externalVariables(params.client, params.externals ?? {}),
    skyConverterVariables(params.client, params.skyDaiUsds),
  ])
  const contracts = await applyOxideFeature({
    project: MULTI_STEP_KEY,
    rpcUrl: params.rpcUrl,
    deployerKey: params.deployerKey,
    deployer: params.deployer,
    variables: { mixer: "obsidion/sandbox/fea-multistep", chainId, ...externals, ...sky },
    stateDir: `${params.stateRoot}/${genesis.hash}/${MULTI_STEP_KEY}`,
  })
  return multiStepFeature(liveContracts(contracts, externals), { ...externals, ...sky })
}

/**
 * The project's contracts with its constructor arguments, deployed one by one: the E2E world's in-process L1 runs
 * no Etherplan. Its externals are mainnet's, so it takes an L1 that holds mainnet's contracts.
 */
export async function deployMultiStepContracts(params: {
  client: ExtendedViemWalletClient
  externals: Record<MultiStepExternal, Address>
  skyDaiUsds: Address
}): Promise<SandboxFeature> {
  const { client, externals } = params
  const deploy = async (abi: Abi, bytecode: Hex, args: readonly unknown[] = []) =>
    (await deployL1Contract(client, abi, bytecode, args)).address.toString() as Address
  const contracts: Record<string, Address> = {
    multiStepExecutor: await deploy(MultiStepExecutorAbi, MultiStepExecutorBytecode),
    curveAdapter: await deploy(CurveAdapterAbi, CurveAdapterBytecode),
    makerPsmAdapter: await deploy(MakerPsmAdapterAbi, MakerPsmAdapterBytecode),
    erc4626Adapter: await deploy(ERC4626AdapterAbi, ERC4626AdapterBytecode),
    portalDepositAdapter: await deploy(PortalDepositAdapterAbi, PortalDepositAdapterBytecode),
    lifiIntentAdapter: await deploy(LifiIntentAdapterAbi, LifiIntentAdapterBytecode),
    userOpAdapter: await deploy(UserOpAdapterAbi, UserOpAdapterBytecode),
    checkAdapter: await deploy(CheckAdapterAbi, CheckAdapterBytecode),
    uniswapV3Adapter: await deploy(UniswapV3AdapterAbi, UniswapV3AdapterBytecode, [
      externals.uniswapUniversalRouter,
    ]),
    wethAdapter: await deploy(WethAdapterAbi, WethAdapterBytecode, [externals.weth]),
    acrossAdapter: await deploy(AcrossAdapterAbi, AcrossAdapterBytecode, [
      externals.acrossSpokePool,
    ]),
    cctpAdapter: await deploy(CctpAdapterAbi, CctpAdapterBytecode, [
      externals.cctpTokenMessenger,
      externals.usdc,
    ]),
    skyConverterAdapter: await deploy(SkyConverterAdapterAbi, SkyConverterAdapterBytecode, [
      params.skyDaiUsds,
    ]),
  }
  const [variables, sky] = await Promise.all([
    externalVariables(client, externals),
    skyConverterVariables(client, params.skyDaiUsds),
  ])
  return multiStepFeature(contracts, { ...variables, ...sky })
}
