/**
 * A request link's sheet's own words, where the web's pay page says nothing that means the same.
 * The rest are the pay page's, in wallet-features' RequestLandingScreen.copy. `{amount}` is dollars,
 * and `{tag}` a tag without its @.
 */
export const copy = {
  reading: "Checking the request link…",
  send: "Send",
  sendAmount: "Send {amount}",
  logIn: {
    body: "Log in as @{tag} to send this money from your wallet.",
  },
  noAccount: {
    body: "Open this request link in your browser to send the money on zk.money.",
    /** Scanned or pasted: there is no link to hand to the browser. */
    noBrowser: "Log in to zk.money to send the money for this request link.",
    button: "Open in browser",
  },
  own: {
    title: "Your request link",
    body: "This is your own request link. Share it with the person you're asking.",
  },
  failed: {
    title: "Couldn't check this request link",
    body: "No money moved. Check your connection, then try again.",
  },
  /** Under the pay page's words for a link it can't read. */
  unreadable: "Check that you have the whole link, then open it again.",
  /** Over each problem's words, which say why. */
  problem: "Can't use this request link",
  /**
   * Where the pay page's words don't fit the app: its older link talks of the web, and its words for
   * a requester who hasn't upgraded sit in wallet-features' upgradeCopy, which imports core, so the
   * app's bundle can't take it.
   */
  problems: {
    legacyUnverifiable:
      "This request link was made on an earlier version of zk.money. Ask @{tag} for a new one.",
    notUpgraded: "@{tag} hasn't upgraded yet. You can send them money once they upgrade.",
  },
  close: "Close",
}
