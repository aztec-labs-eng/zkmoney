import { copy as amountForm } from "../AmountForm/AmountForm.copy"
import { copy as pay } from "../PaySheet/PaySheet.copy"

/**
 * Proposed. `{symbol}` is a token's symbol, `{wallet}` the connected wallet's name, `{amount}` and
 * `{fee}` figures, `{minutes}` whole minutes.
 */
export const copy = {
  amount: {
    title: "How much {symbol}?",
    youSend: "You send",
    balance: "Balance {amount}",
    max: pay.max,
    youGet: "You get ≈ {amount}",
    feeLine: "Deposit fee {fee} · About {minutes} min",
    review: "Review",
  },
  check: {
    number: amountForm.amountProblem.number,
    places: amountForm.amountProblem.places,
    below: "The least you can add is {amount}",
    over: "Not enough in your wallet",
    overLimit: "The most you can add at once is {amount}",
  },
  review: {
    title: "Add {amount} {symbol}",
    lead: "Check the details, then confirm in your wallet.",
    from: "From",
    to: "To",
    youSend: "You send",
    fee: "Deposit fee",
    arrivesIn: "Arrives in",
    minutes: "About {minutes} min",
    youGet: "You get",
    confirm: "Confirm in wallet",
  },
  confirming: {
    title: "Confirm in {wallet}",
    lead: "We sent the request to your wallet. Approve it there to add {amount} {symbol}.",
    waiting: "Waiting for your wallet…",
  },
}
