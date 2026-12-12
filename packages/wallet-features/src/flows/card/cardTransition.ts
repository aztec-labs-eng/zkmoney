/**
 * The card screen's state and the one pure function that changes it. A failed load shows as
 * failed, never as an empty card; a command's failure shows beside what loaded.
 */
import type {
  CardRefusal,
  HistoryBody,
  VaultFigures,
} from "@obsidion/front-core/headless"
import type { CardFacts } from "../../card/cardSetup"
import type { CardSecrets } from "../../card/cardDetails"
import type { ChainVault } from "./cardChain"
import type copy from "../../card/card.copy"

export type CardBusy = keyof typeof copy.busy

/** Why a command did not finish. */
export type CardFailure =
  | { kind: "amount" }
  | { kind: "overBalance" }
  | { kind: "overNote"; max: bigint }
  | { kind: "consent" }
  | { kind: "refused"; refusal: CardRefusal }
  | { kind: "locked" }
  | { kind: "other"; detail?: string }

export interface CardState {
  phase: "loading" | "ready" | "failed"
  facts: CardFacts
  figures: VaultFigures | undefined
  history: HistoryBody | undefined
  vault: ChainVault | undefined
  /** The Vaults a recovery search found, once it ran. */
  found: { index: number; address: string }[] | undefined
  busy: CardBusy | undefined
  failure: CardFailure | undefined
  /** The shown card's details; undefined while hidden. */
  secrets: CardSecrets | undefined
}

export const INITIAL_CARD_STATE: CardState = {
  phase: "loading",
  facts: { application: "unread", cards: [], vaultCreated: false },
  figures: undefined,
  history: undefined,
  vault: undefined,
  found: undefined,
  busy: undefined,
  failure: undefined,
  secrets: undefined,
}

export type CardEvent =
  | { type: "loading" }
  | {
      type: "loaded"
      facts: CardFacts
      figures?: VaultFigures
      history?: HistoryBody
      vault?: ChainVault
    }
  | { type: "loadFailed" }
  | { type: "busy"; key: CardBusy }
  | { type: "idle" }
  | { type: "failed"; failure: CardFailure }
  | { type: "dismissed" }
  | { type: "found"; vaults: { index: number; address: string }[] }
  | { type: "secrets"; secrets: CardSecrets | undefined }

export function cardTransition(state: CardState, event: CardEvent): CardState {
  switch (event.type) {
    case "loading":
      // A load again keeps what is shown: the screen does not blank on a refresh.
      return state.phase === "ready" ? state : { ...state, phase: "loading" }
    case "loaded":
      return {
        ...state,
        phase: "ready",
        facts: event.facts,
        figures: event.figures,
        history: event.history,
        vault: event.vault,
      }
    case "loadFailed":
      // A failed refresh of a loaded screen keeps its figures and shows the failure beside them.
      return state.phase === "ready"
        ? { ...state, failure: { kind: "other" } }
        : { ...state, phase: "failed" }
    case "busy":
      return { ...state, busy: event.key, failure: undefined }
    case "idle":
      return { ...state, busy: undefined }
    case "failed":
      return { ...state, busy: undefined, failure: event.failure }
    case "dismissed":
      return { ...state, failure: undefined }
    case "found":
      return { ...state, found: event.vaults }
    case "secrets":
      return { ...state, secrets: event.secrets }
  }
}
