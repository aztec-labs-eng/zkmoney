/** The app waitlist page (/waitlist/). `copy.ts` serves it to the page's `{{waitlist.*}}`. */
export default {
  title: "Join the zk.money app waitlist",
  description:
    "The zk.money app for iPhone and Android is almost here. Join the waitlist and get an early invite.",
  home: "zk.money home",
  back: "Back to zk.money",
  backShort: "Back",
  badge: "Early access",
  titleStart: "The zk.money app",
  titleEnd: "is almost here.",
  lede: "Send, receive and save from your phone, private by default. Invites go out in small batches, so join the waitlist to get yours early.",
  form: {
    label: "Email",
    placeholder: "you@example.com",
    join: "Join waitlist",
    joining: "Joining…",
    note: "We only use your email to send your invite.",
    noScript: "Turn on JavaScript to join the waitlist.",
    trap: "Leave this empty",
    invalid: "Enter a full email address, like you@example.com.",
    failed: "We couldn’t add you to the waitlist. Try again in a minute.",
  },
  joined: {
    title: "You’re on the list.",
    body: "We’ll email you when your invite is ready.",
  },
  points: {
    eyebrow: "What’s new",
    title: "Built for your phone",
    lede: "Private payments from zk.money, rebuilt for iPhone and Android.",
    soon: "Coming soon",
    faster: {
      title: "Faster private payments",
      body: "Your phone makes each payment private faster, so you spend less time waiting.",
    },
    devices: {
      title: "Runs on everyday phones",
      body: "zk.money works on older and lower-cost phones too, not only the latest ones.",
    },
    easier: {
      title: "Easier to use",
      body: "Unlock with Face ID or your fingerprint, see every account at a glance and send to a @tag in a few taps.",
    },
    custody: {
      title: "More custody options",
      body: "More ways to hold and secure your money, so you can pick the setup that fits you.",
    },
    limits: {
      title: "Higher limits",
      body: "Room for larger payments as per-payment limits go up.",
    },
    notifications: {
      title: "Push notifications",
      body: "Get notified about every payment, even with the app closed.",
    },
  },
  closing: {
    title: "Be first in line.",
    lede: "Invites go out in small batches. Join now to get yours early.",
  },
  footer: {
    label: "Legal",
    privacyPolicy: "Privacy policy",
    terms: "Terms",
  },
  phones: {
    notifications: {
      caption: "Know when money moves",
      alt: "The Notifications screen: Moving to Savings, Withdrawal complete and Paylink claimed.",
    },
    accounts: {
      caption: "Every account at a glance",
      alt: "The Accounts screen: a total value of $17,226.95 across Wallet and Savings.",
    },
    receive: {
      caption: "Receive with a QR code or a paylink",
      alt: "The Receive screen: a QR code to scan and a button to copy the paylink.",
    },
  },
} as const
