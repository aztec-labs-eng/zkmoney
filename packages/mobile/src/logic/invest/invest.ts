import type {
  EngineFailure,
  EngineInvest,
  InvestDepositView,
} from "@obsidion/mobile-engine/protocol"
import { sentences } from "../fill/fill.ts"

/**
 * Whether Invest no longer lists the asset `id`, as once a delisted one is withdrawn whole. False
 * while the assets are unread, when a missing one may still show.
 */
export const investGone = (invest: EngineInvest | undefined, id: string | undefined): boolean =>
  !!invest && (invest.complete || invest.failed) && !invest.lines.some((line) => line.id === id)

/** Why Invest shows no total, and none is loading. */
export type InvestNoTotal = "unpriced" | "failed"

/**
 * Why Invest has no total: a held asset's price read failed, or the assets' own read did. Undefined
 * while there is a total, and while one is still loading.
 */
export function investNoTotal(invest: EngineInvest | undefined): InvestNoTotal | undefined {
  if (!invest || invest.total) return undefined
  if (invest.lines.some((line) => line.unpriced)) return "unpriced"
  return invest.failed ? "failed" : undefined
}

/**
 * What the Invest deposit page shows: the address to copy, then to send to, the deposit on its
 * way, the deposit in Invest, or funds over the most one deposit sends.
 */
export type InvestDepositStage = "copy" | "waiting" | "arriving" | "added" | "limit"

export function investDepositStage(
  copied: boolean,
  view: InvestDepositView | undefined,
): InvestDepositStage {
  if (view?.arrived) return "added"
  if (view?.overLimit) return "limit"
  if (view?.funded) return "arriving"
  return copied ? "waiting" : "copy"
}

/** A failed withdrawal's words, by why it failed. */
export interface InvestFailureWords {
  quoteChanged: string
  overspent: string
  overLimit: string
  /** The burn failed before the network had it. */
  failed: string
  /** After words that don't say whether money moved. */
  nothingSent: string
}

/**
 * A withdrawal that failed before the network had its burn, in words that say its money didn't move.
 * `general` is the app's words for any failure.
 */
export function investFailureWords(
  failure: EngineFailure,
  words: InvestFailureWords,
  general: string,
): string {
  switch (failure.code) {
    case "move.quoteChanged":
      return words.quoteChanged
    case "move.overspent":
      return sentences(words.overspent, words.nothingSent)
    case "move.overNetworkLimit":
      return sentences(words.overLimit, words.nothingSent)
    case "tx.failed":
      return words.failed
    // The page went away before it answered: the withdrawal may still finish, as these words say.
    case "wallet.lost":
      return general
  }
  return sentences(general, words.nothingSent)
}
