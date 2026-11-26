export default {
  odds: "Pay {stake}. Win {payout}.",
  play: "Play {amount}",
  endsIn: "Ends in {time}",
  expired: "This pot expired",
  // Proposed copy, pending review.
  empty: "No open pot: the treasury is empty",
  emptyNote: "A new pot opens once the game's owner funds it.",
  yourFlip: "Your flip lands in {time}",
  otherFlip: "A flip lands in {time}",
  landing: "A flip is landing",
  busy: "Flip in progress",
  revealedWon: "Landed {side}. They won the pot.",
  revealedYouWon: "Landed {side}. You won the pot.",
  revealedLost: "Landed {side}. The pot doubles to {pot}.",
  open: "›",
  // Proposed copy, pending review: a "pot" game, whose winner holds the pot until they withdraw it.
  heldByYou: "Held by you",
  heldByPlayer: "Held by a player",
  heldByHouse: "Held by the house",
  withdraw: "Withdraw {amount}",
  withdrawWait: "Withdraw once the flip lands",
  withdrawn: "{amount} is in your balance",
  // Proposed copy, pending review.
  share: "Share this game",
  // Proposed copy, pending review.
  overCap:
    "Play is off: a win on this pot would pay out more than the {cap} the token moves in one transfer, so it couldn't be paid.",
} as const
