// Proposed copy, pending review.
/**
 * A split link's sheet's own words, where the web's split link says nothing that means the same.
 * The rest are the split link's, in wallet-features' SplitLandingScreen.copy. `{tag}` is a tag
 * without its @.
 */
export const copy = {
  reading: "Checking the split…",
  logIn: {
    body: "Log in as @{tag} to pay your share from your wallet.",
  },
  noAccount: {
    body: "Open this split in your browser to pay your share on zk.money.",
    /** Scanned or pasted: there is no link to hand to the browser. */
    noBrowser: "Log in to zk.money to pay your share of this split.",
    button: "Open in browser",
  },
  failed: {
    title: "Couldn't open this split",
    body: "Check your connection, then try again.",
  },
  mine: {
    title: "Your split",
    body: "This is your own split. Everyone pays their share with this link.",
  },
  /** Under Pay: the ways to pay that the web's split link offers and the app doesn't. */
  otherWays: "To pay with a crypto wallet, a bank or a pay app, open this split in your browser.",
  close: "Close",
}
