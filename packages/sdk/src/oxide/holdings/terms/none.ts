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
  bind: () => ({
    reader: identity,
    steps: () => [],
    // Moving in, the token lands as it is. Moving out, the run pays the token straight into the
    // conversion, so no step shows a figure.
    ran: async (_client, direction, deposit) => (direction === "in" ? deposit.amount : undefined),
  }),
}
