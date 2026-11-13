import type { TermsAdapter, TermsReader } from "../terms.js"

const same = async (amount: bigint) => amount

/** A holding of the token itself: no vault step, and each unit is worth one unit. */
const identity: TermsReader = {
  previewDeposit: same,
  previewRedeem: same,
  convertToAssets: same,
}

/** Terms of a holding with no vault step. */
export const noTerms: TermsAdapter = {
  kind: "none",
  bind: () => ({ reader: identity, steps: () => [] }),
}
