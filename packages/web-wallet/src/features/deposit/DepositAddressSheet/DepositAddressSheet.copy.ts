export default {
  label: "Deposit address",
  close: "Close",
  walletLabel: "Or connect a wallet to fund",
  arrivalFew: "a few minutes",
  arrivalMinutes: "{minutes} minutes",
  title: {
    creating: "Creating your address...",
    ready: "Send {symbol} to this address",
    waiting: "Waiting for your {symbol}",
    spotted: "{amount} spotted",
  },
  subtitle: {
    creating: "Just a moment. You'll copy it into your exchange or wallet next.",
    ready:
      "Copy it into your exchange or wallet and send {symbol} on Ethereum. Then wait, we'll tell you when it lands.",
    waiting:
      "Send {symbol} on Ethereum to the address below. It shows up here as soon as the network sees it.",
    limit:
      "This deposit is over the {limit} limit, so it can't be credited as is. Recover it to an Ethereum address from Activity.",
    limitFallback: "deposit",
    capacity:
      "This deposit is over what the network can take right now. It's credited once capacity frees up, which can take longer than {arrival}.",
    arriving:
      "Your funds are on their way to your private balance and should arrive in about {arrival}.",
  },
  copied: "Address copied",
  copy: "Copy address",
  waitingForAddress: "Waiting for address...",
  network: "Network",
  address: "Address",
  status: "Status",
  awaiting: "Awaiting deposit",
  qr: "Deposit address QR code",
  chip: "Copied",
  spotted: {
    limit: "Over the limit",
    capacity: "Waiting for capacity",
    arriving: "Arriving in your balance",
    sent: "{amount} sent",
    recovery: " · recovery needed",
    arrivingAmount: " · {amount} arriving",
    when: " · {when}",
    whenCapacity: "once capacity frees up",
    whenFew: "a few min",
    whenMinutes: "~{minutes} min",
    swap: "Swapped to {token} at the market rate, less the fee.",
  },
  note: {
    limit:
      "Recovery sends the whole amount to an Ethereum address you choose. The deposit shows in Activity with a Recover button.",
    close: "You can close this screen. We'll notify you when the deposit arrives.",
  },
  openActivity: "Open Activity",
  balance: "Balance at this address: ${amount}",
  waiting: "Waiting...",
  copiedCta: "Address copied!",
  copyAgain: "Copy address again",
  limits: "Limits and fees",
  limitNow: "Up to {limit} right now",
} as const
