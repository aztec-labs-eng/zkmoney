export default {
  signNote:
    "You'll sign a message to prove the wallet is yours. It costs no network fee, sends nothing, and we can never move your money.",
  close: "Close",
  confirmed: {
    claimTag: "Claim @{tag} for free",
    choose: "Choose my tag",
  },
  claimed: {
    title: "This address has already been claimed",
    body: "Please try verifying using a different address.",
    retry: "Try another address",
  },
  blocked: {
    title: "This address can't be used",
    body: "We can't verify this wallet. Try a different address.",
    retry: "Try another address",
  },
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
} as const
