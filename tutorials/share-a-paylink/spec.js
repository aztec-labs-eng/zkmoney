// "Share a paylink." — the story, the copy and the edit. Times are film seconds.
// Wallet clips reference capture beats from shots-<side>/beats.json:
// a ref is a number (capture seconds) or [beatId, offsetSeconds].
export default {
  title: "Send money with a paylink.",
  subtitle: "One link. No account number. No app download.",
  duration: 70.1,
  fps: 60,
  width: 1920,
  height: 1080,

  // Layout: "solo" keeps the recipient's phone right with copy on the left; "duo" parks
  // both phones at the edges with copy between them.
  layout: [
    { at: 0, mode: "intro" },
    { at: 2.2, mode: "solo" },
    { at: 10.4, mode: "duo" },
    { at: 58.4, mode: "none" },
  ],
  // Which phone the eye should be on. The other dims.
  focus: [
    { at: 0, recipient: 1, sender: 0 },
    { at: 11.2, recipient: 0, sender: 1 },
    { at: 29.4, recipient: 1, sender: 0 },
  ],

  chat: {
    contact: "Sam",
    status: "online",
    messages: [
      { at: 3.6, from: "recipient", text: "hey, can you send me the $100 for dinner and groceries?" },
      { at: 5.6, from: "recipient", text: "the weekend one — train tickets and all" },
      { at: 7.2, from: "sender", text: "on it", typing: 0.9 },
      { at: 8.9, from: "sender", text: "don't even need your account number", typing: 0.9 },
      { at: 29.8, from: "sender", card: true, typing: 0 },
      { at: 31.2, from: "recipient", text: "wait do i need zk.money for this?" },
      { at: 32.8, from: "sender", text: "nope. the link sets you up, no deposit needed", typing: 0.9 },
      { at: 57.5, from: "recipient", text: "got it!!" },
      { at: 58.2, from: "sender", text: "told you", typing: 0.8 },
    ],
    // The recipient taps the card, and the phone becomes the wallet.
    tapCard: 34.6,
    walletFrom: 34.8,
    walletUntil: 57.2,
  },

  // Rich paylink card in the chat. Matches what the wallet actually created.
  card: { amount: "$100.00", note: "Dinner and groceries for the weekend, including the train tickets home." },

  // Headline cards. align is fixed by layout mode; text is centered in duo.
  cards: [
    { at: 2.9, until: 10.4, kicker: "A PAYLINK", h1: ["One link.", "That's the send."], sub: "No account number needed." },
    { at: 10.9, until: 14.6, kicker: "SENDER'S PHONE", h1: ["Send →", "via paylink."], sub: "Straight from the wallet." },
    { at: 14.6, until: 19.0, kicker: "SENDER'S PHONE", h1: ["$100 and", "a note."], sub: "The note travels with the link." },
    { at: 19.0, until: 22.8, kicker: "SENDER'S PHONE", h1: ["Fee: free.", "Expiry: 30 days."], sub: "Recipient: no account needed." },
    { at: 22.8, until: 29.3, kicker: "SENDER'S PHONE", h1: ["One passkey.", "Copied."], sub: "Ready to share." },
    { at: 29.5, until: 34.6, kicker: "BACK IN THE CHAT", h1: ["Share the", "payment link."], sub: "Any chat. Any app." },
    { at: 35.5, until: 37.4, kicker: "RECIPIENT'S PHONE", h1: ["Two ways", "to claim."], sub: "A zk.money account, or an Ethereum wallet." },
    { at: 38.4, until: 43.0, kicker: "RECIPIENT'S PHONE", h1: ["No deposit", "needed."], sub: "The paylink opens your account." },
    { at: 43.6, until: 46.4, kicker: "RECIPIENT'S PHONE", h1: ["Accept into", "zk.money."], sub: "Private. No fee." },
    { at: 49.5, until: 52.1, kicker: "RECIPIENT'S PHONE", h1: ["+$100.", "Received."], sub: "Privately. No address shared." },
    { at: 52.4, until: 57.2, kicker: "OR TO ETHEREUM", h1: ["Withdraw to", "Ethereum."], sub: "Just paste an address — it lands in your wallet." },
  ],

  // Sender's wallet: clips play capture time [from, to] across [t0, t0 + dur].
  // from === to holds a frame.
  sender: {
    enter: 10.5,
    clips: [
      { t0: 11.3, from: ["home", -0.1], to: ["home", -0.1], dur: 1.2 },
      { t0: 12.5, from: ["home", -0.1], to: ["paylink-new", 0], dur: 2.2 },
      { t0: 14.7, from: ["paylink-new", 0], to: ["paylink-new", 0.75], dur: 1.2 },
      { t0: 15.9, from: ["paylink-new", 0.75], to: ["paylink-new", 1.65], dur: 1.0 },
      { t0: 16.9, from: ["paylink-form", -0.3], to: ["paylink-form", -0.3], dur: 1.1 },
      { t0: 18.0, from: ["paylink-form", -0.02], to: ["paylink-options", 0], dur: 1.5 },
      { t0: 19.5, from: ["paylink-options", 0], to: ["paylink-review", 0], dur: 1.4 },
      { t0: 20.9, from: ["paylink-review", 0], to: ["paylink-review", 0], dur: 1.6 },
      { t0: 22.5, from: ["paylink-review", 0], to: ["paylink-sign", 0], dur: 1.1 },
      { t0: 23.6, from: ["paylink-sign", 0], to: ["paylink-sign", 0], dur: 1.3 },
      { t0: 24.9, from: ["paylink-sign", 0], to: ["paylink-created", 0], dur: 1.4, badge: "SPED UP" },
      { t0: 26.3, from: ["paylink-created", 0], to: ["paylink-copied", 0], dur: 1.5 },
      { t0: 27.8, from: ["paylink-copied", 0.3], to: ["paylink-copied", 0.3], dur: 1.5 },
    ],
  },
  // The recipient's phone shows two takes back to back: the visitor capture first —
  // the link opened by someone with no account, through the signup the link pays for —
  // then the wallet capture for the claim itself (the prompt a finished signup surfaces).
  visitor: {
    clips: [
      { t0: 34.7, from: ["choice", 0], to: ["choice", 0], dur: 2.5 },
      // Tap "Receive to zk.money" → step 1, choose a tag.
      { t0: 37.2, from: ["choice", 0.05], to: ["tag", 0], dur: 0.8 },
      { t0: 38.0, from: ["tag", 0], to: ["tag-filled", -0.4], dur: 1.6 },
      // Claim tag → step 2: "Create account with passkey" with the split the link pays.
      { t0: 39.6, from: ["tag-filled", -0.4], to: ["create", 0.6], dur: 1.7 },
      { t0: 41.3, from: ["create", 0.6], to: ["create", 0.6], dur: 1.9 },
    ],
  },
  // The app's own order: Accept into zk.money is primary, the Ethereum wallet is the
  // alternative shown after the claim lands — "or she could have sent it to Ethereum".
  recipient: {
    clips: [
      { t0: 43.4, from: ["claim-prompt", -0.2], to: ["claim-prompt", -0.2], dur: 1.1 },
      { t0: 44.5, from: ["claim-prompt-back", 0], to: ["claiming", 0.4], dur: 1.2 },
      { t0: 45.7, from: ["claiming", 0.4], to: ["home", 0.3], dur: 2.4 },
      { t0: 48.1, from: ["home", 0.3], to: ["home-settled", -0.1], dur: 1.4 },
      { t0: 49.5, from: ["home-settled", -0.1], to: ["home-settled", -0.1], dur: 2.7 },
      // The "instead" tap lands on the prompt, then cut straight to the form — the
      // frames in between pass through Home's Receive sheet, which isn't this flow.
      { t0: 52.2, from: ["claim-prompt", -0.2], to: ["claim-prompt", 0.1], dur: 0.9 },
      { t0: 53.1, from: ["claim-l1-form", 0.05], to: ["claim-l1-form", 0.05], dur: 0.7 },
      { t0: 53.8, from: ["claim-l1-form", 0.1], to: ["claim-l1-filled", -0.2], dur: 1.7 },
      { t0: 55.5, from: ["claim-l1-filled", -0.2], to: ["claim-l1-review", -0.1], dur: 1.1 },
      { t0: 56.6, from: ["claim-l1-review", -0.1], to: ["claim-l1-review", -0.1], dur: 0.7 },
    ],
  },

  coins: { at: 1e9, seed: 7, count: 0 },

  chain: {
    at: 58.6,
    until: 64.0,
    h1: "On zk.money, the sender never sees",
    rows: [
      ["Their address", "••••••"],
      ["Their wallet", "••••••"],
      ["Their history", "••••••"],
    ],
    sub: "The link carries the funds. Nothing else.",
    fine: "Deposits to and withdrawals from Ethereum are public. See docs.zk.money/docs/privacy.",
  },

  outro: {
    at: 64.2,
    h1: "Send anyone a paylink.",
    sub: "Every paylink is an invite.",
    cta: "launch.zk.money",
  },

  poster: 47.0,
  disclosure: "PRODUCT DEMO · FICTIONAL FUNDS · SIMULATED OUTCOMES",
}
