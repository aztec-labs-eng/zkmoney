import type { BoundTerms } from "../terms.js"

const same = async (amount: bigint) => amount

/** The terms of a holding of the token itself: no step, and each unit is worth one unit. */
export const NO_TERMS: BoundTerms = {
  reader: { previewDeposit: same, previewRedeem: same, convertToAssets: same },
  steps: () => [],
}
