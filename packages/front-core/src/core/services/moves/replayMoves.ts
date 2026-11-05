// A fresh device has no record of the account's past moves, so the deposits they made into a base or
// a holding count in no balance until each is claimed again. The burns' recovery events carry each
// move's nonce, and the nonce derives the deposit's claim secret.
import type { OxideBridge } from "@obsidion/core/oxide"
import type { MoveBurn } from "@obsidion/sdk"
import { isAddressEqual } from "viem"
import type { Address, Hex } from "viem"
import type { MoveDirection } from "../../../engine/moveTransition"
import type { ReadyHolding } from "../holdings/listHoldings"
import type { MovesDeps } from "./moveFlows"

export type ReplayDeps = Pick<MovesDeps, "listed" | "adapters" | "routes" | "account" | "moves">

/** An L2 block's timestamp may run ahead of L1's clock; the deposit search starts this much before. */
export const REPLAY_CLOCK_MARGIN_MS = 60 * 60_000

const same = (a: string, b: string) => isAddressEqual(a as Address, b as Address)

/**
 * The bridges whose burns can be moves: each base's moving in, each holding's moving out. A spot
 * holding that is a yield holding's base is both.
 */
function moveSources(ready: ReadyHolding[]): OxideBridge[] {
  const sources: OxideBridge[] = []
  for (const bridge of ready.flatMap((h) => [h.base, h.held])) {
    if (!sources.some((s) => same(s.portal, bridge.portal))) sources.push(bridge)
  }
  return sources
}

/** The listed holding a burn on `bridge` moved, and which way, by the portal it deposits into. */
function moveOf(
  ready: ReadyHolding[],
  bridge: OxideBridge,
  burn: MoveBurn,
): { holding: ReadyHolding; direction: MoveDirection } | undefined {
  for (const holding of ready) {
    const { base, held } = holding
    if (same(base.portal, bridge.portal) && same(held.portal, burn.destination)) {
      return { holding, direction: "in" }
    }
    if (same(held.portal, bridge.portal) && same(base.portal, burn.destination)) {
      return { holding, direction: "out" }
    }
  }
  return undefined
}

/**
 * One pass: every move the account's burns made that no record holds is written, one write each,
 * with its deposit once the route made it. The settle pass claims them. Resolves to the moves
 * written.
 */
export async function replayMoves(deps: ReplayDeps, signal?: AbortSignal): Promise<number> {
  const { routes, account, moves } = deps
  await moves.ready
  const known = new Set(moves.list.get().records.map((r) => r.nonce.toLowerCase()))
  const ready = deps.listed.flatMap((l) => (l.holding ? [l.holding] : []))
  let written = 0
  for (const bridge of moveSources(ready)) {
    for (const burn of await account.moveBurns(bridge)) {
      if (signal?.aborted) return written
      const nonce = burn.nonce.toLowerCase() as Hex
      if (known.has(nonce)) continue
      const found = moveOf(ready, bridge, burn)
      if (!found) continue
      const { holding, direction } = found
      // `moveOf` matched the bridges the burn left and entered, which fix the tokens it moved.
      const route = await routes.read(holding, deps.adapters)
      if (!same(route.deployment.executor, burn.executor)) continue
      const commitment = await routes.commitment(account.salts(nonce).recipient, account.address)
      // Another account's move: its deposit opens to a secret this one does not hold.
      if (commitment.toLowerCase() !== burn.recipientCommitment.toLowerCase()) continue
      const scanFrom = await routes.blockAt(burn.timestampMs - REPLAY_CLOCK_MARGIN_MS)
      const deposit = await routes.findDeposit(route, {
        direction,
        recipientCommitment: burn.recipientCommitment,
        fromBlock: scanFrom,
      })
      const record = {
        id: `replayed-${burn.txHash}`,
        featureId: holding.featureId,
        direction,
        amount: burn.amount,
        route: { steps: burn.calls.map((c) => c.call), payloadBytes: burn.payloadBytes },
        nonce,
        recipientCommitment: burn.recipientCommitment,
        scanFrom,
        startTime: burn.timestampMs,
        replayedFrom: burn.txHash,
      }
      const event = deposit
        ? {
            type: "replayed" as const,
            record: {
              ...record,
              phase: "depositSeen" as const,
              deposit: {
                inboxIndex: deposit.inboxIndex,
                amount: deposit.amount,
                messageKey: deposit.messageKey,
              },
              l1: { depositTx: deposit.txHash },
            },
          }
        : { type: "replayed" as const, record: { ...record, phase: "released" as const } }
      if (await moves.apply(record.id, event)) written++
      known.add(nonce)
    }
  }
  return written
}
