import investCopy from "@obsidion/wallet-features/invest/InvestScreen/InvestScreen.copy"
import { copy as savingsCopy } from "../SavingsScreen/SavingsScreen.copy"

/**
 * The Investments words the app draws itself. The rest come from wallet-features' InvestScreen and
 * InvestAssetScreen copy, which the web shares.
 */
/** The tile with Try again, when the assets didn't load. */
const failed = {
  title: "Investments didn't load",
  body: "Check your connection, then try again.",
}

export const copy = {
  failed,
  /**
   * In place of the total when none is loading, and what VoiceOver says for it: an asset row's
   * words for a missing price, and Savings' mark for a missing figure when the assets didn't load.
   */
  noTotal: {
    unpriced: { text: investCopy.unpriced, spoken: investCopy.unpriced },
    failed: { text: savingsCopy.noValue, spoken: failed.title },
  },
  /**
   * An asset row's move today under its worth, as the web's WorthAndMove part words it. Proposed
   * copy, pending review.
   */
  rowMove: { up: "↑ {percent}%", down: "↓ {percent}%" },
}
