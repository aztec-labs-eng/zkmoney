import { parseAbiItem, type Address, type Hash, type PublicClient } from "viem"

const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

const PORTAL_RELEASE = parseAbiItem(
  "event WithdrawalOrRefund(uint8 indexed flow, bytes32 indexed nullifier, address indexed executor, uint256 executionAmount)",
)

/** `IExecutor.Flow.Withdrawal`: a release a user's burn asked for, never a refund. */
const WITHDRAWAL_FLOW = 0

/**
 * What a donation link has raised: the sum and count of `token` transfers on Ethereum to `recipient`
 * from the withdrawal executors (`payers`) that the zk.money `portal` ran as a withdrawal. A
 * withdrawal's release is its executor's transfer inside the portal's release tx, so a transfer
 * counts only when that same tx carries the portal's withdrawal event: refunds, and anything the
 * executors pay outside a zk.money withdrawal, are left out. It names no sender.
 */
export async function donationTotal(
  client: Pick<PublicClient, "getLogs">,
  args: {
    token: Address
    recipient: Address
    payers: readonly Address[]
    /** The zk.money portal whose withdrawals count. */
    portal: Address
    /** The first block that can hold a release, such as the deployment's. */
    fromBlock?: bigint
  },
): Promise<{ total: bigint; count: number }> {
  if (args.payers.length === 0) return { total: 0n, count: 0 }
  const fromBlock = args.fromBlock ?? 0n
  const [transfers, releases] = await Promise.all([
    client.getLogs({
      address: args.token,
      event: TRANSFER,
      args: { from: [...args.payers], to: args.recipient },
      fromBlock,
      toBlock: "latest",
      strict: true,
    }),
    client.getLogs({
      address: args.portal,
      event: PORTAL_RELEASE,
      args: { flow: WITHDRAWAL_FLOW, executor: [...args.payers] },
      fromBlock,
      toBlock: "latest",
      strict: true,
    }),
  ])
  const released = new Set<Hash>(releases.map((log) => log.transactionHash))
  const donations = transfers.filter((log) => released.has(log.transactionHash))
  return {
    total: donations.reduce((sum, log) => sum + log.args.value, 0n),
    count: donations.length,
  }
}
