/**
 * The reads and calls an older build's Sky savings escrow still needs: its outcome, and the deploy
 * its recovery runs first. Moves into and out of Sky savings run on the multi-step executor.
 */
import {
  SkyEscrowAbi,
  SkyEscrowFactoryAbi,
  type SkyEscrowArgs,
} from "@obsidion/app-client/sky/sky_savings.js"
import {
  encodeFunctionData,
  isAddressEqual,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem"
import { loggedBefore, type L1LogPosition } from "./l1LogPosition.js"

/** One `EscrowRecovered`: a token the escrow's recovery account took back. */
export interface SkyEscrowRecovery {
  txHash: Hash
  /** The token the read asked for. */
  token: Address
  amount: bigint
  to: Address
  blockNumber: bigint
}

/**
 * What became of an escrow's DAI: its factory ran it, or its recovery account took tokens back. A
 * recovery lists each time it took back the token the read asked for, in log order. `assets`: the
 * run's DAI after its tip, which a Stake puts into the vault as USDS.
 */
export type SkyEscrowOutcome =
  | ({ kind: "ran"; assets: bigint; txHash: Hash } & L1LogPosition)
  | { kind: "recovered"; recoveries: SkyEscrowRecovery[] }

/**
 * The escrow's outcome in `fromBlock..toBlock`: the first of its `SkyEscrowExecuted` and its
 * `EscrowRecovered` of `token` logged after the `release` that paid it; undefined while it waits.
 * The caller bounds the range to what its provider serves. Anyone can fund and run the escrow, any
 * number of times, and anyone can submit the release in a tx of their own, so a run logged before
 * the release's log is a stranger's: neither Sky executor runs the escrow, they only pay it. The
 * first run or recovery after the release takes all it paid, and whatever reaches the escrow later
 * is someone else's. A recovery lists the `token` taken back before any such run.
 */
export async function readSkyEscrowOutcome(
  client: Pick<PublicClient, "getContractEvents">,
  args: {
    escrow: Address
    fromBlock: bigint
    toBlock: bigint
    release: L1LogPosition
    token: Address
  },
): Promise<SkyEscrowOutcome | undefined> {
  const { escrow, fromBlock, toBlock, release, token } = args
  const [ran, recovered] = await Promise.all([
    client.getContractEvents({
      address: escrow,
      abi: SkyEscrowAbi,
      eventName: "SkyEscrowExecuted",
      fromBlock,
      toBlock,
      strict: true,
    }),
    client.getContractEvents({
      address: escrow,
      abi: SkyEscrowAbi,
      eventName: "EscrowRecovered",
      fromBlock,
      toBlock,
      strict: true,
    }),
  ])
  const run = ran.find((log) => loggedBefore(release, log))
  const back = recovered.filter(
    (log) =>
      loggedBefore(release, log) &&
      isAddressEqual(log.args.token, token) &&
      !(run && loggedBefore(run, log)),
  )
  if (back.length > 0) {
    return {
      kind: "recovered",
      recoveries: back.map((log) => ({
        txHash: log.transactionHash,
        token: log.args.token,
        amount: log.args.amount,
        to: log.args.target,
        blockNumber: log.blockNumber,
      })),
    }
  }
  if (!run) return undefined
  const { transactionHash: txHash, blockNumber, logIndex } = run
  return { kind: "ran", assets: run.args.daiAmount, txHash, blockNumber, logIndex }
}

/** `factory.deploy(args)`: the Sky clone without the run. */
export function encodeSkyEscrowDeployOnly(args: SkyEscrowArgs): Hex {
  return encodeFunctionData({ abi: SkyEscrowFactoryAbi, functionName: "deploy", args: [args] })
}
