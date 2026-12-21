export default {
  label: "Deposit address",
  close: "Close",
  walletLabel: "Or connect a wallet to add money",
  arrivalFew: "a few minutes",
  arrivalMinutes: "{minutes} minutes",
  title: {
    creating: "Creating your address...",
    ready: "Send {symbol} to this address",
    waiting: "Waiting for your {symbol}",
  },
  subtitle: {
    creating: "Just a moment. You'll copy it into your exchange or wallet next.",
    ready:
      "Copy it into your exchange or wallet and send {symbol} on {chain}. Then wait, we'll tell you when it lands.",
    waiting:
      "Send {symbol} on {chain} to the address below. It shows up here as soon as the network sees it.",
  },
  copied: "Address copied",
  copy: "Copy address",
  waitingForAddress: "Waiting for address...",
  address: "Address",
  status: "Status",
  awaiting: "Awaiting deposit",
  qr: "Deposit address QR code",
  chip: "Copied",
  spotted: {
    title: "{amount} spotted",
    arriving: "≈ {amount} is on its way to your private balance.",
    sent: "{amount} is on its way to your private balance.",
    swapping:
      "It's being swapped to {token} at the market rate, less the fee, on its way to your private balance.",
    capacityChip: "Waiting for capacity",
    capacity:
      "This deposit is over what the network can take right now. It's credited once capacity frees up, which can take longer than {arrival}.",
    limit:
      "This deposit is over the {limit} limit, so it can't be credited as is. Recover it to an Ethereum address from Activity.",
    limitFallback: "deposit",
    limitNote:
      "Recovery sends the whole amount to an Ethereum address you choose. The deposit shows in Activity with a Recover button.",
  },
  openActivity: "Open Activity",
  balance: "Balance at this address: ${amount}",
  waiting: "Waiting...",
  copiedCta: "Address copied",
  copyAgain: "Copy address again",
  limits: "Limits and fees",
  limitNow: "Up to {limit} right now",
  // Proposed: what the sheet says of a verified address.
  /** A verified address's ceiling, which no shared capacity meters. */
  limitPerDeposit: "Up to {limit} per deposit",
  verified: {
    limitUntil: "Up to {limit} per deposit. This address takes deposits until {date}.",
    /** Once it stops taking deposits it is not funded, and the sheet offers the next one. */
    lapsed: "This address has stopped taking deposits. Don't send funds to it.",
    next: "Get a new address",
    /** Why the address is not here yet, by how far its preparation has got. */
    waiting: {
      authorizing: "Your verified address is being authorized. This can take a few minutes.",
      publishing: "Your verified address is being published. This can take a few minutes.",
    },
  },
} as const
