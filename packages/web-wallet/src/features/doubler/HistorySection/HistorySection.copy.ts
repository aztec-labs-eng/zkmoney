// Proposed copy, pending review: the game's past flips under the pot.
export default {
  title: "Past flips",
  flip: "Flip #{n}",
  flipMine: "Flip #{n} · You",
  won: "Won",
  lost: "Lost",
  wonLine: "{side} · {stake} staked · paid {payout}",
  lostLine: "{side} · {stake} staked · pot doubled to {pot}",
  // A "pot" game pays no one out: its winner holds the doubled pot.
  wonPotLine: "{side} · {stake} staked · won · pot {pot}",
  showMore: "Show {count} more",
} as const
