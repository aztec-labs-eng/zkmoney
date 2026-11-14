// What the stablecoin withdrawal executor pays a payout's recipient, read off the executor itself: the portal's call is
// simulated with the executor holding the release, so the PSM's or the pools' own math prices it.
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { StablecoinWithdrawalExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@oxide/l1-contracts/deposit_tokens.js"
import { encodeExecutorRelayerPayload } from "@oxide/oxide-lib/executor.js"
import {
  StablecoinWithdrawalRoute,
  encodeStablecoinWithdrawalPayload,
} from "@oxide/oxide-lib/stablecoin_withdrawal_executor.js"
import {
  BaseError,
  bytesToHex,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  numberToHex,
  slice,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { MULTICALL3_ADDRESS } from "../../services/sipa/sipaClaim.js"
import {
  findBalanceOfSlot,
  mappingSlot,
  MULTICALL3_ETH_BALANCE_ABI,
} from "../escrow/swapOnWithdrawSimulator.js"
import { bufferedMinOut } from "../holdings/moveQuote.js"

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/** The simulation opens no recovery: the commitment only needs to be nonzero and fit 248 bits. */
const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.stablecoin-payout.simulation"),
).slice(4)}` as Hex

const SIMULATION_TIP_RECIPIENT = slice(
  keccak256(new TextEncoder().encode("obsidion.stablecoin-payout.simulation-tip-recipient")),
  12,
)

const OUTPUT_TOKENS = { USDC: MAINNET_USDC, USDT: MAINNET_USDT } as const

/** The decimals of what a payout pays: USDC and USDT have 6 on mainnet, where alone the executor swaps. */
export const stablecoinPayoutDecimals = (output: "DAI" | "USDC" | "USDT"): number =>
  output === "DAI" ? DEFAULT_DECIMALS : 6

/**
 * How far under the quote a payout's `minOut` sits: the PSM's fee or the pool's price can move while the burn is
 * proven, and a release under `minOut` waits for `recover`.
 */
export const STABLECOIN_PAYOUT_BUFFER_BPS = 50n

/** The `minOut` a payout the quote priced at `expectedOut` commits to. */
export function stablecoinPayoutMinOut(expectedOut: bigint): bigint {
  return bufferedMinOut(expectedOut, STABLECOIN_PAYOUT_BUFFER_BPS)
}

/**
 * Whether a deployment's stablecoin withdrawal executor swaps to USDC and USDT: only one that pays mainnet DAI does.
 */
export function stablecoinSwapsOffered(tuple: {
  stablecoinWithdrawalExecutor?: string
  token?: string
}): boolean {
  return (
    !!tuple.stablecoinWithdrawalExecutor &&
    tuple.token !== undefined &&
    EthAddress.fromString(tuple.token).equals(MAINNET_DAI)
  )
}

export interface StablecoinPayoutQuoteArgs {
  /** The deployment's stablecoin withdrawal executor, which pays mainnet DAI. */
  executor: Address
  /** Its portal: the only caller it accepts. */
  portal: Address
  /** The portal's asset, DAI. */
  token: Address
  output: "DAI" | "USDC" | "USDT"
  /** DAI the executor swaps to ETH for the recipient first. */
  daiForGas?: bigint
  /** What the burn withdraws, before the prover tip. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
  recipient: Address
}

export interface StablecoinPayoutQuote {
  /** In the output's decimals. */
  amountOut: bigint
  /** ETH the gas share pays, wei: 0 when the pool is off the price feed, and the executor skips it. */
  gasOut: bigint
}

/**
 * What the recipient would get were the release run now. A gas share the pool skips now is priced as paid, so a
 * `minOut` off the quote holds whether the release buys the ETH or not. Throws when the release reverts: the PSM is
 * halted or short of USDC, a pool cannot fill, or the price feed is stale.
 */
export async function quoteStablecoinPayout(
  client: Pick<PublicClient, "simulateBlocks" | "readContract">,
  args: StablecoinPayoutQuoteArgs,
): Promise<StablecoinPayoutQuote> {
  const balanceOfSlot = await findBalanceOfSlot(client, args.token)
  const daiForGas = args.daiForGas ?? 0n
  const executed = args.amount - args.proverTip
  const quote = await simulateRelease(client, args, balanceOfSlot, executed, daiForGas)
  if (daiForGas === 0n || quote.gasOut > 0n) return quote
  const route = await simulateRelease(client, args, balanceOfSlot, executed - daiForGas, 0n)
  return { amountOut: route.amountOut, gasOut: 0n }
}

/** The recipient's gains when the executor, holding `executed`, runs the release. */
async function simulateRelease(
  client: Pick<PublicClient, "simulateBlocks">,
  args: StablecoinPayoutQuoteArgs,
  balanceOfSlot: bigint,
  executed: bigint,
  daiForGas: bigint,
): Promise<StablecoinPayoutQuote> {
  const output =
    args.output === "DAI" ? args.token : (OUTPUT_TOKENS[args.output].toString() as Address)
  const userPayload = encodeStablecoinWithdrawalPayload({
    route: StablecoinWithdrawalRoute[args.output],
    recipient: EthAddress.fromString(args.recipient),
    daiForGas,
    minOut: args.output === "DAI" ? 0n : 1n,
    recoveryCommitment: SIMULATION_COMMITMENT,
    relayerTip: args.relayerTip,
  })
  const relayerPayload = encodeExecutorRelayerPayload({
    tipRecipient: EthAddress.fromString(SIMULATION_TIP_RECIPIENT),
  })
  const balanceOf = {
    to: output,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [args.recipient] }),
  }
  const ethBalance = {
    to: MULTICALL3_ADDRESS,
    data: encodeFunctionData({
      abi: MULTICALL3_ETH_BALANCE_ABI,
      functionName: "getEthBalance",
      args: [args.recipient],
    }),
  }
  const [block] = await client.simulateBlocks({
    blocks: [
      {
        stateOverrides: [
          {
            address: args.token,
            stateDiff: [
              {
                slot: mappingSlot(args.executor, balanceOfSlot),
                value: numberToHex(executed, { size: 32 }),
              },
            ],
          },
        ],
        calls: [
          balanceOf,
          ethBalance,
          {
            account: args.portal,
            to: args.executor,
            data: encodeFunctionData({
              abi: StablecoinWithdrawalExecutorAbi,
              functionName: "execute",
              args: [
                WITHDRAWAL_FLOW,
                executed,
                bytesToHex(userPayload),
                bytesToHex(relayerPayload),
              ],
            }),
          },
          balanceOf,
          ethBalance,
        ],
      },
    ],
  })
  const [before, ethBefore, run, after, ethAfter] = block?.calls ?? []
  if (!before || !ethBefore || !run || !after || !ethAfter) {
    throw new Error("the payout simulation returned no calls")
  }
  if (run.status === "failure") {
    const reason = run.error instanceof BaseError ? run.error.shortMessage : run.error.message
    throw new Error(`the stablecoin payout reverts: ${reason}`, { cause: run.error })
  }
  const read = (call: { data: Hex }) =>
    decodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", data: call.data })
  const eth = (call: { data: Hex }) =>
    decodeFunctionResult({
      abi: MULTICALL3_ETH_BALANCE_ABI,
      functionName: "getEthBalance",
      data: call.data,
    })
  return { amountOut: read(after) - read(before), gasOut: eth(ethAfter) - eth(ethBefore) }
}
