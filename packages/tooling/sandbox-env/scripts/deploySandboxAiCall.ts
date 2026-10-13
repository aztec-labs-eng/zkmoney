/**
 * Deploys the AI call demo beside the sandbox's DAI deployment: the generic `CallExecutor` of the vendored oxide
 * `ai_call` experiment, a mock Uniswap V2 router that the wallet curates as Tier A, a toggle swap that an attacker
 * account owns, and two Morpho-style ERC-4626 vaults over DAI, each on its own mock lending market. Names the executor
 * on the DAI entry as `callExecutor`, the demo contracts as `aiCallDemo`, and adds the executor to the relayer's
 * withdrawal payload executors. A live deployment is kept. A live deployment without vaults gets them.
 *
 *   pnpm oxide:sandbox:deploy-ai-call
 */
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { TestERC20Abi, SwapEscrowAbi, SwapEscrowFactoryAbi } from "@oxide/l1-contracts"
import {
  AiCallMockRouterAbi,
  AiCallMockRouterBytecode,
} from "@oxide/l1-contracts/abis/AiCallMockRouter.js"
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
import {
  createPublicClient,
  createWalletClient,
  http,
  maxUint256,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { DEFAULT_L1_RPC_URL, atomicWrite } from "./deploySandboxOxide.js"
import { readSandboxManifest, sandboxPortal } from "./sandboxManifest.js"
import { RELAYER_ENV_PATH, SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

/** Anvil account #0. It deployed the sandbox tokens and can mint them. */
export const DEFAULT_OWNER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
/** Anvil account #9. It owns the toggle and flips it in the attack demo. */
export const DEFAULT_ATTACKER_KEY =
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"
const RELAYER_PAYLOAD_EXECUTORS_KEY = "OXIDE_RELAYER_WITHDRAWAL_PAYLOAD_EXECUTORS"

/** The mock 3pool's rate, so the router quotes as the swap-on-withdraw routes do. */
const ROUTER_RATE = 99n * 10n ** 16n
const LIQUIDITY = 1_000_000n * 10n ** 18n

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

export type AiCallDemo = {
  router: Address
  toggle: Address
  usdc: Address
  usdt: Address
  attacker: Address
  vaults?: AiCallDemoVault[]
}

type Entry = Record<string, unknown> & { portal: string }

function l1(entry: Entry, key: string): Address {
  const value = entry[key]
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`sandbox deployment ${entry.portal} has no L1 address ${key}`)
  }
  return value as Address
}

function withDotenvValue(path: string, key: string, value: string): string {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split("\n") : []
  const kept = lines.filter((line) => !line.startsWith(`${key}=`) && line !== "")
  return [...kept, `${key}=${value}`, ""].join("\n")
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

async function deployAiCall(
  l1RpcUrl: string,
  dai: Entry,
): Promise<{ callExecutor: Address; demo: AiCallDemo }> {
  const { owner, publicClient, wallet, waitFor, deploy, mint } = deployer(l1RpcUrl)
  const attacker = privateKeyToAccount(
    (process.env.AI_CALL_ATTACKER_KEY || DEFAULT_ATTACKER_KEY) as Hex,
  )

  const portal = l1(dai, "portal")
  const token = l1(dai, "token")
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

  console.log("Deploying the AI call demo contracts...")
  const callExecutor = await deploy(
    owner,
    CallExecutorAbi as Abi,
    CallExecutorBytecode,
    [portal],
    "CallExecutor",
  )
  const router = await deploy(
    owner,
    AiCallMockRouterAbi as Abi,
    AiCallMockRouterBytecode,
    [],
    "router",
  )
  for (const out of [usdc, usdt]) {
    await waitFor(
      await wallet(owner).writeContract({
        address: router,
        abi: AiCallMockRouterAbi,
        functionName: "setRate",
        args: [out, ROUTER_RATE],
      }),
      "router setRate",
    )
    await mint(out, router)
  }
  const toggle = await deploy(
    attacker,
    AiCallToggleSwapAbi as Abi,
    AiCallToggleSwapBytecode,
    [token, usdc, maxUint256],
    "toggle",
  )
  await mint(usdc, toggle)
  const vaults = await deployVaults(l1RpcUrl, dai)
  return { callExecutor, demo: { router, toggle, usdc, usdt, attacker: attacker.address, vaults } }
}

async function hasCode(l1RpcUrl: string, address: unknown): Promise<boolean> {
  if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) return false
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const code = await publicClient.getCode({ address: address as Address })
  return !!code && code !== "0x"
}

async function main(): Promise<void> {
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL
  const manifestPath = resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH)
  const manifest = readSandboxManifest(manifestPath)
  const daiPortal = sandboxPortal()
  const dai = manifest.deployments.find((d) => d.portal.toLowerCase() === daiPortal.toLowerCase())
  if (!dai) throw new Error(`sandbox manifest has no deployment ${daiPortal}`)

  let callExecutor: Address
  if (await hasCode(l1RpcUrl, dai.callExecutor)) {
    callExecutor = dai.callExecutor as Address
    console.log(`AI call demo already deployed: CallExecutor ${callExecutor}`)
    const demo = dai.aiCallDemo as AiCallDemo
    const vaultsLive =
      !!demo.vaults?.length &&
      (await Promise.all(demo.vaults.map((v) => hasCode(l1RpcUrl, v.vault)))).every(Boolean)
    if (vaultsLive) {
      console.log("AI call demo vaults already deployed")
    } else {
      const vaults = await deployVaults(l1RpcUrl, dai)
      const next = {
        ...manifest,
        deployments: manifest.deployments.map((d) =>
          d === dai ? { ...d, aiCallDemo: { ...demo, vaults } } : d,
        ),
      }
      atomicWrite(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
      console.log(`Wrote the AI call demo vaults into ${manifestPath}`)
      console.log(JSON.stringify(vaults, null, 2))
    }
  } else {
    const deployed = await deployAiCall(l1RpcUrl, dai)
    callExecutor = deployed.callExecutor
    const next = {
      ...manifest,
      deployments: manifest.deployments.map((d) =>
        d === dai ? { ...d, callExecutor, aiCallDemo: deployed.demo } : d,
      ),
    }
    atomicWrite(manifestPath, `${JSON.stringify(next, null, 2)}\n`)
    console.log(`Wrote AI call demo (CallExecutor ${callExecutor}) into ${manifestPath}`)
    console.log(JSON.stringify(deployed.demo, null, 2))
  }
  atomicWrite(
    RELAYER_ENV_PATH,
    withDotenvValue(RELAYER_ENV_PATH, RELAYER_PAYLOAD_EXECUTORS_KEY, callExecutor),
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}
