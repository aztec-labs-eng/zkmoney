/**
 * The Long shot screen's commands: pick stake and odds, play, and follow a bet until its draw is known. The bet proves
 * and sends after the passkey approves it, under its own operation, while the dial already spins. A bet's draw is read
 * off its drand round the moment it is published, before any settle.
 */
import { bestEffort, memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { longShotPayout, multipleOf } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { multipleFigure } from "../../../ui/format"
import { predictedLandsAt } from "../../doubler/doubler"
import {
  failureCodeOf,
  isFlowCancelled,
  runBackgroundOperation,
  runOperation,
} from "../../operations/operations"
import {
  claimRunning,
  clampStake,
  longShotAmount,
  playablePot,
  revealedOutcome,
  revealedShot,
  shotLandsAt,
  shotOutcome,
  shotPrize,
  type PlacedShot,
} from "../longShot"
import shared from "../longShot.copy"
import { sendOptions, type LongShotSnapshot } from "../longShotReads"
import copy from "./LongShotScreen.copy"
import {
  INITIAL_LONG_SHOT,
  longShotTransition,
  type LongShotEvent,
  type LongShotFlowState,
  type OfferedShot,
} from "./longShotTransition"

export interface LongShotFlow {
  state: ReadonlyStore<LongShotFlowState>
  start(signal: AbortSignal): void
  /** Offers a shot of `(stake, prize)` on `pot`: the sheet shows its stake, payout and chance. */
  openSheet(pot: bigint, stake: bigint, prize: bigint): void
  closeSheet(): void
  acceptMoved(): void
  play(): Promise<void>
  showShot(): void
  showPot(): void
  landed(): void
}

/** The chain's pending bet, as this wallet placed it. */
const placedOf = ({ bet, pot, stake, prize }: PlacedShot): PlacedShot => ({
  bet,
  pot,
  stake,
  prize,
})

/** Re-fits an offered shot onto `pot`, keeping the player's stake when the pot still covers it. */
export function offerForPot(
  pot: bigint,
  stake: bigint,
  multiple: number,
  config: { minStake: bigint },
): OfferedShot {
  const fittedStake = clampStake(stake, pot, config)
  const prize = shotPrize(pot, fittedStake, multiple)
  return { pot, stake: fittedStake, prize, multiple: multipleOf(prize, fittedStake) }
}

export function openLongShotFlow(
  session: Pick<Session, "operations" | "page" | "longShot">,
  fragment: string,
  /** A signed-in account: only it plays, and only its own bets are followed to their claim. */
  account: boolean,
): LongShotFlow {
  const { page, longShot } = session
  const entry = longShot.snapshot(fragment)
  const state = memoryStore<LongShotFlowState>(INITIAL_LONG_SHOT)
  const dispatch = (event: LongShotEvent) => state.set(longShotTransition(state.get(), event))
  const read = (): LongShotSnapshot | undefined => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }
  /** The reveal this screen holds: one round at a time. */
  let revealing: { round: bigint; off: () => void } | undefined
  const stopRevealing = () => {
    revealing?.off()
    revealing = undefined
  }

  /** Readies the offered bet, so the play sends straight after the passkey; the play readies it again if this fails. */
  const prepare = (pot: bigint, stake: bigint, prize: bigint) => {
    if (!account) return
    void bestEffort(
      "unknown",
      longShot.client(fragment).then((client) => client.prepare(pot, stake, prize)),
    )
  }

  /** Shows the draw of the pending bet's round, and, for this wallet's own bet, its outcome. */
  const showReveal = (snapshot: LongShotSnapshot, draw: bigint) => {
    const { pending, config } = snapshot
    if (!pending) return
    const revealed = revealedShot(pending, draw)
    const placed = state.get().shot
    if (placed?.bet === pending.bet)
      dispatch({
        type: "outcome",
        bet: placed.bet,
        outcome: revealedOutcome(placed, revealed, config),
      })
    dispatch({ type: "revealed", revealed })
  }

  /** On each read and each second: follow this wallet's bet, and read any bet's draw once its round is out. */
  const check = () => {
    const snapshot = read()
    if (!snapshot) return
    const s = state.get()
    const { pending, config } = snapshot
    if (pending?.mine && !s.shot) dispatch({ type: "resume", shot: placedOf(pending) })
    const placed = state.get().shot
    if (placed && !s.outcome) {
      const outcome = shotOutcome(placed, snapshot.game, config)
      if (outcome) dispatch({ type: "outcome", bet: placed.bet, outcome })
    }
    const landsAt = shotLandsAt(snapshot)
    if (!pending || pending.targetRound === undefined || landsAt === undefined)
      return stopRevealing()
    const round = pending.targetRound
    if (account && pending.mine)
      longShot.follow(fragment, {
        bet: pending.bet,
        pot: pending.pot,
        stake: pending.stake,
        prize: pending.prize,
        round,
        at: landsAt,
        payout: longShotPayout(pending.prize, pending.stake, config.feeBps),
      })
    if (page.now() < landsAt || revealing?.round === round) return
    stopRevealing()
    const reveal = longShot.reveal(String(round))
    const shown = () => {
      const r = reveal.get()
      if (r.status !== "ready") return
      const now = read()
      if (now?.pending?.bet === pending.bet) showReveal(now, r.value)
    }
    revealing = { round, off: reveal.subscribe(shown) }
    shown()
  }

  /** Follows this account's claim of a win here; once it lands, the game is read again, its bet settled. */
  const watchClaim = () => {
    const collecting = claimRunning(session.operations.view.get().records, fragment)
    const was = state.get().collecting
    dispatch({ type: "collecting", collecting })
    if (was && !collecting) entry.refresh()
  }

  /** A win someone else's settle paid to a bet account waits there for this. */
  const sweep = () =>
    void bestEffort(
      "unknown",
      runBackgroundOperation(
        session,
        { operationId: crypto.randomUUID(), flow: "longshot-sweep", summary: shared.sweepSummary },
        async (op) => {
          const client = await longShot.client(fragment)
          const options = sendOptions(op)
          let moved = 0n
          for (
            let batch = await client.sweep(options);
            batch > 0n;
            batch = await client.sweep(options)
          )
            moved += batch
          return moved
        },
      ),
    )

  return {
    state: state.readonly,
    start(signal) {
      const offs = [
        entry.subscribe(check),
        page.seconds.subscribe(check),
        session.operations.view.subscribe(watchClaim),
      ]
      watchClaim()
      signal.addEventListener("abort", () => {
        offs.forEach((off) => off())
        stopRevealing()
        // A sweep holds the prover, and a bet tapped meanwhile would wait it out: it runs once the player leaves.
        if (account) sweep()
      })
      check()
      if (!account) return
      // Ready for the countdown a bet shows the moment its passkey approves it.
      void bestEffort("unknown", page.slotGrid.read())
    },
    openSheet(pot, stake, prize) {
      const snapshot = read()
      if (!snapshot) return
      const fittedStake = clampStake(stake, pot, snapshot.config)
      const fittedPrize = prize < fittedStake ? fittedStake : prize > pot ? pot : prize
      const offered: OfferedShot = {
        pot,
        stake: fittedStake,
        prize: fittedPrize,
        multiple: multipleOf(fittedPrize, fittedStake),
      }
      dispatch({ type: "open", offered })
      prepare(offered.pot, offered.stake, offered.prize)
    },
    closeSheet: () => dispatch({ type: "close" }),
    acceptMoved() {
      const { moved, offered } = state.get()
      const snapshot = read()
      if (moved === undefined || !offered || !snapshot) return
      const next = offerForPot(moved, offered.stake, offered.multiple, snapshot.config)
      dispatch({ type: "accept", offered: next })
      prepare(next.pot, next.stake, next.prize)
    },
    showShot() {
      const pending = read()?.pending
      if (pending?.mine) dispatch({ type: "reopen", shot: placedOf(pending) })
    },
    showPot: () => dispatch({ type: "showPot" }),
    landed: () => dispatch({ type: "landed" }),
    async play() {
      const { offered, paying, revealed, collecting } = state.get()
      const snapshot = read()
      // The sheet shows the claim it waits for, and its button stays off until the claim lands.
      if (paying || collecting || !offered || !snapshot) return
      const { game } = snapshot
      const pot = playablePot(snapshot, revealed)
      if (pot !== offered.pot) return dispatch({ type: "moved", pot: pot ?? game.pot })
      // A bet still pending, its round out, is settled by this bet's batch, which then places the next bet.
      const bet = game.stake > 0n ? game.bets + 1n : game.bets
      const { stake, prize } = offered
      dispatch({ type: "paying" })
      let spun = false
      try {
        await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "longshot-bet",
            summary: fmt(copy.playSummary, {
              amount: longShotAmount(stake),
              multiple: multipleFigure(multipleOf(prize, stake)),
            }),
          },
          async (op) => {
            // The row files beside the passkey prompt, never ahead of it: the prompt needs the click's window.
            const row = longShot
              .payload(fragment, stake, { bet, pot })
              .then((payload) => op.transfer({ kind: "longshot-bet", payload }))
            const client = await longShot.client(fragment)
            const options = sendOptions(op)
            // Awaited together, so a failed play never leaves the row's filing unobserved.
            const [placed] = await Promise.all([
              client.play(pot, stake, prize, {
                ...options,
                // The shot shows once the passkey approves; the dial rests while the bet proves behind it.
                onAuthorized: () => {
                  spun = true
                  dispatch({ type: "played", shot: { bet, pot, stake, prize, proving: true } })
                },
                // Sent: the CPU is free for the spin, and the bet's block lands in this slot.
                onTxHash: async (txHash, sent) => {
                  await options.onTxHash?.(txHash, sent)
                  const grid = page.slotGrid.get()
                  dispatch({
                    type: "sent",
                    bet,
                    predictedAt:
                      grid.status === "ready"
                        ? predictedLandsAt(snapshot.config, grid.value, page.now())
                        : undefined,
                  })
                },
              }),
              row,
            ])
            return placed
          },
          (r) => r.txHash,
        )
        entry.refresh()
      } catch (e) {
        if (isFlowCancelled(e)) return dispatch({ type: "cancelled" })
        entry.refresh()
        if (spun) return dispatch({ type: "betFailed", bet, code: failureCodeOf(e) })
        const now = await bestEffort("unknown", entry.read())
        const next = now && playablePot(now, state.get().revealed)
        if (now && next !== pot) return dispatch({ type: "moved", pot: next ?? now.game.pot })
        dispatch({ type: "playFailed", code: failureCodeOf(e) })
      }
    },
  }
}
