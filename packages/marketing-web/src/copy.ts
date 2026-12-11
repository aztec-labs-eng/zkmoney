import pastUsers from "./pastUsers/pastUsers.copy"
import waitlist from "./waitlist/waitlist.copy"

export const copy = {
  meta: {
    title: "zk.money: private self-custodial wallet on Aztec",
    description:
      "zk.money is a private, self-custodial crypto wallet on the Aztec Network. Pay by username, get paid with a paylink and earn on savings, without making any of it public.",
    imageAlt: "zk.money, your money is your business",
  },
  skip: "Skip to content",
  home: "zk.money home",
  openWallet: "Open wallet",
  watchDemo: "Watch the demo",
  github: "Source on GitHub",
  newTab: " (opens in a new tab)",
  trustModel: "Trust model",
  nav: {
    menu: "Menu",
    label: "Site",
    demo: "Demo",
    features: "Features",
    privacy: "Privacy",
    how: "How it works",
    faq: "FAQ",
  },
  hero: {
    title: "Your money,",
    titleEnd: "private by default",
    pillsLabel: "At a glance",
    pills: {
      seed: "No seed phrase",
      gas: "Gas-free payments",
      custody: "Self-custodial",
      source: "Open source",
    },
  },
  vault: {
    switchLabel: "Whose view of the wallet",
    mine: "You see",
    public: "Everyone else sees",
    savings: "Savings",
    savingsBalance: "$2,928.60",
    main: "Main Account",
    mainBalance: "$1,359.15",
    rows: {
      ada: { initial: "A", who: "@ada", memo: "Dinner on Friday", amount: "−$24.00" },
      bo: { initial: "B", who: "@bo", memo: "Rent share", amount: "+$650.00" },
      river: { initial: "R", who: "@river", memo: "Concert tickets", amount: "−$86.40" },
    },
  },
  demo: {
    alt: "The zk.money Home screen in demo mode, beside the line “Everything you hold, in one place. Balance, requests and activity, without publishing any of it.”",
  },
  tags: {
    title: "Pay a tag, not an address",
    tag: "bob",
    ledeBefore: "Claim a tag like",
    ledeAfter:
      "and people can send money to your tag. Payments between zk.money tags stay private: no amounts, senders or recipients are public.",
    checks: {
      address: "Send crypto without sharing a wallet address: tags resolve to private accounts",
      memo: "Add a memo and a payments chat with every contact",
      request: "Request funds from a tag and get notified when they are paid",
    },
    card: {
      label: "Open zk.money wallet",
      title: "Choose your zk.money @tag",
      field: "Your tag",
      suffix: ".zk.money",
      hint: "Tag available",
    },
  },
  paylinks: {
    title: "Pay or get paid",
    titleEnd: "without sharing an address",
    lede: "Send a paylink to anyone, whether they’re on zk.money or not.",
    checks: {
      fresh: "Each request gets a fresh deposit address, so payments can’t be linked",
      qr: "A live QR code for paying in person",
      claim: "They can claim to zk.money or any Ethereum address",
    },
    card: {
      eyebrow: "Paylinks",
      title: "Pay or get paid",
      sub: "A link, a QR code or your @tag.",
      tag: "@river.zk.money",
      link: "wallet.zk.money/pay/river",
    },
  },
  savings: {
    title: "Earn on crypto privately",
    lede: "Move funds into your Savings account to earn a variable interest rate. You keep 100% of your interest.",
    checks: {
      lockup: "No lockup. Move funds back to Main Account whenever you like.",
      compound:
        "See your savings grow in real time. Interest is automatically added to your savings.",
      private: "Savings are private and non-custodial.",
    },
    card: {
      eyebrow: "Savings",
      title: "Earn on what you hold",
      sub: "Sit back and watch your savings grow. Savings compound automatically.",
      today: "Today",
      later: "Over time",
      earned: "Earned",
      deposited: "Deposited",
    },
  },
  privacy: {
    eyebrow: "Privacy",
    title: "Private by default",
    public: {
      title: "On a public chain",
      balance: "Your balance is public",
      amounts: "Every amount is public",
      payees: "Everyone you pay is public",
      history: "Your whole history, forever",
    },
    zk: {
      title: "On zk.money",
      balance: "Only you can read your balance",
      amounts: "Amounts stay private between you and the recipient",
      names: "No name reaches a chain",
      history: "Your history is encrypted, only your wallet can read it",
    },
  },
  passkeys: {
    eyebrow: "Passkeys",
    title: "Your key is you",
    lede: "Unlock your wallet with your face or fingerprint. Your face or finger is the key to send payments and it automatically syncs across your devices.",
    main: {
      title: "Passkeys instead of seed phrases",
      body: "Your passkey is your account. Worried about losing your account? Pick a passkey that syncs across devices automatically.",
      link: "About passkeys",
    },
    points: {
      providers:
        "Use your favorite password manager or a security key. Apple Passwords, Google Password Manager, 1Password and Proton Pass are supported, and so are YubiKey 5, Trezor and Ledger security keys, with more coming.",
      phishing: "No more spoofing attacks. Your passkey only works on zk.money.",
      noCopy: "zk.money never has access to your passkey by design.",
    },
  },
  how: {
    eyebrow: "How it works",
    title: "zk.money is a non-custodial wallet",
    aztec: {
      title: "Powered by the Aztec Network",
      body: "zk.money is a privacy wallet for Ethereum. Your funds are stored as private notes on Aztec. Payments use zero-knowledge proofs on your device, revealing only their validity to the chain.",
    },
    spend: {
      title: "Only you can spend",
      body: "Every payment is signed by your passkey. No zk.money server holds keys to your wallet, so no one other than you can move your funds.",
    },
    admin: {
      title: "Open source & immutable",
      body: "zk.money is open source software. The core Ethereum contracts are immutable, and anyone can run every core service, so the system keeps running without any centralized operator.",
    },
    docs: "How it works, in full",
  },
  faq: {
    eyebrow: "FAQs",
    title: "Questions, answered.",
    custody: {
      q: "Does zk.money hold my funds?",
      a: "No. No zk.money or Oxide service holds your signing key, and no service or operator in the zk.money system can move your funds without a signature from your device. An operator, such as an Oxide enclave, a relayer, or an Aztec node, can decline to take part in your transaction, but no operator can spend funds for you. You may also choose to run your own Oxide enclave, relayer and/or an Aztec node.",
    },
    visibility: {
      q: "Who can see my payments?",
      a: "zk.money is a private crypto wallet. A payment between two zk.money users is not public: no amount and no name reaches a chain. Deposits from Ethereum and withdrawals to Ethereum are public, like every Ethereum transaction. Your tag can be looked up, so treat it as public, but it reveals nothing about your balance or payments.",
    },
    lostPasskey: {
      q: "What if I lose my passkey?",
      a: "You lose the wallet. zk.money keeps no copy and there is no recovery. A passkey saved in Apple Passwords, Google Password Manager or 1Password syncs to your other devices, and that sync is your backup. A security key holds the only copy.",
    },
    start: {
      q: "Do I need crypto to get started?",
      a: "Yes, as little as $1. Start with a random tag and activate your account with $1, or buy the tag you want for $5 and that purchase activates it. Deposit DAI, USDC or USDT on Ethereum, with a small deposit fee. After that, payments inside zk.money pay no network fees.",
    },
    assets: {
      q: "Which assets can I use?",
      a: "Deposit DAI, USDC or USDT from Ethereum, and withdraw to any Ethereum address. Your balance is shown in dollars.",
    },
    limits: {
      q: "Are there limits or fees?",
      aBefore:
        "Every deposit, payment and withdrawal stays below $5,000 at launch, and you can hold as much as you like. Payments inside zk.money cost no gas. Deposits, withdrawals and your tag carry",
      link: "small flat fees",
      aAfter: ".",
    },
    where: {
      q: "Where can I use it?",
      aBefore: "The web wallet runs in your browser. The",
      link: "desktop app",
      aAfter: " runs the same wallet on your own computer.",
    },
    nonUser: {
      q: "Can I pay someone who does not have zk.money?",
      a: "Yes. Create a paylink and share it. The recipient can claim it into a new zk.money wallet or send it to any Ethereum address. The other way round works too: anyone can pay your request link from an ordinary Ethereum wallet.",
    },
    receive: {
      q: "How do I receive crypto privately?",
      a: "Share your tag, a QR code or a request link to receive crypto privately. Each request gets a fresh deposit address, so payments can’t be linked.",
    },
    openSource: {
      q: "Is it open source?",
      a: "Yes. The wallet, the contracts and the Oxide enclave are published, and anyone can run their own enclave or relayer.",
    },
  },
  closing: {
    title: "Your money is",
    accent: "your business",
    docs: "Read the docs",
  },
  footer: {
    tagline: "Built on the Aztec Network.",
    label: "Footer",
    product: "Product",
    wallet: "Web wallet",
    desktop: "Desktop app",
    learn: "Learn",
    getStarted: "Get started",
    docs: "Docs",
    privacy: "Privacy model",
    legal: "Legal",
    privacyPolicy: "Privacy policy",
    terms: "Terms",
  },
  film: {
    label: "The zk.money film",
    close: "Close",
  },
  pastUsers,
  waitlist,
} as const
