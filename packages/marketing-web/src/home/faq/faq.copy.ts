export const faq = {
  titleA: "Questions,",
  titleB: "answered.",
  custody: {
    q: "Can zk.money move my money?",
    a: "No. Only your device can approve a payment, so no one at zk.money can move your money.",
  },
  visibility: {
    q: "Who can see my payments?",
    a: "Only you and the person you pay. Inside zk.money, amounts, names and balances stay private, even from us. Adding money from Ethereum and withdrawing to it are public, like any Ethereum transaction. Your tag is public, but it shows nothing about your balance or payments.",
  },
  lostPasskey: {
    q: "What if I lose my passkey?",
    a: "Sign in with your backup passkey: either one opens your wallet. Keep the backup somewhere other than your first passkey, like another password manager or a security key. zk.money keeps no copy, so if you lose every passkey, no one can recover your wallet.",
  },
  start: {
    q: "Do I need crypto to get started?",
    a: "Yes, a little. Your first deposit activates your account: $1 with a random tag, or $5 to choose your own. It can be USDC, USDT or DAI on Ethereum.",
  },
  assets: {
    q: "Which coins can I use?",
    a: "Add DAI, USDC or USDT from Ethereum, or from other networks like Base and Arbitrum. Your balance is held in DAI and shown in dollars. Withdraw to Ethereum as DAI, USDC, USDT or ETH, or to another network as USDC or USDT.",
  },
  limits: {
    q: "Are there limits or fees?",
    aBefore:
      "At launch, each deposit, payment and withdrawal must stay under $5,000, and you can hold as much as you like. Payments inside zk.money are free. Adding money, withdrawing and choosing your own tag each have a",
    link: "small flat fee",
    aAfter: ".",
  },
  where: {
    q: "Where can I use it?",
    aBefore: "In your browser, or in the",
    link: "desktop app",
    aAfter: " for Mac, Windows and Linux. Both open the same wallet with the same passkey.",
  },
  nonUser: {
    q: "Can I pay someone without zk.money?",
    a: "Yes. Send them a paylink. They don’t need an account: they can claim the money to zk.money or to any Ethereum wallet.",
  },
  receive: {
    q: "How do I receive crypto privately?",
    a: "Share your tag, your QR code or a request link. Each request uses a new deposit address, so your payments aren’t tied to one public address.",
  },
  openSource: {
    q: "Is it open source?",
    a: "Yes. The wallet, its contracts and the Oxide enclave are published on GitHub, and anyone can run their own enclave or relayer.",
  },
} as const
