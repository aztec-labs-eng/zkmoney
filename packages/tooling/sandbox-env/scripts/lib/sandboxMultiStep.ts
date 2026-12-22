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

export const MULTI_STEP_EXTERNALS = [
  "uniswapUniversalRouter",
  "weth",
  "acrossSpokePool",
  "cctpTokenMessenger",
  "usdc",
] as const
export type MultiStepExternal = (typeof MULTI_STEP_EXTERNALS)[number]

export const MAINNET_MULTI_STEP_SEED = resolve(
  REPO_ROOT,
  "packages/tooling/l1-deployer/environments/deployments/seeds/v6-prod/features/fea-multistep-v6.json",
)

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

const CREATE2_FACTORY: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
const CREATE2_FACTORY_CODE: Hex =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3"

export const ABSENT_EXTERNAL = CREATE2_FACTORY

const ADAPTER_EXTERNALS: Readonly<Record<string, MultiStepExternal>> = {
  uniswapV3Adapter: "uniswapUniversalRouter",
  wethAdapter: "weth",
  acrossAdapter: "acrossSpokePool",
  cctpAdapter: "cctpTokenMessenger",
}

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
  stateRoot: string
  externals?: Partial<Record<MultiStepExternal, Address>>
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

export const MULTI_STEP_CONTRACTS: Readonly<
  Record<string, { abi: Abi; bytecode: Hex; binds: readonly (MultiStepExternal | "skyDaiUsds")[] }>
> = {
  multiStepExecutor: { abi: MultiStepExecutorAbi, bytecode: MultiStepExecutorBytecode, binds: [] },
  curveAdapter: { abi: CurveAdapterAbi, bytecode: CurveAdapterBytecode, binds: [] },
  makerPsmAdapter: { abi: MakerPsmAdapterAbi, bytecode: MakerPsmAdapterBytecode, binds: [] },
  erc4626Adapter: { abi: ERC4626AdapterAbi, bytecode: ERC4626AdapterBytecode, binds: [] },
  portalDepositAdapter: {
    abi: PortalDepositAdapterAbi,
    bytecode: PortalDepositAdapterBytecode,
    binds: [],
  },
  lifiIntentAdapter: { abi: LifiIntentAdapterAbi, bytecode: LifiIntentAdapterBytecode, binds: [] },
  userOpAdapter: { abi: UserOpAdapterAbi, bytecode: UserOpAdapterBytecode, binds: [] },
  checkAdapter: { abi: CheckAdapterAbi, bytecode: CheckAdapterBytecode, binds: [] },
  uniswapV3Adapter: {
    abi: UniswapV3AdapterAbi,
    bytecode: UniswapV3AdapterBytecode,
    binds: ["uniswapUniversalRouter"],
  },
  wethAdapter: { abi: WethAdapterAbi, bytecode: WethAdapterBytecode, binds: ["weth"] },
  acrossAdapter: {
    abi: AcrossAdapterAbi,
    bytecode: AcrossAdapterBytecode,
    binds: ["acrossSpokePool"],
  },
  cctpAdapter: {
    abi: CctpAdapterAbi,
    bytecode: CctpAdapterBytecode,
    binds: ["cctpTokenMessenger", "usdc"],
  },
  skyConverterAdapter: {
    abi: SkyConverterAdapterAbi,
    bytecode: SkyConverterAdapterBytecode,
    binds: ["skyDaiUsds"],
  },
}

export async function deployMultiStepContracts(params: {
  client: ExtendedViemWalletClient
  externals: Record<MultiStepExternal, Address>
  skyDaiUsds: Address
}): Promise<SandboxFeature> {
  const { client, externals } = params
  const bound = { ...externals, skyDaiUsds: params.skyDaiUsds }
  const contracts: Record<string, Address> = {}
  for (const [id, { abi, bytecode, binds }] of Object.entries(MULTI_STEP_CONTRACTS)) {
    const args = binds.map((external) => bound[external])
    contracts[id] = (
      await deployL1Contract(client, abi, bytecode, args)
    ).address.toString() as Address
  }
  const [variables, sky] = await Promise.all([
    externalVariables(client, externals),
    skyConverterVariables(client, params.skyDaiUsds),
  ])
  return multiStepFeature(contracts, { ...variables, ...sky })
}
