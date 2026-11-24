/**
 * The doubler screen's commands: play, and follow a flip until its side is known. The bet proves and sends after the
 * passkey approves it, under its own operation, while the coin is already in the air. A flip's side is read off its
 * drand round the moment it is published, before any settle.
 */
import { bestEffort, memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "@obsidion/front-core"
import {
  failureCodeOf,
  runBackgroundOperation,
  runOperation,
} from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import {
  claimRunning,
  doublerAmount,
  flipLandsAt,
  flipOutcome,
  playablePot,
  potHold,
  predictedLandsAt,
  revealedOutcome,
  winPayout,
} from "../doubler"
import sides from "../doubler.copy"
import type { PlacedFlip } from "../doubler"
import { sendOptions, type DoublerSnapshot } from "../doublerReads"
import copy from "./DoublerScreen.copy"
import {
  doublerTransition,
  INITIAL_DOUBLER,
  type DoublerEvent,
  type DoublerFlowState,
} from "./doublerTransition"

export interface DoublerFlow {
  state: ReadonlyStore<DoublerFlowState>
  start(signal: AbortSignal): void
  openSheet(pot: bigint): void
  closeSheet(): void
  pick(heads: boolean): void
  acceptMoved(): void
  play(): Promise<void>
  /** Withdraws the "pot" game's pot this wallet holds, settling the flip that won it first when it still pends. */
  withdraw(): Promise<void>
  showFlip(): void
  showPot(): void
  landed(): void
}

export function openDoublerFlow(
  session: Pick<Session, "operations" | "page" | "doubler">,
  fragment: string,
  /** A signed-in account: only it plays, and only its own flips are followed to their claim. */
  account: boolean,
): DoublerFlow {
  const isFlowCancelled = flowCancelled(session.page.platform)
  const { page, doubler } = session
  const entry = doubler.snapshot(fragment)
  const state = memoryStore<DoublerFlowState>(INITIAL_DOUBLER)
  const dispatch = (event: DoublerEvent) => state.set(doublerTransition(state.get(), event))
  const read = (): DoublerSnapshot | undefined => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }
  /** The reveal this screen holds: one round at a time. */
  let revealing: { round: bigint; off: () => void } | undefined
  const stopRevealing = () => {
    revealing?.off()
    revealing = undefined
  }

  /** The pot a bet would play, readied before the player picks; play readies it again when this fails. */
  let prepared: bigint | undefined
  const prepare = (snapshot: DoublerSnapshot) => {
    const pot = playablePot(snapshot, state.get().revealed)
    if (!account || pot === undefined || pot === prepared) return
    prepared = pot
    void bestEffort(
      "unknown",
      doubler.client(fragment).then((client) => client.prepare(pot)),
    )
  }

  /** Shows the side the pending flip's round landed on, and, for this wallet's own flip, its outcome. */
  const showReveal = (snapshot: DoublerSnapshot, landedHeads: boolean) => {
    const { pending, config } = snapshot
    if (!pending) return
    const placed = state.get().flip
    if (placed?.flip === pending.flip)
      dispatch({
        type: "outcome",
        flip: placed.flip,
        outcome: revealedOutcome(placed, landedHeads, config),
      })
    dispatch({
      type: "revealed",
      revealed: { flip: pending.flip, landedHeads, playerWon: landedHeads === pending.heads },
    })
    prepare(snapshot)
  }

  /** On each read and each second: follow this wallet's flip, and read any flip's side once its round is out. */
  const check = () => {
    const snapshot = read()
    if (!snapshot) return
    prepare(snapshot)
    const s = state.get()
    const { pending } = snapshot
    if (pending?.mine && !s.flip)
      dispatch({
        type: "resume",
        flip: {
          flip: pending.flip,
          pot: snapshot.game.pot,
          stake: pending.stake,
          heads: pending.heads,
        },
      })
    const placed = state.get().flip
    if (placed && !s.outcome) {
      const outcome = flipOutcome(placed, snapshot.game, snapshot.config)
      if (outcome) dispatch({ type: "outcome", flip: placed.flip, outcome })
    }
    if (placed && !state.get().outcome && snapshot.config.variant === "pot") settledOutcome(placed)
    const landsAt = flipLandsAt(snapshot)
    if (!pending || pending.targetRound === undefined || landsAt === undefined)
      return stopRevealing()
    const round = pending.targetRound
    if (account && pending.mine)
      doubler.follow(fragment, {
        flip: pending.flip,
        heads: pending.heads,
        round,
        at: landsAt,
        payout: winPayout(pending.stake, snapshot.config),
        claim: snapshot.config.variant === "classic",
      })
    if (page.now() < landsAt || revealing?.round === round) return
    stopRevealing()
    const reveal = doubler.reveal(String(round))
    const shown = () => {
      const r = reveal.get()
      if (r.status !== "ready") return
      const now = read()
      if (now?.pending?.flip === pending.flip) showReveal(now, r.value)
    }
    revealing = { round, off: reveal.subscribe(shown) }
    shown()
  }

  /** Follows this account's claim of a win here; once it lands, the game is read again, its flip settled. */
  const watchClaim = () => {
    const collecting = claimRunning(session.operations.view.get().records, fragment)
    const was = state.get().collecting
    dispatch({ type: "collecting", collecting })
    if (was && !collecting) entry.refresh()
  }

  /**
   * A "pot" game's flip settled before the screen saw its side: someone's bet settled it in its batch. The game's
   * history tells how it landed; its pot doubled either way.
   */
  const settledOutcome = (placed: PlacedFlip) => {
    const game = read()?.game
    if (!game || game.flips <= placed.flip) return
    void bestEffort("unknown", doubler.history(fragment, game.flips.toString()).read()).then(
      (past) => {
        const flip = past?.find((f) => f.flip === placed.flip)
        if (!flip) return
        const config = read()?.config
        if (config)
          dispatch({
            type: "outcome",
            flip: placed.flip,
            outcome: revealedOutcome(placed, flip.won === placed.heads, config),
          })
      },
    )
  }

  /** A win someone else's settle paid to a bet account waits there for this. */
  const sweep = () =>
    void bestEffort(
      "unknown",
      runBackgroundOperation(
        session,
        isFlowCancelled,
        { operationId: crypto.randomUUID(), flow: "doubler-sweep", summary: sides.sweepSummary },
        async (op) => {
          const client = await doubler.client(fragment)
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
        // A sweep holds the prover, and a bet tapped meanwhile would wait it out: it runs once the player leaves. A
        // "pot" game never pays a bet address, so it has nothing to sweep.
        if (account && read()?.config.variant === "classic") sweep()
      })
      check()
      if (!account) return
      // Ready for the countdown a bet shows the moment its passkey approves it.
      void bestEffort("unknown", page.slotGrid.read())
    },
    openSheet: (pot) => dispatch({ type: "open", pot }),
    closeSheet: () => dispatch({ type: "close" }),
    pick: (heads) => dispatch({ type: "pick", heads }),
    acceptMoved: () => dispatch({ type: "accept" }),
    showFlip() {
      const snapshot = read()
      const pending = snapshot?.pending
      if (snapshot && pending?.mine)
        dispatch({
          type: "reopen",
          flip: {
            flip: pending.flip,
            pot: snapshot.game.pot,
            stake: pending.stake,
            heads: pending.heads,
          },
        })
    },
    showPot: () => dispatch({ type: "showPot" }),
    async withdraw() {
      const snapshot = read()
      if (!snapshot || state.get().withdrawing) return
      const pending = snapshot.pending
      const hold = potHold(
        snapshot,
        pending && state.get().revealed?.flip === pending.flip ? state.get().revealed : undefined,
      )
      if (hold?.by !== "you" || !hold.withdraw) return
      const { amount, withdraw } = hold
      dispatch({ type: "withdrawing" })
      try {
        await runOperation(
          session,
          isFlowCancelled,
          {
            operationId: crypto.randomUUID(),
            flow: "doubler-withdraw-pot",
            summary: fmt(copy.withdrawSummary, { amount: doublerAmount(amount) }),
          },
          async (op) => {
            // No passkey prompt on a bet address's withdrawal, so the row files first.
            await op.transfer({
              kind: "doubler-withdraw-pot",
              payload: await doubler.payload(fragment, amount),
            })
            const client = await doubler.client(fragment)
            // The flip that won the pot still pends: settling it hands the pot over. Only the withdrawal's hash is the
            // operation's.
            if (withdraw === "settleFirst") await client.settle({ operationId: op.operationId })
            return client.withdrawPot(sendOptions(op))
          },
          (txHash) => txHash,
        )
        dispatch({ type: "withdrawn", amount })
      } catch (e) {
        dispatch({
          type: "withdrawFailed",
          code: isFlowCancelled(e) ? undefined : failureCodeOf(e),
        })
      } finally {
        entry.refresh()
      }
    },
    landed: () => dispatch({ type: "landed" }),
    async play() {
      const { offered, heads, paying, revealed, collecting } = state.get()
      const snapshot = read()
      // The sheet shows the claim it waits for, and its button stays off until the claim lands.
      if (paying || collecting || offered === undefined || !snapshot) return
      const { game } = snapshot
      const pot = playablePot(snapshot, revealed)
      if (pot !== offered) return dispatch({ type: "moved", pot: pot ?? game.pot })
      // A flip still pending, its round out, is settled by this bet's batch, which then plays the next flip.
      const flip = game.stake > 0n ? game.flips + 1n : game.flips
      dispatch({ type: "paying" })
      let tossed = false
      try {
        const side = (heads ? sides.heads : sides.tails).toLowerCase()
        await runOperation(
          session,
          isFlowCancelled,
          {
            operationId: crypto.randomUUID(),
            flow: "doubler-play",
            summary: fmt(copy.playSummary, { amount: doublerAmount(offered), side }),
          },
          async (op) => {
            // The row files beside the passkey prompt, never ahead of it: the prompt needs the click's window.
            const row = doubler
              .payload(fragment, offered, { flip, heads })
              .then((payload) => op.transfer({ kind: "doubler-bet", payload }))
            const client = await doubler.client(fragment)
            const options = sendOptions(op)
            // Awaited together, so a failed play never leaves the row's filing unobserved.
            const [placed] = await Promise.all([
              client.play(heads, offered, {
                ...options,
                // The flip shows once the passkey approves; the coin rests while the bet proves behind it.
                onAuthorized: () => {
                  tossed = true
                  dispatch({
                    type: "played",
                    flip: { flip, pot: offered, stake: offered, heads, proving: true },
                  })
                },
                // Sent: the CPU is free for the toss, and the bet's block lands in this slot.
                onTxHash: async (txHash, sent) => {
                  await options.onTxHash?.(txHash, sent)
                  const grid = page.slotGrid.get()
                  dispatch({
                    type: "sent",
                    flip,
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
        if (tossed) return dispatch({ type: "betFailed", flip, code: failureCodeOf(e) })
        const now = await bestEffort("unknown", entry.read())
        const next = now && playablePot(now, state.get().revealed)
        if (now && next !== offered) return dispatch({ type: "moved", pot: next ?? now.game.pot })
        dispatch({ type: "playFailed", code: failureCodeOf(e) })
      }
    },
  }
}
