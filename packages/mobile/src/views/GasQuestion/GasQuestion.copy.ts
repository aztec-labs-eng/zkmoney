/** Proposed. The question after a withdrawal's amount, for an address with no ETH. */
export const copy = {
  title: "Add ETH for gas?",
  /** `{coin}` is the coin that lands, such as USDC. */
  body: "This address has no ETH. Without some, the {coin} can't be moved from it.",
  /** Names the amounts to TalkBack. */
  amounts: "ETH for gas",
  none: "None",
  /** In place of the amounts, when none fits beside the withdrawal. */
  noRoom: "This amount leaves no room for ETH. To add some, go back and enter a lower amount.",
}
