/** The demo's words, and the name and link host it shows, which never reach a real account. */
export const copy = {
  /** The demo account's name: made up, and held by nobody on mainnet or staging. */
  tag: "demo-account",
  /** Settings' Network row. */
  network: "Demo",
  /**
   * Where demo links point: nowhere. `.invalid` never resolves (RFC 6761), and no wallet reads a
   * link on it, so a demo link can't be paid or claimed.
   */
  linkOrigin: "https://demo.invalid",
  /**
   * Links that read as someone else's, one for each kind of code the reader tells apart, to paste
   * into the search or the scanner.
   */
  samples: {
    pay: "https://demo.invalid/sample/pay/kai-rivers",
    payAmount: "https://demo.invalid/sample/pay/ada-lumen#amount=12",
    paylink: "https://demo.invalid/sample/paylink",
    request: "https://demo.invalid/sample/request",
    connect: "https://demo.invalid/sample/connect",
  },
  /** A sample receive's sender, which no name is held for, as the web wallet names one. */
  unknownSender: "Unknown sender",
  /** The sample contacts the user renamed, by @tag. */
  names: {
    "ada-lumen": "Ada",
    "francesca-montgomery": "Francesca Montgomery-Whitfield",
  } as Record<string, string>,
  /** A sample chat's words, as the web wallet's contact chat says them. */
  chat: {
    sent: "Sent",
    received: "Received",
    pending: "Pending",
    failed: "Failed",
    owesYou: "Owes you",
    youOwe: "You owe",
    youPaid: "You paid",
    declined: "Declined",
  },
  /** A sample row's words, as the web wallet's Activity says them. */
  row: {
    paylink: "Paylink",
    ethereum: "Ethereum",
    youAsked: "You asked",
    askedYou: "Asked you",
    sending: "Sending…",
    receiving: "Receiving…",
    inProgress: "In progress",
    failed: "Failed",
  },
  /** The notes the sample payments carry. */
  notes: {
    dinner: "Dinner at Lupa 🍝",
    lunch: "Lunch",
    rent: "Rent, December",
    coffee: "Coffee's on me",
    tickets: "Concert tickets",
    birthday: "Happy birthday!",
    books: "Book club",
    plants: "For the plants",
    flat: "Flat deposit",
    cab: "Split the cab",
  },
}
