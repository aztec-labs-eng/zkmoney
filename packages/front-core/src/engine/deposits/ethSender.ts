import type { Address, Hash } from "viem"
import { within, task, type Task } from "../runtime/runtime"
import { derived } from "../store/store"
import type { SipaDeposit, SipaDeposits } from "./sipaDeposits"

export interface EthSenderDeps {
  deposits: Pick<SipaDeposits, "view" | "apply">
  /** Who sent `sipa` the ETH its sweep took; undefined when nobody can be named. Throws when a read fails. */
  read(sipa: Address, sweepTxHash: Hash): Promise<{ from: Address; txHash: Hash } | undefined>
}

/**
 * Swept deposits with no sender. The scan names a token's off its `Transfer`, and a bridge-in names
 * a fill's, so what is left was paid in ETH.
 */
const unsent = (deposits: readonly SipaDeposit[]) =>
  deposits.filter(
    (d) =>
      !!d.sweeps?.length &&
      !d.fundingFromAddress &&
      !d.ethSenderRead &&
      !d.direct &&
      d.funding !== "bridge",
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
      ({ records, loaded }) => loaded && unsent(records).length > 0,
    ),
    every: 30_000,
    backoff: { baseMs: 30_000, maxMs: 600_000 },
    async run({ signal }) {
      const [deposit] = unsent(deps.deposits.view.get().records).sort(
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
