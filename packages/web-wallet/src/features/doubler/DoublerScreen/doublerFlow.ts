/** The doubler screen's commands: play, settle a flip whose round is out, and sweep winnings. */
import { bestEffort, memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import {
  failureCodeOf,
  isFlowCancelled,
  runBackgroundOperation,
  runOperation,
} from "../../operations/operations"
import { doublerAmount, flipLandsAt, flipOutcome } from "../doubler"
import sides from "../doubler.copy"
import { sendOptions, type DoublerSnapshot } from "../doublerReads"
import copy from "./DoublerScreen.copy"
import {
  doublerTransition,
  INITIAL_DOUBLER,
  type DoublerEvent,
  type DoublerFlowState,
} from "./doublerTransition"

/** drand publishes a round at its time; the settle waits this much past it. */
const SETTLE_GRACE_MS = 2_000
/** A failed settle is tried again after this. */
const SETTLE_RETRY_MS = 15_000

export interface DoublerFlow {
  state: ReadonlyStore<DoublerFlowState>
  start(signal: AbortSignal): void
  openSheet(pot: bigint): void
  closeSheet(): void
  pick(heads: boolean): void
  acceptMoved(): void
  play(): Promise<void>
  showFlip(): void
  showPot(): void
  landed(): void
}

export function openDoublerFlow(
  session: Pick<Session, "operations" | "page" | "doubler">,
  fragment: string,
  /** A signed-in account: only it plays, settles and sweeps, since each sends a transaction. */
  account: boolean,
): DoublerFlow {
  const { page, doubler } = session
  const entry = doubler.snapshot(fragment)
  const state = memoryStore<DoublerFlowState>(INITIAL_DOUBLER)
  const dispatch = (event: DoublerEvent) => state.set(doublerTransition(state.get(), event))
  const read = (): DoublerSnapshot | undefined => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }
  const operationId = () => crypto.randomUUID()

  const sweep = () =>
    runBackgroundOperation(
      session,
      { operationId: operationId(), flow: "doubler-sweep", summary: copy.sweepSummary },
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
    )

  const settle = async () => {
    dispatch({ type: "settling" })
    try {
      const result = await runOperation(
        session,
        { operationId: operationId(), flow: "doubler-settle", summary: copy.settleSummary },
        async (op) => (await doubler.client(fragment)).settle(sendOptions(op)),
      )
      const placed = state.get().flip
      if (placed?.flip === result.flip) {
        dispatch({
          type: "outcome",
          flip: result.flip,
          outcome: {
            won: result.won,
            landedHeads: result.heads,
            stake: placed.stake,
            payout: result.payout,
          },
        })
        if (result.won) void bestEffort("unknown", sweep())
      }
      dispatch({ type: "settled" })
    } catch {
      dispatch({ type: "settleFailed", retryAt: page.now() + SETTLE_RETRY_MS })
    }
    entry.refresh()
  }

  /** On each read and each second: follow this wallet's flip, and settle any whose round is out. */
  const check = () => {
    const snapshot = read()
    if (!snapshot) return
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
    const landsAt = flipLandsAt(snapshot, placed?.at)
    const now = page.now()
    if (
      account &&
      pending &&
      pending.betBlock !== undefined &&
      landsAt !== undefined &&
      now >= landsAt + SETTLE_GRACE_MS &&
      !s.settling &&
      now >= s.settleAfter
    )
      void settle()
  }

  return {
    state: state.readonly,
    start(signal) {
      const offs = [entry.subscribe(check), page.seconds.subscribe(check)]
      signal.addEventListener("abort", () => offs.forEach((off) => off()))
      check()
      // A win settled while this screen was closed is still on its bet address.
      if (account) void bestEffort("unknown", sweep())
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
          type: "resume",
          flip: {
            flip: pending.flip,
            pot: snapshot.game.pot,
            stake: pending.stake,
            heads: pending.heads,
          },
        })
    },
    showPot: () => dispatch({ type: "showPot" }),
    landed: () => dispatch({ type: "landed" }),
    async play() {
      const { offered, heads, paying } = state.get()
      if (paying || offered === undefined) return
      const now = read()?.game
      if (now && (now.stake > 0n || now.pot !== offered))
        return dispatch({ type: "moved", pot: now.pot })
      dispatch({ type: "paying" })
      try {
        const side = (heads ? sides.heads : sides.tails).toLowerCase()
        const at = page.now()
        const placed = await runOperation(
          session,
          {
            operationId: operationId(),
            flow: "doubler-play",
            summary: fmt(copy.playSummary, { amount: doublerAmount(offered), side }),
          },
          async (op) => (await doubler.client(fragment)).play(heads, offered, sendOptions(op)),
          (r) => r.txHash,
        )
        dispatch({
          type: "played",
          flip: { flip: placed.flip, pot: offered, stake: offered, heads, at },
        })
        entry.refresh()
      } catch (e) {
        if (isFlowCancelled(e)) return dispatch({ type: "cancelled" })
        entry.refresh()
        const game = (await bestEffort("unknown", entry.read()))?.game
        if (game && (game.stake > 0n || game.pot !== offered))
          return dispatch({ type: "moved", pot: game.pot })
        dispatch({ type: "playFailed", code: failureCodeOf(e) })
      }
    },
  }
}
