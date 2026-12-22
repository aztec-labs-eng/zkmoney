import type { Address, Hash } from "viem"
import { MAINNET_WETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import { within, task, type Task } from "../runtime/runtime"
import { derived } from "../store/store"
import type { SipaDeposit, SipaDeposits } from "./sipaDeposits"

export interface EthSenderDeps {
  deposits: Pick<SipaDeposits, "view" | "apply">
  /** The L1 `read` reads: a deposit made on another is never due. */
  l1ChainId: number
  /** Who sent `sipa` the ETH its sweep took; undefined when nobody can be named. Throws when a read fails. */
  read(sipa: Address, sweepTxHash: Hash): Promise<{ from: Address; txHash: Hash } | undefined>
}

/**
 * Deposits whose first sweep credited WETH and is unread: ETH is wrapped into it, and only the
 * sweep's receipt tells the two apart. A `fundingFromAddress` settles nothing, since a token sent to
 * the same address sets it.
 */
const unread = (deposits: readonly SipaDeposit[], l1ChainId: number) =>
  deposits.filter(
    (d) =>
      d.ethSender === undefined &&
      d.l1ChainId === l1ChainId &&
      !d.direct &&
      d.sweeps?.[0]?.tokenAddress?.toLowerCase() === MAINNET_WETH.toString().toLowerCase(),
  )

/**
 * Names who sent each ETH deposit, which leaves no log for the scan to read. A read takes several
 * full blocks, so a pass reads one deposit: the longest untried, then the newest, so one that keeps
 * failing holds no other back.
 */
export function ethSender(deps: EthSenderDeps): Task {
  /** The turn each deposit address was last tried on. */
  const triedOn = new Map<string, number>()
  let turn = 0
  const lastTried = (d: SipaDeposit) => triedOn.get(d.sipaAddress) ?? 0
  return task("ethSender", {
    needs: {},
    when: derived(
      [deps.deposits.view],
      ({ records, loaded }) => loaded && unread(records, deps.l1ChainId).length > 0,
    ),
    every: 30_000,
    backoff: { baseMs: 30_000, maxMs: 600_000 },
    async run({ signal }) {
      const [deposit] = unread(deps.deposits.view.get().records, deps.l1ChainId).sort(
        (a, b) => lastTried(a) - lastTried(b) || b.startTime - a.startTime,
      )
      if (!deposit) return
      const { sipaAddress: address, sweeps } = deposit
      triedOn.set(address, ++turn)
      const sender = await within(deps.read(address, sweeps![0]!.sweepTxHash), "ETH sender", {
        signal,
      })
      await deps.deposits.apply(address, { type: "ethSenderRead", ...(sender && { sender }) })
    },
  })
}
