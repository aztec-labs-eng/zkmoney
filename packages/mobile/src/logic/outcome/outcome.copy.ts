/**
 * A failed payment's outcome sheet, as Paper's "Money" table words it (Proposal 2): what didn't
 * happen, why when the app knows it, and where the money is. `{amount}` is dollars and `{name}`
 * whom a send was for.
 */
export const copy = {
  facts: {
    amount: "Amount",
    to: "To",
    message: "Message",
    started: "Started",
    status: "Status",
  },
  send: {
    title: "Not sent to {name}",
    tile: "Money not sent",
    failed: "This payment didn't go through. Your {amount} is still in your Wallet.",
    closed: "zk.money closed before this payment went out. Your {amount} is still in your Wallet.",
  },
  paylink: {
    title: "Paylink not created",
    tile: "Money not sent",
    failed: "The paylink wasn't created. Your {amount} is still in your Wallet.",
    closed:
      "zk.money closed before this paylink was created. Your {amount} is still in your Wallet.",
  },
  withdrawal: {
    title: "Not withdrawn",
    tile: "Money not withdrawn",
    failed: "This withdrawal didn't go through. Your {amount} is still in your Wallet.",
    closed:
      "zk.money closed before this withdrawal went out. Your {amount} is still in your Wallet.",
  },
  /** Where an investing asset's withdrawal left its money. `{amount}` is its units, as `0.02 ETH`. */
  investWithdrawal: {
    failed: "This withdrawal didn't go through. Your {amount} is still in Investments.",
    closed:
      "zk.money closed before this withdrawal went out. Your {amount} is still in Investments.",
  },
  /** A move between the wallet and Savings. */
  move: {
    title: { in: "Not moved to Savings", out: "Not moved to Wallet" },
    tile: "Money not moved",
    failed: {
      in: "This move didn't go through, so your {amount} is still in your Wallet.",
      out: "This move didn't go through, so your {amount} is still in Savings.",
    },
  },
}
