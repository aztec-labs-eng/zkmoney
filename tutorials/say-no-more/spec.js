// "Say no more." — the story, the copy and the edit. Times are film seconds.
// Wallet clips reference capture beats from shots-<side>/beats.json:
// a ref is a number (capture seconds) or [beatId, offsetSeconds].
export default {
  title: "Say no more.",
  subtitle: "A paylink story.",
  duration: 58,
  fps: 60,
  width: 1920,
  height: 1080,

  // Layout: "solo" keeps the kid's phone right with copy on the left; "duo" parks
  // both phones at the edges with copy between them.
  layout: [
    { at: 0, mode: "intro" },
    { at: 2.9, mode: "solo" },
    { at: 13.6, mode: "duo" },
    { at: 46.6, mode: "none" },
  ],
  // Which phone the eye should be on. The other dims.
  focus: [
    { at: 0, kid: 1, mom: 0 },
    { at: 14.0, kid: 0, mom: 1 },
    { at: 30.4, kid: 1, mom: 0 },
  ],

  chat: {
    contact: "Mom",
    status: "online",
    messages: [
      { at: 3.6, from: "kid", text: "coming home this weekend 🚂" },
      { at: 5.5, from: "mom", text: "yay!! do you need anything?", typing: 1.0 },
      { at: 6.7, from: "kid", text: "define anything" },
      { at: 7.8, from: "kid", text: "i have $4.12 and half a granola bar" },
      { at: 9.8, from: "mom", text: "say no more", typing: 1.0 },
      { at: 11.0, from: "mom", text: "do i need your account number?" },
      { at: 12.2, from: "kid", text: "nope. just send me a paylink 🔗" },
      { at: 13.3, from: "mom", text: "on it" },
      { at: 30.6, from: "mom", card: true, typing: 0 },
      { at: 31.8, from: "kid", text: "MOM 😭" },
      { at: 32.8, from: "kid", text: "wait do i need to sign up for something" },
      { at: 33.9, from: "mom", text: "just tap it", typing: 0.7 },
      { at: 43.2, from: "kid", text: "got it!! love you 🎉" },
      { at: 44.4, from: "mom", text: "text me when you're on the train 🚂", typing: 0.8 },
      { at: 45.5, from: "kid", text: "❤️" },
    ],
    // The kid taps the card, and the phone becomes the wallet.
    tapCard: 34.6,
    walletFrom: 34.8,
    walletUntil: 42.7,
  },

  // Rich paylink card in the chat. Matches what the wallet actually created.
  card: { amount: "$100.00", note: "Dinner and groceries for the weekend, including the train tickets home." },

  // Headline cards. align is fixed by layout mode; text is centered in duo.
  cards: [
    { at: 3.2, until: 11.7, kicker: "A PAYLINK STORY", h1: ["Coming home.", "Slightly broke."], sub: "Saturday, 4:12 PM" },
    { at: 11.7, until: 13.6, kicker: "A PAYLINK STORY", h1: ["No account number.", "No bank app."], sub: "Just a link." },
    { at: 14.2, until: 17.8, kicker: "MOM’S PHONE", h1: ["Send →", "via paylink."], sub: "Straight from Home." },
    { at: 17.8, until: 20.7, kicker: "MOM’S PHONE", h1: ["$100", "and a note."], sub: "Type it like a text." },
    { at: 20.7, until: 25.1, kicker: "MOM’S PHONE", h1: ["Fee: free.", "Recipient: anyone."], sub: "No account needed." },
    { at: 25.1, until: 30.3, kicker: "MOM’S PHONE", h1: ["Create.", "Copy. Done."], sub: "One passkey tap." },
    { at: 30.5, until: 34.7, kicker: "BACK IN THE CHAT", h1: ["Paste it", "in the chat."], sub: "Any chat. Any app." },
    { at: 34.9, until: 38.8, kicker: "YOUR PHONE", h1: ["Tap.", "Accept."], sub: "That’s the whole tutorial." },
    { at: 38.8, until: 42.8, kicker: "YOUR PHONE", h1: ["+$100.", "Received."], sub: "Dinner, groceries, the train home." },
    { at: 43.0, until: 46.5, kicker: "SAY NO MORE", h1: ["That’s it.", "That’s the feature."], sub: "Funds, from anyone, to anyone." },
  ],

  // Mom's wallet: clips play capture time [from, to] across [t0, t0 + dur].
  // from === to holds a frame. keys: false mutes keystroke ticks for the clip.
  mom: {
    enter: 13.7,
    clips: [
      { t0: 14.0, from: ["home", -0.1], to: ["home", -0.1], dur: 1.3 },
      { t0: 15.3, from: ["home", -0.1], to: ["paylink-new", 0], dur: 2.6 },
      { t0: 17.9, from: ["paylink-new", 0], to: ["paylink-new", 0.75], dur: 1.0 },
      { t0: 18.9, from: ["paylink-new", 0.75], to: ["paylink-new", 1.65], dur: 0.9 },
      { t0: 19.8, from: ["paylink-form", -0.3], to: ["paylink-form", -0.3], dur: 0.9 },
      { t0: 20.7, from: ["paylink-form", -0.02], to: ["paylink-options", 0], dur: 1.4 },
      { t0: 22.1, from: ["paylink-options", 0], to: ["paylink-review", 0], dur: 1.3 },
      { t0: 23.4, from: ["paylink-review", 0], to: ["paylink-review", 0], dur: 1.8 },
      { t0: 25.2, from: ["paylink-review", 0], to: ["paylink-sign", 0], dur: 1.2 },
      { t0: 26.4, from: ["paylink-sign", 0], to: ["paylink-created", 0], dur: 1.5, badge: "SPED UP" },
      { t0: 27.9, from: ["paylink-created", 0], to: ["paylink-copied", 0], dur: 1.3 },
      { t0: 29.2, from: ["paylink-copied", 0.3], to: ["paylink-copied", 0.3], dur: 1.2 },
    ],
  },
  kid: {
    clips: [
      { t0: 34.8, from: ["claim-prompt", -0.2], to: ["claim-prompt", -0.2], dur: 1.8 },
      { t0: 36.6, from: ["claim-prompt", -0.2], to: ["claiming", 0.3], dur: 1.0 },
      { t0: 37.6, from: ["claiming", 0.3], to: ["home", 0.2], dur: 1.3, badge: "SPED UP" },
      { t0: 38.9, from: ["home", 0.2], to: ["home", 2.5], dur: 1.4 },
      { t0: 40.3, from: ["home", 4.0], to: ["home", 4.0], dur: 2.4 },
    ],
  },

  coins: { at: 39.3, seed: 11, count: 16 },

  chain: {
    at: 47.0,
    until: 52.0,
    h1: "Meanwhile, on the public chain…",
    rows: [
      ["Amount", "••••••"],
      ["Note", "••••••"],
      ["Recipient", "••••••"],
    ],
    sub: "Payments inside zk.money stay between you and your recipient.",
    fine: "Deposits to and withdrawals from Ethereum are public. See docs.zk.money/docs/privacy.",
  },

  outro: {
    at: 52.0,
    h1: "Say no more.",
    sub: "Send funds to anyone. All they need is the link.",
    cta: "launch.zk.money",
    ctaLabel: "Claim a tag",
  },

  poster: 23.9,
  disclosure: "PRODUCT DEMO · FICTIONAL FUNDS · SIMULATED OUTCOMES",
}
