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

export interface SkyEscrowRecovery {
  txHash: Hash
  token: Address
  amount: bigint
  to: Address
  blockNumber: bigint
}

export type SkyEscrowOutcome =
  | ({ kind: "ran"; assets: bigint; txHash: Hash } & L1LogPosition)
  | { kind: "recovered"; recoveries: SkyEscrowRecovery[] }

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

export function encodeSkyEscrowDeployOnly(args: SkyEscrowArgs): Hex {
  return encodeFunctionData({ abi: SkyEscrowFactoryAbi, functionName: "deploy", args: [args] })
}
