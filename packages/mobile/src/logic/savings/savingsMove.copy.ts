/**
 * Add to Savings and Move to Wallet, from Paper's S2 and S3 frames where they draw the words. The
 * rest is the web's move sheet in the Content System's words: "money" for "funds", "Network fee"
 * for "L1 fee". `{amount}` is dollars, `{vault}` a vault's name and `{rate}` its yearly rate.
 */
export const copy = {
  title: { in: "Add to Savings", out: "Move to Wallet" },
  /** Under the amount step's title: the vault the money goes into, or comes from. */
  earns: "Earns {rate} a year in {vault}",
  from: "From {vault}",
  /** Beyond the frames: a vault whose name neither the profile nor the page holds. */
  savings: "Savings",
  available: { in: "Available in Wallet: {amount}", out: "Available: {amount}" },
  max: "Max",
  /** Where the network fee comes from, over Review. */
  feeNote: {
    onTop: "The network fee is added on top. You'll see it before you confirm.",
    out: "The network fee comes off what lands in your Wallet.",
    /** Beyond the frames: MAX into Savings puts nothing on top. */
    inMax: "The network fee comes off what lands in Savings.",
  },
  review: "Review",
  reviewTitle: { in: "Add {amount} to Savings?", out: "Move {amount} to Wallet?" },
  into: "Into {vault} · {rate} a year",
  intoUnrated: "Into {vault}",
  rows: {
    amount: "Amount",
    fee: "Network fee",
    leaves: { in: "Leaves Wallet", out: "Leaves Savings" },
    lands: { in: "Lands in Savings", out: "Lands in Wallet" },
    arrives: "Arrives in",
  },
  /**
   * How long a move takes: the web's estimate while it hasn't read the time, which the app never
   * reads. The frames word it so, and the passkey's note and the move on its way say it again.
   */
  arrives: "About 40 min",
  /** The terms box on every move in. `{provider}` is who runs the vault. */
  terms: {
    spoken: "Accept zk.money's and {provider}'s terms",
    lead: "I've read and accept zk.money's ",
    ours: "Terms of Use",
    provider: ", and {provider}'s ",
    and: " and ",
    end: ".",
  },
  confirm: { in: "Add to Savings", out: "Move to Wallet" },
  /** Under the passkey's title while the move asks for it, and Wallet's notice while it runs. */
  what: { in: "Adding {amount} to Savings", out: "Moving {amount} to Wallet" },
  /** Under the passkey while it asks. */
  lands: {
    in: "Once you confirm, it lands in Savings in about 40 min.",
    out: "Once you confirm, it lands in Wallet in about 40 min.",
  },
  done: {
    title: { in: "On its way to Savings", out: "On its way to Wallet" },
    body: {
      in: "Your {amount} lands in Savings in about 40 min. Your Savings balance already counts it.",
      out: "Your {amount} lands in about 40 min. You can spend it once it's in your Wallet.",
    },
    left: { in: "Left Wallet", out: "Left Savings" },
    button: "Done",
  },
  /** Why a move can't go, one at a time: the amount step shows the first, as the web's sheet does. */
  problem: {
    noTerms: "Money can't move into this vault: its terms aren't available.",
    overVault: "That's more than this vault holds. Use Change to move from another vault.",
    overspent: {
      in: "That's more than your Wallet holds.",
      out: "That's more than Savings holds.",
    },
    feeOverspent: "Your Wallet doesn't cover this plus the network fee ({amount} in all).",
    limit: {
      public: "That's over zk.money's limit per move, fees included.",
      protocol: "That's over the network's maximum per move.",
      valuation: "This can't be checked against zk.money's limit per move, so it can't move.",
    },
    fee: "This amount doesn't cover the network fee ({fee}).",
    feeUnread: "The network fee can't be read right now. Check your connection and try again.",
    /** The page offers only a move out: Savings lists no vault a move in can go into. */
    closed: "Savings doesn't take new money right now.",
  },
  /** A move the page refused or that failed: each says whether money moved. */
  failure: {
    quoteChanged:
      "The network fee went up since your review. Nothing moved. Check the new fee, then confirm again.",
    exitOnly: "This vault no longer takes money. Nothing moved.",
    overspent: {
      in: "That's more than your Wallet holds now. Nothing moved.",
      out: "That's more than Savings holds now. Nothing moved.",
    },
    overLimit: "That's over zk.money's limit per move, fees included. Nothing moved.",
    overNetwork: "That's over the network's maximum per move. Nothing moved.",
    unvalued: "This can't be checked against zk.money's limit per move. Nothing moved.",
    failed: "The move didn't go through. Your money stays where it is.",
    /** The burn reached the network before the move failed, so the money may have moved. */
    reached: {
      title: "Your move may have gone through",
      body: "Check Activity before you try again.",
    },
    /** After words that don't say whether money moved, for a move that never reached the network. */
    nothingMoved: "Nothing moved.",
  },
}
