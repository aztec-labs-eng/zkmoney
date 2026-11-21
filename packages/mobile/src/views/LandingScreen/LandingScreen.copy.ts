import type { IconName } from "@obsidion/mobile-ds"

export const copy = {
  /** The landing's headline and lead, in the marketing voice. */
  title: "Money that moves privately",
  lead: "Pay, get paid and save onchain. Your balance and transactions are private by default.",
  /** What zk.money does, under the lead. */
  features: [
    { icon: "arrow-up-right-bold", title: "Pay a @tag", body: "Private by default" },
    { icon: "link", title: "Send a paylink", body: "Anyone with the link can claim the funds" },
    { icon: "qr-code", title: "Request funds", body: "Share a link or your QR code" },
  ] satisfies { icon: IconName; title: string; body: string }[],
  /** Over the remembered @tag, on the welcome card. */
  welcomeBack: "Welcome back",
  logIn: "Log in",
  /** The remembered account's sign-in. */
  logInAs: (tag: string) => `Log in as @${tag}`,
  /** Beside the remembered account's: any passkey, on this phone or another device. */
  anotherPasskey: "Use another passkey",
  /** Opens the web wallet, where an account is created until the app can. */
  create: "Create an account",
  /** The sign-in button while the passkey sheet is up. */
  waitingPasskey: "Waiting for your passkey…",
  terms: "TERMS AND CONDITIONS",
  privacy: "PRIVACY POLICY",
  /** The status line over the sign-in. */
  status: {
    booting: "Connecting to zk.money…",
    offline: "Can't reach the network. Trying again automatically.",
    retrying: "zk.money couldn't start. Trying again automatically.",
    closed: "You closed the passkey prompt.",
    broken: "The app can't run the wallet.",
  },
  /** The dialog once the passkey answered, until the page found the account. */
  checking: {
    title: "Checking your passkey",
    slow: "The network is slow to answer. Still trying.",
  },
  /** The dialog once the page found the account, until its first balance is read. */
  found: {
    title: "We found your account",
    where: "Opening on this phone",
    badge: "Found",
    steps: {
      clearing: "Clearing the last account from this phone",
      opening: "Opening your wallet",
      reading: "Reading your balance and activity",
    },
    longWait:
      "Your first sign-in on this phone reads your history from the network. This can take a few minutes. Keep zk.money open. It pauses when you switch apps.",
  },
  /** The cards that turn during a long first sync. */
  whileYouWait: "WHILE YOU WAIT",
  tips: [
    { title: "Pay a @tag", body: "Payments to a @tag are private by default." },
    { title: "Send a paylink", body: "A paylink holds funds that anyone with the link can claim." },
    { title: "Hide your balance", body: "Tap the eye beside your balance to hide it." },
  ],
  /** The passkey opens no wallet. Its words are passkey-web's refusal's. */
  noWallet: "No wallet for this passkey",
  /** Android had no zk.money passkey to offer. */
  noPasskey: {
    title: "No zk.money passkey on this phone",
    body: "Use a passkey saved on another device, or create an account.",
    otherDevice: "Use another device",
  },
  /** The sign-in got no answer from the network. */
  offline: {
    title: "Can't reach the network",
    body: "Check your connection and try again.",
  },
  failed: "Couldn't log in",
  tryAgain: "Try again",
  /** A build with no way to ask for a passkey. */
  unavailable: "This build can't ask for a passkey yet.",
  /** A development build that signs in with a test passkey's recorded answer. */
  testPasskey: "Development build: signs in with the test passkey.",
  /** After a sign-out whose delete failed. */
  dataStayed: "You're logged out, but the app couldn't remove the account's data from this phone.",
}
