// A token position sent to an L1 address or a user's SIPA through the Positions service, as the
// wallet's Invest sheet sends it: swapped into another token position's token, unwrapped, or as it is.
import { erc20Abi, formatUnits } from "viem"
import type { Address } from "viem"
import { sipaSees } from "./sipa.js"
import type { Opened } from "./session.js"

const POLL_MS = 3_000

export interface Unit {
  symbol: string
  decimals: number
}

export interface Send {
  featureId: string
  amount: bigint
  recipient: Address
  /** The token position whose token `recipient` gets. */
  as: { featureId: string; token: Address }
  native: boolean
  /** Set when `recipient` is a user's SIPA. */
  sipa?: true
  /** Printed under the recipient line. */
  note?: string
}

/** Sends, then waits up to `waitMs` until the recipient holds it, and a SIPA's sweep takes it. */
export async function sendPosition(
  opened: Opened,
  send: Send,
  units: { source: Unit; out: Unit },
  waitMs: number,
  log: (line: string) => void,
): Promise<void> {
  const { session, positions } = opened
  const { featureId, amount, recipient, native } = send
  const to = { recipient, as: send.as.featureId, native }
  const shown = (value: bigint, unit: Unit) => `${formatUnits(value, unit.decimals)} ${unit.symbol}`
  const quote = await positions.quoteSend(featureId, amount, to)
  log(`send ${shown(amount, units.source)} to ${recipient}${send.sipa ? " (SIPA)" : ""}`)
  log(`  relayer tip   ${shown(quote.relayerTip, units.source)}`)
  if (quote.path) {
    const hops = quote.path.hops.map((h) => `${h.fee / 10_000}% ${h.tokenOut}`).join(" > ")
    log(`  swap          ${quote.path.tokenIn} > ${hops}`)
  }
  const floor = quote.path ? ` at the pool now, at least ${shown(quote.minOut, units.out)}` : ""
  log(`  pays          ${shown(quote.out, units.out)}${floor}`)
  const sees = send.sipa
    ? await sipaSees(opened, send.as.token, units.out.symbol)
    : `${recipient} holds it on L1`
  log(`  recipient     ${sees}`)
  if (send.note) log(`  note          ${send.note}`)
  const balance = () =>
    native
      ? session.l1.getBalance({ address: recipient })
      : session.l1.readContract({
          address: send.as.token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [recipient],
        })
  const before = await balance()
  const burned = await positions.send(featureId, amount, to)
  log(`  L2 burn       ${burned.l2TxHash} (block ${burned.blockNumber ?? "?"})`)
  const deadline = Date.now() + waitMs
  const until = async (done: (now: bigint) => boolean) => {
    while (Date.now() < deadline) {
      const now = await balance()
      if (done(now)) return now
      await session.advance()
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
    return undefined
  }
  const arrived = await until((now) => now > before)
  if (arrived === undefined) {
    log(`  not yet received after ${waitMs / 1000}s; the relayer releases it once it sees the burn`)
    return
  }
  log(`  received      ${shown(arrived - before, units.out)} at ${recipient}`)
  if (!send.sipa || sees.startsWith("stray")) return
  await untilSwept(opened, send.as.token, recipient, deadline, log)
}

/** Waits until `deadline` for the relayer to sweep `sipa`'s `token`, driving L2 blocks. */
export async function untilSwept(
  opened: Opened,
  token: Address,
  sipa: Address,
  deadline: number,
  log: (line: string) => void,
): Promise<void> {
  const { session } = opened
  while (Date.now() < deadline) {
    const held = await session.l1.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [sipa],
    })
    if (held === 0n) {
      log("  swept         into its bridge")
      return
    }
    await session.advance()
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  log("  not yet swept: the relayer sweeps it once the resolver's watcher reports it")
}
