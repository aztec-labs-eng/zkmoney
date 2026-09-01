/**
 * Complete a sandbox swap-on-withdraw by hand: deploy the escrow and run the swap through
 * `SwapEscrowFactory.deploy`, then report the recipient's output-token delta.
 *
 * This is the permissionless self-execution path the factory documents — anyone may call `deploy`
 * and keep the tip. The e2e needs it because the sandbox relayer cannot complete a swap at the
 * current vendor pin: with `--allow-unprofitable` its L1-operation submitter accepts a zero-payout
 * quote, so it fires `deploy` while the escrow is still unfunded, that call no-ops, and the
 * operation is marked `executed` for good. Fixing the ordering is an upstream oxide change
 * (https://linear.app/aztec-labs/issue/OX-905) that has a fix in review (oxide#418) but not yet at
 * the vendor pin; once it lands, this script should be revisited.
 *
 * Usage: tsx scripts/executeSandboxSwapEscrow.ts <route> <recipient> <relayerTip> <nonce>
 * Output line to parse: `SWAP_OUTPUT_DELTA: <raw units>`
 */
import { readFileSync } from "fs"
import { resolve } from "path"
import { SwapEscrowAbi, SwapEscrowFactoryAbi } from "@oxide/l1-contracts"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

const HERE = resolve(new URL(".", import.meta.url).pathname)
const MANIFEST_JSON = resolve(HERE, "../config-service/generated/oxide/sandbox.json")
const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"
const VERSION = process.env.OXIDE_VERSION || "v4"

// SwapEscrow.Args.route; the ETH leg pays native ETH, so its balance is read as such.
const ROUTE_TOKEN_GETTER = ["USDC", "USDT", "WETH"] as const

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"])

async function main(): Promise<void> {
  const [routeArg, recipientArg, tipArg, nonceArg] = process.argv.slice(2)
  if (!routeArg || !recipientArg || tipArg === undefined || !nonceArg) {
    throw new Error(
      "usage: executeSandboxSwapEscrow.ts <route 0|1|2> <recipient> <relayerTip> <nonce>",
    )
  }
  const route = Number(routeArg)
  const getter = ROUTE_TOKEN_GETTER[route]
  if (!getter) throw new Error(`unknown route ${routeArg}`)
  const recipient = recipientArg as Address
  const args = {
    route,
    recipient,
    relayerTip: BigInt(tipArg),
    nonce: nonceArg as Hex,
  }

  const manifest = JSON.parse(readFileSync(MANIFEST_JSON, "utf8"))
  const { tuple } = extractOxideEnvTuple(manifest, VERSION)
  const factory = tuple.swapEscrowFactory as Address
  if (!factory) throw new Error("manifest lacks swapEscrowFactory")

  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(L1_RPC_URL) })

  const implementation = (await publicClient.readContract({
    address: factory,
    abi: SwapEscrowFactoryAbi,
    functionName: "IMPLEMENTATION",
  })) as Address
  const tokenOut = (await publicClient.readContract({
    address: implementation,
    abi: SwapEscrowAbi,
    functionName: getter,
  } as never)) as Address

  // The ETH route unwraps WETH to native ETH; the stables pay their mock ERC20.
  const balanceOf = async (): Promise<bigint> =>
    route === 2
      ? publicClient.getBalance({ address: recipient })
      : ((await publicClient.readContract({
          address: tokenOut,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [recipient],
        })) as bigint)

  const escrow = (await publicClient.readContract({
    address: factory,
    abi: SwapEscrowFactoryAbi,
    functionName: "predictEscrowAddress",
    args: [args],
  } as never)) as Address
  console.log(`ESCROW: ${escrow}`)
  console.log(`ESCROW_DAI: ${await daiBalance(publicClient, tuple.token as Address, escrow)}`)

  const before = await balanceOf()
  const hash = await walletClient.writeContract({
    address: factory,
    abi: SwapEscrowFactoryAbi,
    functionName: "deploy",
    args: [args],
    chain: foundry,
    account,
  } as never)
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`factory.deploy reverted (${hash})`)
  const after = await balanceOf()

  console.log(`DEPLOY_TX: ${hash}`)
  console.log(`SWAP_OUTPUT_DELTA: ${after - before}`)
}

async function daiBalance(
  publicClient: ReturnType<typeof createPublicClient>,
  token: Address,
  owner: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [owner],
  })) as bigint
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
