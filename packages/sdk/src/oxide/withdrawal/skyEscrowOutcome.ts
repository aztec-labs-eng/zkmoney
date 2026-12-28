/**
 * What became of a Sky savings move an older build ran through an escrow of its own: how a device
 * with no record of the move finds the deposit it made.
 */
import { isAddressEqual, parseAbi, type Address, type Hash, type PublicClient } from "viem"

const SKY_ESCROW_EVENTS = parseAbi([
  "event SkyEscrowExecuted(uint8 indexed route, address indexed tipRecipient, uint256 daiAmount, uint256 deposited)",
  "event EscrowRecovered(address indexed token, address indexed target, uint256 amount)",
])

interface LogPosition {
  blockNumber: bigint
  logIndex: number
}

/** `ran`: it converted `assets` of DAI and deposited the result. `recovered`: its DAI went back to `to`. */
export type SkyEscrowOutcome = { txHash: Hash } & LogPosition &
  ({ kind: "ran"; assets: bigint } | { kind: "recovered"; to: Address })

const loggedBefore = (a: LogPosition, b: LogPosition) =>
  a.blockNumber < b.blockNumber || (a.blockNumber === b.blockNumber && a.logIndex < b.logIndex)

/**
 * The escrow's first run, or recovery of `token`, in `fromBlock..toBlock` after the `release` that
 * paid it; undefined while it waits. Anyone can fund and run the escrow, so a run logged before the
 * release is a stranger's, and the first one after it takes all the release paid.
 */
export async function readSkyEscrowOutcome(
  client: Pick<PublicClient, "getContractEvents">,
  args: {
    escrow: Address
    token: Address
    release: LogPosition
    fromBlock: bigint
    toBlock: bigint
  },
): Promise<SkyEscrowOutcome | undefined> {
  const { escrow, token, release, fromBlock, toBlock } = args
  const logs = await client.getContractEvents({
    address: escrow,
    abi: SKY_ESCROW_EVENTS,
    fromBlock,
    toBlock,
    strict: true,
  })
  for (const log of logs) {
    if (!loggedBefore(release, log)) continue
    const { transactionHash: txHash, blockNumber, logIndex } = log
    const at = { txHash, blockNumber, logIndex }
    if (log.eventName === "SkyEscrowExecuted")
      return { kind: "ran", assets: log.args.daiAmount, ...at }
    if (isAddressEqual(log.args.token, token))
      return { kind: "recovered", to: log.args.target, ...at }
  }
  return undefined
}
