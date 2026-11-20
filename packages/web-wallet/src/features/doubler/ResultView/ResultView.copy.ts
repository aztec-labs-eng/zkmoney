export default {
  title: "The coin landed",
  won: "You won",
  lost: "You lost",
  gain: "+{amount}",
  loss: "−{amount}",
  wonNote: "Landed {side}. {payout} is on its way to you.",
  lostNote: "Landed {side}. The pot doubled to {pot}.",
  share: "Share the link",
  sharePot: "Share the {amount} pot",
  playNew: "Play the new {amount} pot",
  flipAgain: "Flip again",
  // Proposed copy, pending review: a "pot" game, whose winner holds the pot until they withdraw it.
  potYours: "Landed {side}. The {pot} pot is yours.",
  potDoubled: "Landed {side}. Pot doubled to {pot}.",
  withdraw: "Withdraw {amount}",
  leaveIn: "Leave it in",
  leaveNote: "Anyone can challenge it. If they win, they take it.",
} as const
