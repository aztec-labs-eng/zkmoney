export default {
  title: "Paylink",
  /** The bell's line for the transaction that receives a link. */
  operation: "Paylink",
  label: "This paylink holds",
  malformed: "This link is incomplete. Check that you copied the full link.",
  unread: "We couldn't check this paylink.",
  tryAgain: "Try again",
  closed: {
    claimed: {
      title: "Paylink already received",
      caption: "Someone already received the money in this paylink.",
    },
    expired: {
      title: "Paylink expired",
      caption: "This paylink expired, so its money went back to the sender.",
    },
    empty: { title: "Paylink is empty", caption: "This paylink has no money in it yet." },
  },
  visitor: {
    caption:
      "Create an account to receive it. The paylink pays for your tag, and the rest goes to your balance.",
    create: "Create account",
    noTicket: "Log in to your account to receive it.",
  },
  account: {
    caption: "The money goes to your balance. It usually arrives in a few minutes.",
    receive: "Add to balance",
    started: "Your money is on its way. You can close this page.",
    goHome: "Go to Home",
  },
  haveAccount: "Already have an account?",
  logIn: "Log in",
} as const
