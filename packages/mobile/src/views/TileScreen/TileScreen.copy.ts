import { Platform } from "react-native"

const phone = Platform.OS === "ios" ? "iPhone" : "phone"

/** What the words under the tile say, by the page's `words`: a title over a line. */
const words = {
  starting: { line: "Starting zk.money" },
  offline: {
    title: "zk.money can't reach the network",
    line: "Check your internet connection. Trying again automatically.",
  },
  retrying: { title: "zk.money couldn't start", line: "Trying again automatically." },
  welcomeBack: { title: "Welcome back", line: `With the passkey on this ${phone}` },
  confirmed: { title: "Starting zk.money", line: "Passkey confirmed" },
  finding: { title: "Finding your account", line: "Passkey confirmed" },
  slowFinding: {
    title: "Finding your account",
    line: "The network is slow to answer. Still trying.",
  },
  clearing: { title: "Clearing the last account from this phone", line: "Passkey confirmed" },
  opening: { title: "Opening your wallet", line: "Passkey confirmed" },
  reading: { title: "Reading your balance and activity", line: "Wallet opened" },
  /** passkey-web's NoWalletForPasskeyError, whose own words take the line's place when it has them. */
  noWallet: { title: "No wallet for this passkey", line: "Try the passkey you signed up with." },
  noPasskey: {
    title: "No zk.money passkey on this phone",
    line: "Use a passkey saved on another device, or create an account.",
  },
  unreachable: {
    title: "zk.money can't reach the network",
    line: "Check your internet connection and try again.",
  },
  /** Its line is the failure's own words. */
  failed: { title: "Couldn't log in" },
  problem: { title: "The app can't run the wallet." },
} as const

export const copy = {
  /** A first run's landing. */
  title: "Money that moves privately",
  lead: "Pay, get paid and save onchain. Your balance and transactions are private by default.",
  words,
  logIn: "Log in",
  logInAs: (tag: string) => `Log in as @${tag}`,
  anotherPasskey: "Use another passkey",
  tryAgain: "Try again",
  otherDevice: "Use another device",
  create: "Create an account",
  notYou: (tag: string) => `Not @${tag}?`,
  waiting: "Waiting for your passkey…",
  closed: "You closed the passkey prompt.",
  offline: "Can't reach the network. Trying again automatically.",
  retrying: "zk.money couldn't start. Trying again automatically.",
  syncing: "Syncing your wallet",
  longWait:
    "Your first sign-in on this phone reads your history from the network. This can take a few minutes. Keep zk.money open. It pauses when you switch apps.",
  /** The sheet for someone who isn't the remembered account. */
  notYouLine: "This phone remembers the last account that logged in.",
  createLine: "Opens the web wallet, where you pick a @tag and save a passkey",
  forget: (tag: string) => `Forget @${tag} on this phone`,
  forgetLine: "Log in with any passkey next time",
  terms: "TERMS AND CONDITIONS",
  privacy: "PRIVACY POLICY",
  /** A build with no way to ask for a passkey. */
  unavailable: "This build can't ask for a passkey yet.",
  /** A development build that signs in with a test passkey's recorded answer. */
  testPasskey: "Development build: signs in with the test passkey.",
  /** After a sign-out whose delete failed. */
  dataStayed: "You're logged out, but the app couldn't remove the account's data from this phone.",
}
