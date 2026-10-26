/**
 * Deploys the AI call demo beside the sandbox's DAI deployment: the generic `CallExecutor` of the vendored oxide
 * `ai_call` experiment, a toggle swap that an attacker account owns, two Morpho-style ERC-4626 vaults over DAI, each on
 * its own mock lending market, and the DeFi contracts of the 20 sandbox interactions (deploySandboxAiCallDefi.ts).
 * Names the executor on the DAI entry as `callExecutor`, and the demo contracts as `aiCallDemo`. Each live part is
 * kept, and each missing part is added. A `CallExecutor` whose bytecode changed is replaced. The relayer finalizes a
 * withdrawal through any executor, so its env does not change.
 *
 *   pnpm oxide:sandbox:deploy-ai-call
 */
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { TestERC20Abi, SwapEscrowAbi, SwapEscrowFactoryAbi } from "@oxide/l1-contracts"
import {
  AiCallToggleSwapAbi,
  AiCallToggleSwapBytecode,
} from "@oxide/l1-contracts/abis/AiCallToggleSwap.js"
import { CallExecutorAbi, CallExecutorBytecode } from "@oxide/l1-contracts/abis/CallExecutor.js"
import {
  AiCallCuratorVaultAbi,
  AiCallCuratorVaultBytecode,
} from "@oxide/l1-contracts/abis/AiCallCuratorVault.js"
import {
  AiCallLendingMarketAbi,
  AiCallLendingMarketBytecode,
} from "@oxide/l1-contracts/abis/AiCallLendingMarket.js"
import type { AiCallSandboxDemo } from "@oxide/experiments/ai_call/sandbox_registry.js"
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  maxUint256,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { deployAiCallDefi } from "./deploySandboxAiCallDefi.js"
import { DEFAULT_L1_RPC_URL, atomicWrite } from "./deploySandboxOxide.js"
import {
  readSandboxManifest,
  sandboxManifest,
  sandboxManifestDocument,
  sandboxPortal,
} from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

/** Anvil account #0. It deployed the sandbox tokens and can mint them. */
export const DEFAULT_OWNER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** Anvil account #9. It owns the toggle and flips it in the attack demo. */
export const DEFAULT_ATTACKER_KEY =
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"

const LIQUIDITY = 1_000_000n * 10n ** 18n
/** Identifies the `CallExecutor` build, so a deploy replaces an executor whose code changed. */
const CALL_EXECUTOR_CODE_HASH = keccak256(CallExecutorBytecode)

/** The DAI the owner mints to each lending market. It pays the market's interest. */
const MARKET_RESERVE = 1_000_000n * 10n ** 18n

/** The demo's curated vaults. The wallet reads each current APY from the chain, not from here. */
const VAULTS = [
  { id: "morpho-dai-prime", name: "Morpho DAI Prime", symbol: "mDAI-prime", apyBps: 450n },
  { id: "morpho-dai-high-yield", name: "Morpho DAI High Yield", symbol: "mDAI-hy", apyBps: 800n },
] as const

export type AiCallDemoVault = {
  id: string
  name: string
  symbol: string
  /** The ERC-4626 vault. It is also the share token. */
  vault: Address
  market: Address
}

export type AiCallDemo = AiCallSandboxDemo & {
  attacker: Address
  vaults?: AiCallDemoVault[]
  /** keccak256 of the deployed `CallExecutor`'s creation bytecode. */
  callExecutorCodeHash?: Hex
}

type Entry = Record<string, unknown> & { portal: string }

function l1(entry: Entry, key: string): Address {
  const value = entry[key]
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`sandbox deployment ${entry.portal} has no L1 address ${key}`)
  }
  return value as Address
}

function deployer(l1RpcUrl: string) {
  const owner = privateKeyToAccount((process.env.L1_PRIVATE_KEY || DEFAULT_OWNER_KEY) as Hex)
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const wallet = (account: typeof owner) =>
    createWalletClient({ account, chain: foundry, transport: http(l1RpcUrl) })
  const waitFor = async (hash: Hex, what: string) => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`${what} reverted (${hash})`)
    return receipt
  }
  const deploy = async (
    account: typeof owner,
    abi: Abi,
    bytecode: Hex,
    args: readonly unknown[],
    what: string,
  ): Promise<Address> => {
    const hash = await wallet(account).deployContract({ abi, bytecode, args } as never)
    return (await waitFor(hash, what)).contractAddress as Address
  }
  const mint = async (token: Address, to: Address, amount = LIQUIDITY) =>
    waitFor(
      await wallet(owner).writeContract({
        address: token,
        abi: TestERC20Abi,
        functionName: "mint",
        args: [to, amount],
      }),
      `mint to ${to}`,
    )
  return { owner, publicClient, wallet, waitFor, deploy, mint }
}

/** Deploys each demo vault on its own lending market, owned by the token owner, and funds the market's reserve. */
async function deployVaults(l1RpcUrl: string, dai: Entry): Promise<AiCallDemoVault[]> {
  const { owner, deploy, mint } = deployer(l1RpcUrl)
  const token = l1(dai, "token")
  const vaults: AiCallDemoVault[] = []
  for (const spec of VAULTS) {
    console.log(`Deploying the ${spec.name} vault...`)
    const market = await deploy(
      owner,
      AiCallLendingMarketAbi as Abi,
      AiCallLendingMarketBytecode,
      [token, spec.apyBps],
      `${spec.name} market`,
    )
    const vault = await deploy(
      owner,
      AiCallCuratorVaultAbi as Abi,
      AiCallCuratorVaultBytecode,
      [token, market, spec.name, spec.symbol],
      `${spec.name} vault`,
    )
    await mint(token, market, MARKET_RESERVE)
    vaults.push({ id: spec.id, name: spec.name, symbol: spec.symbol, vault, market })
  }
  return vaults
}

async function escrowStables(
  l1RpcUrl: string,
  dai: Entry,
): Promise<{ usdc: Address; usdt: Address }> {
  const { publicClient } = deployer(l1RpcUrl)
  const implementation = (await publicClient.readContract({
    address: l1(dai, "swapEscrowFactoryV2"),
    abi: SwapEscrowFactoryAbi,
    functionName: "IMPLEMENTATION",
  })) as Address
  const escrowToken = (getter: "USDC" | "USDT") =>
    publicClient.readContract({
      address: implementation,
      abi: SwapEscrowAbi,
      functionName: getter,
    } as never) as Promise<Address>
  const [usdc, usdt] = await Promise.all([escrowToken("USDC"), escrowToken("USDT")])
  return { usdc, usdt }
}

async function deployExecutor(l1RpcUrl: string, dai: Entry): Promise<Address> {
  const { owner, deploy } = deployer(l1RpcUrl)
  console.log("Deploying the CallExecutor...")
  return deploy(
    owner,
    CallExecutorAbi as Abi,
    CallExecutorBytecode,
    [l1(dai, "portal")],
    "CallExecutor",
  )
}

async function deployToggle(l1RpcUrl: string, dai: Entry, usdc: Address): Promise<Address> {
  const { deploy, mint } = deployer(l1RpcUrl)
  const attacker = privateKeyToAccount(
    (process.env.AI_CALL_ATTACKER_KEY || DEFAULT_ATTACKER_KEY) as Hex,
  )
  console.log("Deploying the toggle...")
  const toggle = await deploy(
    attacker,
    AiCallToggleSwapAbi as Abi,
    AiCallToggleSwapBytecode,
    [l1(dai, "token"), usdc, maxUint256],
    "toggle",
  )
  await mint(usdc, toggle)
  return toggle
}

async function hasCode(l1RpcUrl: string, address: unknown): Promise<boolean> {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) return false
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const code = await publicClient.getCode({ address: address as Address })
  return !!code && code !== "0x"
}

/** Deploys each part of the demo that is not live, and writes the demo into the sandbox manifest. */
export async function deployAiCallDemo(): Promise<void> {
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL
  const manifestPath = resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH)
  const manifest = readSandboxManifest(manifestPath)
  const daiPortal = sandboxPortal()
  const dai = manifest.deployments.find((d) => d.portal.toLowerCase() === daiPortal.toLowerCase())
  if (!dai) throw new Error(`sandbox manifest has no deployment ${daiPortal}`)
  const live = (address: unknown) => hasCode(l1RpcUrl, address)
  const previous = (dai.aiCallDemo ?? {}) as Partial<AiCallDemo>

  let callExecutor = dai.callExecutor as Address | undefined
  if (!(await live(callExecutor)) || previous.callExecutorCodeHash !== CALL_EXECUTOR_CODE_HASH) {
    callExecutor = await deployExecutor(l1RpcUrl, dai)
  } else {
    console.log(`CallExecutor already deployed: ${callExecutor}`)
  }
  const { usdc, usdt } =
    previous.usdc && previous.usdt
      ? { usdc: previous.usdc, usdt: previous.usdt }
      : await escrowStables(l1RpcUrl, dai)
  const toggle = (await live(previous.toggle))
    ? previous.toggle!
    : await deployToggle(l1RpcUrl, dai, usdc)
  const attacker = privateKeyToAccount(
    (process.env.AI_CALL_ATTACKER_KEY || DEFAULT_ATTACKER_KEY) as Hex,
  ).address
  const vaultsLive =
    !!previous.vaults?.length &&
    (await Promise.all(previous.vaults.map((v) => live(v.vault)))).every(Boolean)
  const vaults = vaultsLive ? previous.vaults! : await deployVaults(l1RpcUrl, dai)
  const defi = (await live(previous.defi?.universalRouter))
    ? previous.defi!
    : await deployAiCallDefi(l1RpcUrl, l1(dai, "token"), usdc)
  const demo: AiCallDemo = {
    router: defi.uniswapV2.router,
    toggle,
    usdc,
    usdt,
    attacker,
    vaults,
    defi,
    callExecutorCodeHash: CALL_EXECUTOR_CODE_HASH,
  }
  // Every bridge of a deployment carries its deployment fields, so the label's bridges all name the demo.
  const next = sandboxManifest(
    manifest.deployments.map((d) =>
      d.label === dai.label ? { ...d, callExecutor, aiCallDemo: demo } : d,
    ),
  )
  atomicWrite(manifestPath, `${JSON.stringify(sandboxManifestDocument(next), null, 2)}\n`)
  console.log(`Wrote AI call demo (CallExecutor ${callExecutor}) into ${manifestPath}`)
}

/** Reads the demo of the sandbox's DAI deployment, applies `update`, and writes it back. */
export async function updateAiCallDemo(
  update: (demo: AiCallDemo) => AiCallDemo | Promise<AiCallDemo>,
): Promise<AiCallDemo> {
  const manifestPath = resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH)
  const manifest = readSandboxManifest(manifestPath)
  const daiPortal = sandboxPortal().toLowerCase()
  const dai = manifest.deployments.find((d) => d.portal.toLowerCase() === daiPortal)
  if (!dai?.aiCallDemo)
    throw new Error("the sandbox has no AI call demo; run pnpm oxide:sandbox:deploy-ai-call")
  const demo = await update(dai.aiCallDemo as AiCallDemo)
  const next = sandboxManifest(
    manifest.deployments.map((d) => (d.label === dai.label ? { ...d, aiCallDemo: demo } : d)),
  )
  atomicWrite(manifestPath, `${JSON.stringify(sandboxManifestDocument(next), null, 2)}\n`)
  return demo
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  deployAiCallDemo().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
