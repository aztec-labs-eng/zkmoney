export default {
  label: {
    main: { in: "To Savings", out: "From Savings" },
    savings: { in: "From Main Account", out: "To Main Account" },
  },
  route: {
    in: "Main Account → Savings",
    out: "Savings → Main Account",
  },
  subline: "{note} · {time}",
  unknownAmount: "—",
  credit: "+{amount}",
  debit: "-{amount}",
  open: "Open move details",
} as const
