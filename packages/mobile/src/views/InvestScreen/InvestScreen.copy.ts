import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"

/**
 * The Investments words the app draws itself. The rest come from wallet-features' InvestScreen and
 * InvestAssetScreen copy, which the web shares.
 */
export const copy = {
  /** The tile with Try again, when the assets didn't load. */
  failed: {
    title: "Investments didn't load",
    body: "Check your connection, then try again.",
  },
  /**
   * In place of the total when none is loading: an asset row's words for a missing price, and
   * Savings' mark for a missing figure when the assets didn't load.
   */
  noTotal: { unpriced: investCopy.unpriced, failed: savingsCopy.noValue },
  /**
   * An asset row's move today under its worth, as the web's WorthAndMove part words it. Proposed
   * copy, pending review.
   */
  rowMove: { up: "↑ {percent}%", down: "↓ {percent}%" },
}
