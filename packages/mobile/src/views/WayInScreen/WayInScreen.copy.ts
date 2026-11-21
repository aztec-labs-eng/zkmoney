export const copy = {
  /** A first run's landing. */
  title: "Money that moves privately",
  lead: "Pay, get paid and save onchain. Your balance and transactions are private by default.",
  welcomeBack: "Welcome back",
  welcomeBackTag: (tag: string) => `Welcome back, @${tag}`,
  /** Over the steps of a sign-in whose account the page doesn't know yet. */
  signingIn: "Signing in",
  /** The line under who signs in, by `Lead`. */
  leads: {
    starting: "This takes a few seconds.",
    confirm: "Confirm with your passkey.",
    confirmWhileStarting: "Confirm with your passkey while zk.money starts.",
    offline: "Check your internet connection.",
    slow: "This is taking longer than usual.",
    almost: "Almost there. Your wallet opens on its own.",
  },
  /** Each step's label while it runs or waits, and once done. */
  steps: {
    start: { now: "Starting zk.money", done: "zk.money started" },
    passkey: { now: "Waiting for your passkey", done: "Passkey confirmed" },
    find: {
      now: "Finding your account",
      done: (tag: string | undefined) => (tag ? `Found @${tag}` : "Account found"),
    },
    clear: { now: "Clearing the last account from this phone", done: "Last account cleared" },
    open: { now: "Opening your wallet", done: "Wallet opened" },
    read: { now: "Reading your balance and activity", done: "Balance and activity read" },
  },
  /** A step's line, by its note. */
  notes: {
    offline: "Can't reach the network. Trying again automatically.",
    retrying: "Trying again automatically.",
    slow: "The network is slow to answer. Still trying.",
    longSync:
      "Your first sign-in on this phone reads your history from the network. This can take a few minutes.",
  },
  keepOpen: "Keep zk.money open. It pauses when you switch apps.",
  /** Over the ways in while the wallet's boot is held up, by its state. */
  bootPill: {
    offline: "Can't reach the network. Trying again.",
    retrying: "zk.money couldn't start. Trying again.",
  },
  /** The phone, as the option rows name it. */
  device: (ios: boolean) => (ios ? "iPhone" : "phone"),
  options: {
    remembered: (tag: string) => `Log in as @${tag}`,
    rememberedLine: (device: string) => `With the passkey on this ${device}`,
    another: "Use another passkey",
    anotherLine: (device: string) => `On this ${device} or another device`,
    logIn: "Log in",
    otherDevice: "Use another device",
    otherDeviceLine: "Scan a QR code with your other device",
    create: "Create an account",
    createLine: "Pick a @tag and save a passkey",
    /** Until the app can create an account, the web wallet does. */
    createHint: "Opens zk.money in your browser",
  },
  closedHint: "Closed the passkey prompt?",
  tryAgain: "Try again",
  notices: {
    /** passkey-web's NoWalletForPasskeyError, whose own words are the line. */
    noWallet: "No wallet for this passkey",
    noWalletBody: "Try the passkey you signed up with.",
    noPasskey: (device: string) => `No zk.money passkey on this ${device}`,
    noPasskeyBody: "Use a passkey saved on another device, or create an account.",
    offline: "zk.money can't reach the network",
    offlineBody: "Check your internet connection and try again.",
    failed: "Couldn't log in",
    /** After a sign-out whose delete failed. */
    dataStayed: "You're logged out",
    dataStayedBody: "The app couldn't remove the account's data from this phone.",
  },
  terms: "TERMS AND CONDITIONS",
  privacy: "PRIVACY POLICY",
  /** A build with no way to ask for a passkey. */
  unavailable: "This build can't ask for a passkey yet.",
  /** A development build that signs in with a test passkey's recorded answer. */
  testPasskey: "Development build: signs in with the test passkey.",
}
