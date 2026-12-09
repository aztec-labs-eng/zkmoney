export default {
  // The note makes no unlinkability claim: during the offer the account service keeps the old
  // address with the account.
  signNote:
    "You'll sign a message to prove the wallet is yours, no gas, no transaction, and we can never move your funds.",
  close: "Close",
  confirmed: {
    title: "Welcome back",
    bodyTag: "This wallet had a zk.money account. @{tag} is free for you.",
    body: "This wallet had a zk.money account. Your own tag is free: pick the name people pay you at.",
    claimTag: "Claim @{tag} for free",
    choose: "Choose my tag",
    keepRandom: "Keep a random tag instead",
  },
  // A check that earned only a paylink: its tag waiver was spent before, or its tag is held already.
  linked: {
    title: "Welcome back",
    body: "Your $10 is ready to claim.",
  },
  claimed: {
    title: "This address has already been claimed",
    body: "Please try verifying using a different address.",
    retry: "Try another address",
  },
  // A screening policy refused the old wallet's address before it signed.
  blocked: {
    title: "This address can't be used",
    body: "We can't verify this wallet. Try a different address.",
    retry: "Try another address",
  },
  // The old wallet's address is screened before it signs.
  screening: {
    checking: "Checking address…",
    blocked: "This address can't be used here.",
    unreachable: "We couldn't verify this address. Check your connection.",
  },
  notFound: {
    title: "No zk.money account found",
    body: "This wallet never had a zk.money account. Try a wallet you deposited from or withdrew to back then, or continue with a random tag for free.",
  },
  checking: {
    title: "Checking your wallet",
    body: "Looking for a zk.money account for this wallet. This takes a few seconds.",
    button: "Checking…",
  },
  title: "Verify your old wallet",
  privacy:
    "You can verify with any wallet you deposited from or withdrew to. We keep that address with your zk.money account until the offer ends, so each wallet claims once, and then delete it.",
  lede: "Sign a message with an Ethereum wallet you deposited from or withdrew to on zk.money. You can choose your own tag for free.",
  // An account with its tag already earns only the paylink.
  ledeRegistered:
    "Sign a message with an Ethereum wallet you deposited from or withdrew to on zk.money to claim your $10.",
  connect: {
    use: "Use {address}",
    title: "Connect the wallet you used",
    connected: "Connected{with}",
    connectedWith: " with {name}",
    options: "Use WalletConnect, Rainbow, or MetaMask",
  },
  disconnect: "Disconnect",
  or: "or",
  signing: "Confirm in your wallet…",
  sign: "Sign to verify",
  pickInstead: "Don’t have it anymore? Pick a tag instead",
} as const
