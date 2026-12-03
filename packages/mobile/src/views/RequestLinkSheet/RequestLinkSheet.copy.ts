/**
 * A request link's sheet. `{amount}` is dollars, `{tag}` a tag without its @, and `{note}` the
 * requester's note. The problems say what the web's pay page says of each, in the app's words.
 */
export const copy = {
  /** The head's title until the request is read. */
  title: "Request link",
  /** The head's title for a request link that asks for any amount. */
  anyAmount: "Any amount",
  to: "To @{tag}",
  /** The requester's note, on a tile under the head. VoiceOver reads it without the quotes. */
  note: "“{note}”",
  reading: "Checking the request link…",
  send: "Send",
  sendAmount: "Send {amount}",
  logIn: {
    body: "Log in as @{tag} to send this money from your wallet.",
    button: "Log in",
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
    retry: "Try again",
  },
  unreadable: {
    title: "Can't read this request link",
    body: "Check that you have the whole link, then open it again.",
  },
  /** Over each problem's words, which say why. */
  problem: "Can't use this request link",
  problems: {
    expired: "This request link has expired. Ask @{tag} for a new one.",
    wrongNetwork: "This request link is for a different network. Ask @{tag} for a new one.",
    wrongToken: "This request link asks for a token zk.money doesn't support.",
    legacyUnverifiable:
      "This request link was made on an earlier version of zk.money. Ask @{tag} for a new one.",
    unknownPayee: "No zk.money account has the @tag @{tag}.",
    notUpgraded: "@{tag} hasn't upgraded yet. You can send them money once they upgrade.",
    requesterMoved: "@{tag} moved to a new account. Ask them for a new request link.",
    requesterChanged: "@{tag} now belongs to a different account. Don't send money with this link.",
    requesterMismatch: "@{tag} no longer matches this request link. Ask them for a new one.",
  },
  close: "Close",
}
