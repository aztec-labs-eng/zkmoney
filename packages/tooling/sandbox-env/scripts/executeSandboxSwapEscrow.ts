/**
 * Manually complete a sandbox swap-on-withdraw. The arguments are the withdrawal record's committed
 * escrow args — the tip is whatever the wallet's simulation priced at confirm, never a constant.
 *
 * Usage: pnpm exec tsx scripts/executeSandboxSwapEscrow.ts <swapOutput> <recipient> <swapRecoveryCommitment> <swapRelayerTip> <swapNonce> [swapDaiForGas] [swapMinEthForGas]
 *
 * E2E_L1_PRIVATE_KEY selects the executor; without it the script falls back to the anvil deployer.
 */
import { SwapEscrowAbi, SwapEscrowFactoryAbi } from "@oxide/l1-contracts"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"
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
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

const L1_RPC_URL = process.env.L1_RPC_URL || "http://localhost:8545"

// The SwapEscrow getter naming each route's output token. ETH holds WETH, which the leg unwraps.
const OUTPUT_TOKEN_GETTER: Record<SwapOnWithdrawOutput, "USDC" | "USDT" | "WETH"> = {
  USDC: "USDC",
  USDT: "USDT",
  ETH: "WETH",
}

const erc20Abi = parseAbi(["function balanceOf(address owner) view returns (uint256)"])

async function main(): Promise<void> {
  const [outputArg, recipientArg, recoveryArg, tipArg, nonceArg, daiForGasArg, minEthArg] =
    process.argv.slice(2)
  if (!outputArg || !recipientArg || !recoveryArg || tipArg === undefined || !nonceArg) {
    throw new Error(
      "usage: executeSandboxSwapEscrow.ts <swapOutput USDC|USDT|ETH> <recipient> <swapRecoveryCommitment> <swapRelayerTip> <swapNonce> [swapDaiForGas] [swapMinEthForGas]",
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
    daiForGas: BigInt(daiForGasArg ?? 0),
    minEthForGas: BigInt(minEthArg ?? 0),
    recoveryCommitment: recoveryArg as Hex,
    relayerTip: BigInt(tipArg),
    nonce: nonceArg as Hex,
  }

  const tuple = sandboxTuple(readSandboxManifest(SANDBOX_MANIFEST_PATH), sandboxPortal())
  const factory = tuple.swapEscrowFactoryV2 as Address
  if (!factory) throw new Error("manifest lacks swapEscrowFactoryV2")

  // deployAndExecute is permissionless and pays its relayer tip to msg.sender, so the executor is
  // deliberately not the deployer: production runs it as the relayer. E2E_L1_PRIVATE_KEY is the
  // caller's own funded account, which keeps this off the deployer nonce a shared stack serializes.
  const account = process.env.E2E_L1_PRIVATE_KEY
    ? privateKeyToAccount(process.env.E2E_L1_PRIVATE_KEY as Hex)
    : mnemonicToAccount(ANVIL_TEST_MNEMONIC)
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
  const callerDaiBefore = await daiBalance(publicClient, tuple.token as Address, account.address)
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
  const callerDaiAfter = await daiBalance(publicClient, tuple.token as Address, account.address)

  console.log(`DEPLOY_TX: ${hash}`)
  console.log(`SWAP_OUTPUT_DELTA: ${after - before}`)
  // The escrow pays its committed tip to whoever runs it: here the sending account.
  console.log(`RELAYER_TIP_PAID: ${callerDaiAfter - callerDaiBefore}`)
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
