import { parseAbiItem, type Address, type PublicClient } from "viem"

const TRANSFER = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)",
)

/**
 * What a donation link has raised: the sum and count of `token` transfers on Ethereum from the
 * withdrawal executors (`payers`) to `recipient`. A withdrawal's release is its executor's transfer,
 * so this counts every zk.money withdrawal to the address and names no sender.
 */
export async function donationTotal(
  client: Pick<PublicClient, "getLogs">,
  args: {
    token: Address
    recipient: Address
    payers: readonly Address[]
    /** The first block that can hold a release, such as the deployment's. */
    fromBlock?: bigint
  },
): Promise<{ total: bigint; count: number }> {
  if (args.payers.length === 0) return { total: 0n, count: 0 }
  const logs = await client.getLogs({
    address: args.token,
    event: TRANSFER,
    args: { from: [...args.payers], to: args.recipient },
    fromBlock: args.fromBlock ?? 0n,
    toBlock: "latest",
    strict: true,
  })
  return {
    total: logs.reduce((sum, log) => sum + log.args.value, 0n),
    count: logs.length,
  }
}
