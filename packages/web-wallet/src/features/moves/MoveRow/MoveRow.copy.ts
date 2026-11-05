export default {
  /** The row on the product's own list. */
  label: { in: "From Main Account", out: "To Main Account" },
  /** Proposed: the position's name where the escrow row names the route. */
  subline: "{name} · {time}",
  /** Proposed: a held position the profile does not list has no name of its own. */
  unnamed: "Other position",
  unknownAmount: "—",
  credit: "+{amount}",
  debit: "-{amount}",
  open: "Open move details",
} as const
