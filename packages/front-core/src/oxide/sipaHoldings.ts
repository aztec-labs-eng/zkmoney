/** What many SIPAs hold at the head, on an RPC that takes the compact read and on one that does not. */
import type { Address, PublicClient } from "viem"
import { chunk } from "@aztec-labs/foundation/collection"
import { bestEffort } from "@obsidion/core/errors"
import {
  BALANCE_CALLS_PER_MULTICALL,
  readSipaHoldings,
  readSipaHoldingsAtHead,
  type SipaHoldings,
} from "@obsidion/sdk"

/**
 * Each of `sipas`' balance of each of `tokens` plus its ETH, keyed like {@link SipaHoldings}, and
 * the head's timestamp. A SIPA no read answered for is missing, never empty: the caller fails its
 * pass, so the Runtime spaces the next one.
 *
 * Multicall3 reads at once what the compact read did not, whatever the reason: a browser shows an
 * RPC's refusal without CORS headers as a lost connection, so the two cannot be told apart, and a
 * refusal must not hide a payment.
 */
export async function readHoldings(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
): Promise<Partial<SipaHoldings> & Pick<SipaHoldings, "balances">> {
  if (sipas.length === 0) return { balances: new Map() }
  const compact = await bestEffort("balance.unread", readSipaHoldings(publicClient, sipas, tokens))
  const balances = new Map(compact?.balances)
  let timestamp = compact?.timestamp

  // A Multicall3 call carries about 450 bytes for each balance, so 1,000 of them already make a
  // request of 445 KB, and the number of requests grows with the addresses. They go one at a time,
  // up to the first that fails, so an RPC that is down is asked for one group and not all.
  const unread = sipas.filter((sipa) => !balances.has(sipa.toLowerCase()))
  // One of the calls reads the timestamp.
  const size = Math.max(1, Math.floor((BALANCE_CALLS_PER_MULTICALL - 1) / (tokens.length + 1)))
  for (const group of chunk(unread, size)) {
    const read = await bestEffort(
      "balance.unread",
      readSipaHoldingsAtHead(
        publicClient,
        group.map((sipa) => ({ sipa, tokens })),
      ),
    )
    if (!read) break
    timestamp ??= read.timestamp
    for (const [sipa, held] of read.balances) balances.set(sipa, held)
  }
  return { timestamp, balances }
}
