// A fresh device has no record of the account's past moves, so the deposits they made into Main or
// a position count in no balance until each is claimed again. The burns' recovery events carry each
// move's nonce, and the nonce derives the deposit's claim secret.
import type { OxideBridge } from "@obsidion/core/oxide"
import type { VaultMoveBurn } from "@obsidion/sdk"
import { isAddressEqual } from "viem"
import type { Address, Hex } from "viem"
import type { PositionDirection } from "../../../engine/positionMoveTransition"
import type { VaultPosition } from "./listPositions"
import type { PositionsDeps } from "./positionMoveFlows"

export type ReplayDeps = Pick<
  PositionsDeps,
  "listed" | "conversions" | "routes" | "account" | "moves"
>

/** An L2 block's timestamp may run ahead of L1's clock; the deposit search starts this much before. */
export const REPLAY_CLOCK_MARGIN_MS = 60 * 60_000

const same = (a: string, b: string) => isAddressEqual(a as Address, b as Address)

/** The bridges whose burns can be moves: Main's moving in, each position's moving out. */
function moveSources(ready: VaultPosition[]) {
  const sources: { bridge: OxideBridge; direction: PositionDirection }[] = []
  const add = (bridge: OxideBridge, direction: PositionDirection) => {
    if (!sources.some((s) => same(s.bridge.portal, bridge.portal)))
      sources.push({ bridge, direction })
  }
  for (const position of ready) add(position.main, "in")
  for (const position of ready) add(position.position, "out")
  return sources
}

/** The listed position a burn on `bridge` moved, by the portal its route deposits into. */
function positionOf(
  ready: VaultPosition[],
  bridge: OxideBridge,
  direction: PositionDirection,
  burn: VaultMoveBurn,
): VaultPosition | undefined {
  return ready.find((p) =>
    direction === "in"
      ? same(p.main.portal, bridge.portal) && same(p.position.portal, burn.destination)
      : same(p.position.portal, bridge.portal) && same(p.main.portal, burn.destination),
  )
}

/**
 * One pass: every move the account's burns made that no record holds is written, one write each,
 * with its deposit once the route made it. The settle pass claims them. Resolves to the moves
 * written.
 */
export async function replayPositionMoves(deps: ReplayDeps, signal?: AbortSignal): Promise<number> {
  const { routes, account, moves } = deps
  await moves.ready
  const known = new Set(moves.list.get().records.map((r) => r.nonce.toLowerCase()))
  const ready = deps.listed.flatMap((l) => (l.position ? [l.position] : []))
  let written = 0
  for (const { bridge, direction } of moveSources(ready)) {
    for (const burn of await account.moveBurns(bridge)) {
      if (signal?.aborted) return written
      const nonce = burn.nonce.toLowerCase() as Hex
      if (known.has(nonce)) continue
      const position = positionOf(ready, bridge, direction, burn)
      if (!position) continue
      const route = await routes.read(position, deps.conversions)
      const { deployment } = route
      if (
        !same(deployment.executor, burn.executor) ||
        !same(deployment.vault.address, burn.vault)
      ) {
        continue
      }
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
        featureId: position.featureId,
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
