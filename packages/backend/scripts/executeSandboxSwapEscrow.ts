/**
 * Complete a sandbox swap-on-withdraw by hand: deploy the escrow and run the swap through
 * `SwapEscrowFactory.deployAndExecute`, then report the recipient's output-token delta.
 *
 * This is the permissionless self-execution path the factory documents — anyone may call
 * `deployAndExecute` and keep the tip. The e2e needs it because the sandbox relayer cannot complete a swap at the
 * current vendor pin: with `--allow-unprofitable` its L1-operation submitter accepts a zero-payout
 * quote, so it fires `deployAndExecute` while the escrow is still unfunded, that call no-ops, and the
 * operation is marked `executed` for good. Fixing the ordering is an upstream oxide change
 * (https://linear.app/aztec-labs/issue/OX-905) that has a fix in review (oxide#418) but not yet at
 * the vendor pin; once it lands, this script should be revisited.
 *
 * Usage: pnpm exec tsx scripts/executeSandboxSwapEscrow.ts <swapOutput> <recipient> <swapRecoveryAddress> <swapRelayerTip> <swapNonce>
 * The five arguments are named after the WithdrawalRecord fields they come from, so a record read
 * out of local storage transcribes straight onto the command line.
 * Output line to parse: `SWAP_OUTPUT_DELTA: <raw units>`
 */
import { resolve } from "path"
import { SwapEscrowAbi, SwapEscrowFactoryAbi } from "@oxide/l1-contracts"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import {
  SWAP_ON_WITHDRAW_OUTPUTS,
  swapRouteForOutput,
  type SwapOnWithdrawOutput,
} from "@obsidion/sdk"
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

// The SwapEscrow getter naming each route's output token. ETH holds WETH, which the leg unwraps.
const OUTPUT_TOKEN_GETTER: Record<SwapOnWithdrawOutput, "USDC" | "USDT" | "WETH"> = {
  USDC: "USDC",
  USDT: "USDT",
  ETH: "WETH",
}

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"])

async function main(): Promise<void> {
  const [outputArg, recipientArg, recoveryArg, tipArg, nonceArg] = process.argv.slice(2)
  if (!outputArg || !recipientArg || !recoveryArg || tipArg === undefined || !nonceArg) {
    throw new Error(
      "usage: executeSandboxSwapEscrow.ts <swapOutput USDC|USDT|ETH> <recipient> <swapRecoveryAddress> <swapRelayerTip> <swapNonce>",
    )
  }
  const output = outputArg.toUpperCase() as SwapOnWithdrawOutput
  if (!SWAP_ON_WITHDRAW_OUTPUTS.includes(output)) {
    throw new Error(
      `unknown swapOutput ${outputArg} — expected one of ${SWAP_ON_WITHDRAW_OUTPUTS.join(", ")}`,
    )
  }
  const getter = OUTPUT_TOKEN_GETTER[output]
  const recipient = recipientArg as Address
  const args = {
    route: swapRouteForOutput(output),
    recipient,
    recoveryAddress: recoveryArg as Address,
    relayerTip: BigInt(tipArg),
    nonce: nonceArg as Hex,
  }

  const tuple = sandboxTuple(readSandboxManifest(MANIFEST_JSON), sandboxPortal())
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
    output === "ETH"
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
    functionName: "deployAndExecute",
    args: [args],
    chain: foundry,
    account,
  } as never)
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt.status !== "success") throw new Error(`factory.deployAndExecute reverted (${hash})`)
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
