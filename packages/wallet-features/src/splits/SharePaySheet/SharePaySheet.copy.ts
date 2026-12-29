/**
 * A request's pay sheet, a split share or not: the bell, Requests and the chat open it for a
 * contact's request, and a request's or split's link opens it over Home for a signed-in payer.
 */
export default {
  /** The title: the requester's saved name, else their @tag. */
  payName: "Pay {name}",
  balance: "Balance: {amount}",
  /** In place of Pay while the balance is short of the share. */
  addMoney: "Add money",
  paid: "You paid {amount}",
  seen: "{name} will see your share of {note} as paid.",
  /** Proposed: a share with no note. */
  seenUntitled: "{name} will see your share as paid.",
  /** Proposed: a request that is no split share. */
  seenRequest: "{name} will see their request as paid.",
  /** Beside Done, an hour after the payer said they paid another way. Proposed. */
  remind: "Remind",
  /** Under the paid amount: the requester's way the payer said they paid by. */
  via: "Via {method}",
  /** A payment said to be made another way, which the requester confirms once it arrives. */
  confirmsOnArrival: "{name} will confirm it once the money arrives.",
} as const
