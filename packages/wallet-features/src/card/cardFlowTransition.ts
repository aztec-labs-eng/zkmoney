/**
 * The card flow's state and its one Transition (zk.money Card System, user functional requirements). The state
 * names the screen. The controller in `cardFlow.ts` runs the effects and feeds each result back as an event.
 */
import type { CardTransaction, CardView } from "@obsidion/front-core/headless"
import type { CardFigures } from "./cardFigures"

/** The four steps of Vault setup, in order. */
export type SetupPhase = "find" | "deploy" | "add-card" | "register"

export const SETUP_PHASES: readonly SetupPhase[] = ["find", "deploy", "add-card", "register"]

export type CardHome = {
  card: CardView
  figures: CardFigures
  /** A lock of the card at the provider, or the newest policy of the Vault. */
  locked: boolean
  pendingTransactions: CardTransaction[]
  settledTransactions: CardTransaction[]
  /** Open independent withdrawal requests, in US cents. */
  pendingWithdrawalCents: bigint
  /** The cards the user replaced or cancelled. */
  earlierCards: CardView[]
}

export type HomeAction =
  | "fund"
  | "withdraw"
  | "request-withdrawal"
  | "lock"
  | "unlock"
  | "replace"
  | "reveal"

/** A result that the home screen shows once. */
export type HomeNotice =
  | { code: "withdraw-refused"; maxCents: bigint; reason: string }
  | { code: "unlock-refused"; reason: string }
  | { code: "reveal-started" }
  | { code: "action-failed"; action: HomeAction; message: string }

export type CardState =
  | { step: "loading" }
  | { step: "apply"; error?: string }
  | { step: "submitting" }
  | { step: "review"; status: string }
  | { step: "declined"; status: string }
  | { step: "approved" }
  | { step: "issuing" }
  | { step: "setup"; phase: SetupPhase }
  | { step: "home"; home: CardHome; busy?: HomeAction; notice?: HomeNotice }
  | { step: "failed"; during: string; message: string }

export type CardEvent =
  | { type: "needs-application" }
  | { type: "application"; status: string }
  | { type: "submit" }
  | { type: "submit-failed"; message: string }
  | { type: "issuing" }
  | { type: "setup"; phase: SetupPhase }
  | { type: "home"; home: CardHome }
  | { type: "busy"; action: HomeAction }
  | { type: "notice"; notice: HomeNotice }
  | { type: "failed"; during: string; message: string }

/** Statuses of an application that end it. The provider's other statuses mean it is still in review. */
export const isDeclined = (status: string) =>
  ["denied", "canceled", "cancelled", "locked", "rejected"].includes(status)

export function cardTransition(state: CardState, event: CardEvent): CardState | undefined {
  switch (event.type) {
    case "needs-application":
      return state.step === "loading" || state.step === "failed" ? { step: "apply" } : undefined
    case "application":
      // A status read never replaces a card that is set up or being set up.
      if (state.step === "home" || state.step === "setup" || state.step === "issuing") {
        return undefined
      }
      if (event.status === "approved") return { step: "approved" }
      return isDeclined(event.status)
        ? { step: "declined", status: event.status }
        : { step: "review", status: event.status }
    case "submit":
      return state.step === "apply" ? { step: "submitting" } : undefined
    case "submit-failed":
      return state.step === "submitting" ? { step: "apply", error: event.message } : undefined
    case "issuing":
      return state.step === "approved" || state.step === "failed" ? { step: "issuing" } : undefined
    case "setup":
      return state.step === "issuing" || state.step === "setup" || state.step === "home"
        ? { step: "setup", phase: event.phase }
        : undefined
    case "home":
      return { step: "home", home: event.home }
    case "busy":
      return state.step === "home"
        ? { step: "home", home: state.home, busy: event.action }
        : undefined
    case "notice":
      return state.step === "home"
        ? { step: "home", home: state.home, notice: event.notice }
        : undefined
    case "failed":
      return { step: "failed", during: event.during, message: event.message }
  }
}
