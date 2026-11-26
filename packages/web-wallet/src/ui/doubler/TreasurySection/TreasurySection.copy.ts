// Proposed copy, pending review.
export default {
  title: "Your game's treasury",
  treasury: "Treasury",
  pot: "Live pot",
  withdraw: "Withdraw",
  sheetTitle: "Withdraw treasury",
  amount: "Amount",
  note: "It goes to your balance. The live pot stays in the game.",
  overTreasury: "More than the treasury",
  // Proposed copy, pending review.
  overCap: "At most {cap} at a time. Withdraw the rest after.",
  withdrawFor: "Withdraw {amount}",
  summary: "{amount} from your game",
  // Proposed copy, pending review: closing an idle pot.
  close: "Close this pot",
  settle: "Settle the last flip",
  settleNote:
    "The last flip lost, and only the next bet would settle it. Settle it to start the pot's 48-hour clock.",
  settleSummary: "Last flip in your game",
  expire: "Move the {pot} pot into the treasury",
  expireWait: "If nobody plays, the {pot} pot can move into the treasury in {time}.",
  expireSummary: "Pot into your game's treasury",
} as const
