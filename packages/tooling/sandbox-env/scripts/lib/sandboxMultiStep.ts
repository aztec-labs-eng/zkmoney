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
  RecoveryEscrowFactoryAbi,
  RecoveryEscrowFactoryBytecode,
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
 * out, and the wallet offers no route that needs it.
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

/** Each contract's address and code hash, as the project's variables name them. */
async function boundVariables(
  client: Pick<PublicClient, "getCode">,
  bound: Readonly<Record<string, Address | undefined>>,
): Promise<Record<string, string>> {
  const variables: Record<string, string> = {}
  for (const [name, address] of Object.entries(bound)) {
    if (!address) continue
    const code = await client.getCode({ address })
    if (!code || code === "0x") throw new Error(`multistep external ${name} ${address} has no code`)
    variables[`${name}Address`] = address
    variables[`${name}CodeHash`] = keccak256(code)
  }
  return variables
}

/** The variables of every external, each one the sandbox lacks as {@link ABSENT_EXTERNAL}. */
export const externalVariables = (
  client: Pick<PublicClient, "getCode">,
  externals: Partial<Record<MultiStepExternal, Address>>,
): Promise<Record<string, string>> =>
  boundVariables(
    client,
    Object.fromEntries(
      MULTI_STEP_EXTERNALS.map((name) => [name, externals[name] ?? ABSENT_EXTERNAL]),
    ),
  )

export async function deployMultiStep(params: {
  client: Pick<PublicClient, "getCode" | "getChainId" | "getBlock" | "request">
  rpcUrl: string
  deployerKey: Hex
  deployer: Address
  /** Etherplan's state for this sandbox; each chain keeps its own below it. */
  stateRoot: string
  externals?: Partial<Record<MultiStepExternal, Address>>
  /** Sky's DAI/USDS converter. Naming it deploys the skyConverterAdapter. */
  skyDaiUsds?: Address
}): Promise<SandboxFeature> {
  await ensureCreate2Factory(params.client)
  const [chainId, genesis, externals, sky] = await Promise.all([
    params.client.getChainId(),
    params.client.getBlock({ blockNumber: 0n }),
    externalVariables(params.client, params.externals ?? {}),
    boundVariables(params.client, {
      skyDaiUsds: params.skyDaiUsds?.toLowerCase() as Address | undefined,
    }),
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

/** The project's contracts, each with the externals its constructor binds, in order. */
export const MULTI_STEP_CONTRACTS: Readonly<
  Record<string, { abi: Abi; bytecode: Hex; binds: readonly (MultiStepExternal | "skyDaiUsds")[] }>
> = {
  multiStepExecutor: { abi: MultiStepExecutorAbi, bytecode: MultiStepExecutorBytecode, binds: [] },
  recoveryEscrowFactory: {
    abi: RecoveryEscrowFactoryAbi,
    bytecode: RecoveryEscrowFactoryBytecode,
    binds: [],
  },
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

/**
 * The project's contracts with its constructor arguments, deployed one by one: all of them, or the `contracts` named.
 * The E2E world's in-process L1 runs no Etherplan.
 */
export async function deployMultiStepContracts(params: {
  client: ExtendedViemWalletClient
  /** Every external that the deployed contracts bind. */
  bound: Partial<Record<MultiStepExternal | "skyDaiUsds", Address>>
  contracts?: readonly string[]
}): Promise<SandboxFeature> {
  const { client, bound, contracts: ids = Object.keys(MULTI_STEP_CONTRACTS) } = params
  const contracts: Record<string, Address> = {}
  // One at a time: each deployment takes the client's next nonce.
  for (const id of ids) {
    const { abi, bytecode, binds } = MULTI_STEP_CONTRACTS[id]!
    const args = binds.map((external) => {
      const address = bound[external]
      if (!address) throw new Error(`the multistep ${id} binds ${external}, which has no address`)
      return address
    })
    contracts[id] = (
      await deployL1Contract(client, abi, bytecode, args)
    ).address.toString() as Address
  }
  return multiStepFeature(contracts, await boundVariables(client, bound))
}

/**
 * The contracts of an L1 without mainnet's: the executor, which pays a withdrawal in its own token, with the adapters
 * of what the sandbox deployed there. `skyDaiUsds` is Sky's converter, and `weth` the token a withdrawal pays out as ETH.
 */
export const sandboxMultiStepContracts = ({
  skyDaiUsds,
  weth,
}: {
  skyDaiUsds?: Address
  weth?: Address
}): string[] => [
  "multiStepExecutor",
  ...(skyDaiUsds ? ["erc4626Adapter", "portalDepositAdapter", "skyConverterAdapter"] : []),
  ...(weth ? ["wethAdapter"] : []),
]

/** Deploys {@link sandboxMultiStepContracts}. */
export const deploySandboxMultiStep = (
  client: ExtendedViemWalletClient,
  bound: { skyDaiUsds?: Address; weth?: Address },
): Promise<SandboxFeature> =>
  deployMultiStepContracts({ client, bound, contracts: sandboxMultiStepContracts(bound) })
