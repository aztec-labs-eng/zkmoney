import type { RevealedCard } from "@obsidion/card/types"

/** The panel the Card tab shows over its main screen. */
export type CardPanel =
  | "home"
  | "fund"
  | "withdraw"
  | "caps"
  | "reveal"
  | "replace"
  | "history"
  | "txn"
  | "recovery"
  | "sandbox"

export type Eligibility = "unchecked" | "available" | "unavailable"

export interface CardUi {
  panel: CardPanel
  /** What runs now, as a key of the screen's words; undefined when nothing runs. */
  busy:
    | "apply"
    | "setup"
    | "fund"
    | "withdraw"
    | "caps"
    | "reveal"
    | "replace"
    | "lock"
    | "find"
    | undefined
  /** The last failure, kept as the error itself: the screen turns it into words. */
  error: unknown
  /** What the last action reported, as a code for the screen's words. */
  done:
    | "applied"
    | "funded"
    | "withdrawn"
    | "exitRequested"
    | "exitCompleted"
    | "capsSaved"
    | "replaced"
    | undefined
  country: string | undefined
  eligibility: Eligibility
  /** The user pressed Start after the country check. */
  started: boolean
  /** zkPassport verified this session, so the details form shows. */
  verified: boolean
  /** The setup step now running. */
  setupStep: "vault" | "register" | "card" | undefined
  revealed: RevealedCard | undefined
  selectedTxn: string | undefined
}

export const initialCardUi: CardUi = {
  panel: "home",
  busy: undefined,
  error: undefined,
  done: undefined,
  country: undefined,
  eligibility: "unchecked",
  started: false,
  verified: false,
  setupStep: undefined,
  revealed: undefined,
  selectedTxn: undefined,
}

export type CardUiEvent =
  | { type: "open"; panel: CardPanel; txn?: string }
  | { type: "close" }
  | { type: "country"; country: string | undefined }
  | { type: "checked"; offered: readonly string[] }
  | { type: "start" }
  | { type: "verified" }
  | { type: "begin"; busy: NonNullable<CardUi["busy"]> }
  | { type: "step"; step: NonNullable<CardUi["setupStep"]> }
  | { type: "done"; done: NonNullable<CardUi["done"]> }
  | { type: "failed"; error: unknown }
  | { type: "revealed"; card: RevealedCard }
  | { type: "hide" }

/**
 * The one way the Card tab's own state changes. Closing a panel hides revealed card details, so
 * they never outlive the screen that showed them.
 */
export function cardUiTransition(s: CardUi, e: CardUiEvent): CardUi {
  switch (e.type) {
    case "open":
      return { ...s, panel: e.panel, selectedTxn: e.txn, error: undefined, done: undefined }
    case "close":
      return { ...s, panel: "home", revealed: undefined, selectedTxn: undefined, error: undefined }
    case "country":
      return { ...s, country: e.country, eligibility: "unchecked", started: false }
    case "checked":
      return {
        ...s,
        eligibility:
          s.country && e.offered.includes(s.country.toUpperCase()) ? "available" : "unavailable",
      }
    case "start":
      return { ...s, started: true }
    case "verified":
      return { ...s, verified: true, error: undefined }
    case "begin":
      return { ...s, busy: e.busy, error: undefined, done: undefined }
    case "step":
      return { ...s, setupStep: e.step }
    case "done":
      return { ...s, busy: undefined, setupStep: undefined, done: e.done }
    case "failed":
      return { ...s, busy: undefined, setupStep: undefined, error: e.error }
    case "revealed":
      return { ...s, busy: undefined, revealed: e.card }
    case "hide":
      return { ...s, revealed: undefined }
  }
}
