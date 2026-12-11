/**
 * The card screen's flow. Every command signs in once, runs one Card client call and reads the card
 * again. The state changes only through `cardTransition`, and a failure keeps its code, never words.
 */
import { toFailure, type Failure } from "@obsidion/core/errors"
import { memoryStore, type CardClient, type CardSummary } from "@obsidion/front-core/headless"

export type CardAction =
  | "load"
  | "lock"
  | "unlock"
  | "fund"
  | "withdraw"
  | "details"
  | "replace"
  | "setCaps"

export type CardState =
  | { phase: "idle" }
  | { phase: "working"; action: CardAction; summary?: CardSummary }
  | { phase: "ready"; summary: CardSummary; details?: { pan: string; cvc: string } }
  | { phase: "failed"; action: CardAction; failure: Failure; summary?: CardSummary }

type CardEvent =
  | { type: "begun"; action: CardAction }
  | { type: "loaded"; summary: CardSummary; details?: { pan: string; cvc: string } }
  | { type: "failed"; failure: Failure }
  | { type: "hidden" }

const summaryOf = (s: CardState) => (s.phase === "idle" ? undefined : s.summary)

export function cardTransition(s: CardState, e: CardEvent): CardState {
  switch (e.type) {
    case "begun":
      return { phase: "working", action: e.action, summary: summaryOf(s) }
    case "loaded":
      return { phase: "ready", summary: e.summary, details: e.details }
    case "failed":
      return {
        phase: "failed",
        action: s.phase === "working" ? s.action : "load",
        failure: e.failure,
        summary: summaryOf(s),
      }
    case "hidden":
      return s.phase === "ready" ? { phase: "ready", summary: s.summary } : s
  }
}

type Caller = Pick<
  CardClient,
  | "signIn"
  | "card"
  | "lock"
  | "unlock"
  | "fund"
  | "withdrawFast"
  | "details"
  | "replace"
  | "setCaps"
>

/** `load` builds the Card client; `loadCardClient` does it lazily. */
export function openCardFlow(deps: { load: () => Promise<Caller> }) {
  const state = memoryStore<CardState>({ phase: "idle" })
  const dispatch = (event: CardEvent) => state.set(cardTransition(state.get(), event))
  let client: Promise<Caller> | undefined
  // A failed sign-in must not stick: the next command builds and signs in again.
  const signedIn = () =>
    (client ??= deps
      .load()
      .then(async (c) => {
        await c.signIn()
        return c
      })
      .catch((e: unknown) => {
        client = undefined
        throw e
      }))

  async function run(
    action: CardAction,
    work: (c: Caller) => Promise<{ pan: string; cvc: string } | void>,
  ) {
    dispatch({ type: "begun", action })
    try {
      const c = await signedIn()
      const details = await work(c)
      dispatch({ type: "loaded", summary: await c.card(), details: details ?? undefined })
    } catch (e) {
      dispatch({ type: "failed", failure: toFailure(e, "card.requestFailed") })
    }
  }

  return {
    state: state.readonly,
    /** Signs in and reads the card. */
    load: () => run("load", async () => undefined),
    lock: () => run("lock", (c) => c.lock()),
    unlock: () => run("unlock", (c) => c.unlock()),
    /** Deposits `cents` from the account into the Vault. */
    fund: (cents: bigint) => run("fund", (c) => c.fund(cents)),
    withdraw: (cents: bigint, recipient: string) =>
      run("withdraw", (c) => c.withdrawFast(cents, recipient)),
    /** Shows the decrypted card number until `hideDetails`. */
    showDetails: () => run("details", (c) => c.details()),
    hideDetails: () => dispatch({ type: "hidden" }),
    replace: () => run("replace", async (c) => void (await c.replace())),
    setCaps: (caps: { perTxnCap: bigint; perDayCap: bigint }) =>
      run("setCaps", (c) => c.setCaps(caps)),
  }
}
