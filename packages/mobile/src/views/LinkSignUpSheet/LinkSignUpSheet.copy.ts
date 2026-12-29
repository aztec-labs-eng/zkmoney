/** `{tag}` is a tag without its @. */
export const copy = {
  continue: "Continue",
  creating: "Creating your account…",
  tryAgain: "Try again",
  /** A sign-up from a paylink. */
  paylink: {
    /** The paylink, over the steps: `{amount}` is dollars, `{tag}` its sender's tag. */
    from: "{amount} from @{tag}",
    /** A paylink whose sender the page hasn't read. */
    amount: "{amount} paylink",
    /** The sender's note, on a tile. */
    note: "“{note}”",
    title: "Create your account",
    /** The paylink pays for the account, by its golden ticket or the tag's own price. */
    line: "Your paylink pays for it. No deposit needed.",
    /** The paylink pays nothing toward the account, and is claimed to it after. */
    claimAfter: "Then you can claim your paylink to it.",
    /** The tag step, when the paylink pays for any free @tag. `{tag}` is the typed tag. */
    tag: {
      label: "Your @tag",
      drawing: "Picking a @tag for you…",
      /** The field starts empty: the paylink's golden ticket pays for any free @tag. */
      ticket: "This paylink pays for any free @tag. Type the one you want.",
      /** No golden ticket applies: the paylink pays for the drawn @tag, or the one typed. */
      drawnPaid: "Your paylink pays for this @tag. Keep it or type your own.",
      /** The paylink pays nothing toward the account. */
      drawnOwn: "Keep this @tag or type your own.",
      /** No golden ticket applies, and the person typed a free @tag of their own. */
      chosen: "@{tag} is free. You pay for a chosen @tag with Add money once your account opens.",
      /** The paylink pays a typed @tag's price, which is a chosen name's. */
      chosenPaid: "@{tag} is free. Your paylink pays for it at the price of a chosen @tag.",
      empty: "Type the @tag you want.",
      checking: "Checking @{tag}…",
      available: "@{tag} is free.",
      taken: "@{tag} is taken.",
      blocked: "@{tag} can't be used.",
      invalid: "Use up to 31 letters, numbers, hyphens or underscores.",
      unknown: "Couldn't check @{tag}. Edit it to check again.",
    },
    proving: "Checking your paylink…",
  },
}
