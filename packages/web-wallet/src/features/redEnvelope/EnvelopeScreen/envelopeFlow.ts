/**
 * The envelope screen's commands: open one share, follow it to its reveal, and send the unclaimed rest back. The claim
 * is one sponsored batch with no passkey; its share is read off the settle that a drand round decides, never guessed.
 */
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import type { RedEnvelopeView } from "@obsidion/sdk"
import { fmt } from "../../../lib/fmt"
import type { Session } from "../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../operations/operations"
import { envelopeAmount } from "../redEnvelope"
import copy from "../redEnvelope.copy"
import { sendOptions } from "../redEnvelopeReads"
import {
  envelopeTransition,
  INITIAL_ENVELOPE,
  type EnvelopeEvent,
  type EnvelopeFlowState,
} from "./envelopeTransition"

export interface EnvelopeFlow {
  state: ReadonlyStore<EnvelopeFlowState>
  start(signal: AbortSignal): void
  /** The Open tap: claims one share. */
  open(): Promise<void>
  /** The reveal's animation ended. */
  revealed(): void
  /** Sends the unclaimed rest back to the sender. */
  refund(): Promise<void>
}

export function openEnvelopeFlow(
  session: Pick<Session, "operations" | "page" | "redEnvelope">,
  fragment: string,
  /** A signed-in account: only it opens a share, and only its own claim is followed. */
  account: boolean,
): EnvelopeFlow {
  const { redEnvelope } = session
  const entry = redEnvelope.snapshot(fragment)
  const state = memoryStore<EnvelopeFlowState>(INITIAL_ENVELOPE)
  const dispatch = (event: EnvelopeEvent) => state.set(envelopeTransition(state.get(), event))
  const read = (): RedEnvelopeView | undefined => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }

  /** On each read: follow this wallet's claim, and show its share once the chain holds it. */
  const check = () => {
    const view = read()
    const mine = view?.mine
    if (!view || !mine) return
    if (account) redEnvelope.follow(fragment)
    if (mine.status === "pending") return dispatch({ type: "pending" })
    dispatch({ type: "opened", amount: mine.amount, best: mine.amount === view.state.best })
  }

  return {
    state: state.readonly,
    start(signal) {
      const off = entry.subscribe(check)
      signal.addEventListener("abort", off)
      check()
    },
    revealed: () => dispatch({ type: "revealed" }),
    async open() {
      if (!account || state.get().phase !== "idle") return
      dispatch({ type: "claim" })
      try {
        await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "red-envelope-claim",
            summary: copy.claimSummary,
          },
          async (op) => {
            const options = sendOptions(op)
            return (await redEnvelope.client(fragment)).claim({
              ...options,
              onTxHash: async (txHash, sent) => {
                await options.onTxHash?.(txHash, sent)
                dispatch({ type: "claimSent" })
              },
            })
          },
          (r) => r.txHash,
        )
        entry.refresh()
      } catch (e) {
        entry.refresh()
        dispatch(
          isFlowCancelled(e)
            ? { type: "cancelled" }
            : { type: "claimFailed", code: failureCodeOf(e) },
        )
      }
    },
    async refund() {
      const view = read()
      if (!account || !view || state.get().refunding) return
      const rest = view.state.remaining
      dispatch({ type: "refund" })
      try {
        // The sender gets the rest back: a row of its own. Anyone else only sends it.
        const row = view.fromMe
          ? ({
              kind: "red-envelope-refund",
              payload: await redEnvelope.payload(fragment, rest),
            } as const)
          : {}
        await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "red-envelope-refund",
            summary: fmt(copy.refundSummary, { amount: envelopeAmount(rest) }),
            ...row,
          },
          async (op) => (await redEnvelope.client(fragment)).refund(sendOptions(op)),
          (r) => r.txHash,
        )
        dispatch({ type: "refunded" })
      } catch (e) {
        dispatch(
          isFlowCancelled(e)
            ? { type: "refunded" }
            : { type: "refundFailed", code: failureCodeOf(e) },
        )
      }
      entry.refresh()
    },
  }
}
