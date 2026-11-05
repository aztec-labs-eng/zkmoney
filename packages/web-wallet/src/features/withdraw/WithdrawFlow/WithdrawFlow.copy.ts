export default {
  label: "Withdraw",
  title: "Withdraw",
  continue: "Continue",
  address: {
    label: "Paste the address",
    field: "Address",
    placeholder: "0x… or ENS name",
    paste: "Paste",
    clear: "Clear address",
    name: "Name this address",
    namePlaceholder: "Rainbow",
    ens: {
      resolving: "Looking up this name…",
      missing: "No address resolution found for this name.",
      invalid: "This isn't a valid ENS name.",
      error: "Couldn't look up this name. Try again, or paste the address.",
    },
    screening: {
      checking: "Checking address…",
      blocked: "This address can't receive withdrawals.",
      /** Screening or an address read did not answer. */
      unreachable:
        "Couldn't verify this address. Check your internet connection or try another address.",
      retry: "Retry",
    },
    historyChecking: "Checking address history…",
    etherscan: "Want to check address's onchain history?",
    openEtherscan: "Open Etherscan",
    or: "or",
    connect: "Connect your wallet",
    connectDetail: "Use MetaMask, Rainbow and more",
    connected: "Use your connected wallet",
    connectedDetail: "{wallet} · {address}",
    walletFallback: "Wallet",
  },
  etherfi: {
    title: "Withdraw to ether.fi",
    subtitle: "Funds land in your ether.fi Cash balance. {assets}.",
    steps: [
      "Open ether.fi Cash and go to Add funds, then Crypto, then Share address.",
      "Copy the Ethereum address it shows.",
      "Paste it below. Only USDC or USDT on Ethereum reach your Cash balance.",
    ],
    change: "Change",
    getAddress: "Get your ether.fi address",
    getAddressHint: "Opens ether.fi Cash in a new tab",
    field: "ether.fi Cash address",
    placeholder: "Paste the address from ether.fi",
    notAnAddress: "That isn't an Ethereum address.",
    save: "Save as my ether.fi address",
    checking: "Checking with ether.fi…",
    verdict: {
      confirmed: {
        title: "ether.fi Cash address confirmed",
        body: "ether.fi's deposit factory on Ethereum deployed this address.",
      },
      account: {
        title: "Confirm this ether.fi Cash address",
        body:
          "ether.fi created this Cash account, but it hasn't received funds on Ethereum " +
          "before. Check it matches the address in your ether.fi app before you continue.",
      },
      rejected: {
        title: "This isn't an ether.fi Cash address",
        body:
          "ether.fi has no record of it on Ethereum or Optimism. Funds sent here would not " +
          "reach a Cash balance. Copy the address from ether.fi's share-address page.",
      },
      unknown: {
        title: "Couldn't confirm this is an ether.fi address",
        body: "The check did not finish. Make sure the address came from ether.fi before you continue.",
      },
    },
  },
  /** One phrase per ring segment, joined into the privacy card's summary. */
  privacy: {
    activity: { clear: "no transactions", weak: "has transactions" },
    linked: { clear: "never used with zk.money", weak: "used with zk.money before" },
    identity: { clear: "no public name", weak: "has a public name" },
  },
  amount: {
    subtitle: "To {name}",
    who: "{name} · {address}",
    balanceLabel: "Private balance",
    handle: "{handle}.zk.money",
    amount: "Amount",
    quoteFailed: "Couldn't get a quote. Check the amount and try again.",
    noSwapStack: "Swaps aren't offered on this network. Withdraw DAI instead.",
    feeMoved:
      "The fee has changed and the amount no longer covers it. Go back and adjust the amount.",
    overspent: "Balance not enough",
    contract: {
      title: "This address is a contract",
      body: "ETH arrives as a plain transfer, which a contract can reject. Pick USDC or USDT, or a different address.",
    },
  },
  picker: {
    title: "Withdraw funds",
  },
  gas: {
    title: "Add gas?",
    subtitle: "Optional · to {name} on Ethereum",
    label: "ETH for gas",
    noEth: "No ETH on Ethereum",
    hasEth: "Has ETH on Ethereum",
    hasEthBody:
      "{name} already has ETH on Ethereum to pay gas when moving funds. You can add more if you'd like.",
    noEthBody:
      "{name} has no ETH on Ethereum to pay gas. Add a little so you can move funds from this account later.",
    other: "Add a little ETH so {name} can move the funds.",
    none: "None",
    chip: "${amount}",
    share: "≈ {gas} of ETH lands with {received} {coin}.",
    shareEth: "≈ {gas} more ETH lands with {received} {coin}.",
    noShare: "{received} {coin} lands without ETH for gas.",
    extraFee: "+{fee} fee",
    quoting: "Quoting the fee…",
    with: "Continue with {gas} of gas",
    without: "Continue without gas",
  },
  review: {
    send: "{amount} DAI",
    receive: "≈ {received} {coin}",
    gas: "≈ {gas} of ETH, included",
    fee: "Fee",
    bridgeFee: "Fee",
    feeBreakdown: {
      withdrawal: "Withdrawal fee",
      fast: "Speed-up fee",
      gas: "Gas top-up fee",
      bridge: "Bridging fee",
    },
    speedLabel: "Speed",
    standard: "Standard",
    fast: "Fast",
    speed: "{speed} · {eta}",
    network: "Ethereum",
    confirm: "Withdraw privately",
    connecting: "Connecting…",
  },
  status: {
    label: "Withdrawing",
    title: "Withdrawing to {chain}",
    body: "Leaving zk.money privately to {name}.",
    bridgeBody: "Leaving zk.money privately, then Ethereum → {chain} → {name}.",
    stage: {
      building: "Building the proof",
      signing: "Confirm with your passkey",
      proving: "Proving",
      submitting: "Sending the proof",
    },
    withdrawing: "Withdrawing · step 1 of 2",
    releasing: "Releasing to Ethereum · step 2 of 2",
    swapping: "Swapping · step 2 of 2",
    bridging: "Bridging · step 2 of 2",
    onItsWay: "On its way to {chain}",
    proofSent: "Proof sent",
    awaitingAztec: "Proof sent · awaiting Aztec confirmation",
    note: "You can close this; we'll notify you.",
  },
  done: {
    coin: "{received} {coin}",
    body: "Your funds left zk.money privately and reached {name} on {chain}.",
    bodyGas:
      "Your funds left zk.money privately and reached {name} on {chain}, with {gas} of ETH for gas.",
    arrived: "Arrived on {chain}",
    line: "{amount} DAI withdrawn · {received} {coin} received",
    lineGas: "{amount} DAI withdrawn · {received} {coin} + {gas} ETH received",
    note: "You can close this screen.",
  },
  failed: {
    withdrawTitle: "Withdrawal didn't complete",
    swapTitle: "Swap didn't complete",
    failed: "The transaction was not included. Your funds are still in your private balance.",
    bridge:
      "The withdrawal went through, but the bridge to {chain} didn't fill. Your funds are waiting on Ethereum.",
    swap: "The withdrawal went through, but the swap didn't run. Your funds are waiting on Ethereum.",
    failedLine: "The proof expired before it was included · no fee charged",
    bridgeLine:
      "The route expired before it filled · no bridge fee charged. Recover the funds from Activity.",
    swapLine: "Recover the funds from Activity.",
  },
} as const
