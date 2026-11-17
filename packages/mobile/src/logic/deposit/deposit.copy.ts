/** The deposit screen's status words, as the web wallet's deposit address sheet says them. */
export const copy = {
  /** Why the account can't take a deposit yet, by its action verdict. */
  closed: {
    name: "Deposits need a @tag, and this passkey carries none.",
    home: "Your @tag is still being claimed. Your deposit address shows here once it lands.",
    upgrade: "This account needs an upgrade before it can take deposits.",
    holding: "Checking whether this account needs an upgrade…",
    other: "Deposits aren't open for this account right now.",
  },
  badge: {
    awaiting: "Awaiting deposit",
    arriving: "Arriving",
    capacity: "Waiting for capacity",
    limit: "Over the limit",
    arrived: "Arrived",
  },
  arrival: { few: "a few minutes", minutes: "about {minutes} minutes" },
  ready: {
    title: "Waiting for your deposit",
    line: "Send from any Ethereum wallet or exchange. It shows up here as soon as the network sees it.",
  },
  watch: {
    held: "Balance at this address: {amount}",
    reading: "checking…",
    checked: "checked {time}",
    failed: "couldn't check",
  },
  spotted: {
    title: "{amount} spotted",
    titleUnread: "Funds spotted",
    arriving: "≈ {amount} reaches your balance in {arrival}.",
    sent: "It reaches your balance in {arrival}.",
    capacity:
      "This deposit is over what the network can take right now. It's credited once capacity frees up, which can take longer than {arrival}.",
    limit:
      "This deposit is over what one deposit can carry, so it can't be credited as it is. The funds stay at the address, and this app can't recover them yet.",
    publishing: "Your address is still being published. The funds wait at it until then.",
  },
  arrived: {
    title: "{amount} arrived",
    titleUnread: "Deposit arrived",
    line: "It's in your private balance.",
  },
  capacity: {
    none: "No network capacity is available right now. A deposit sent to this address waits for capacity before it is processed. The funds stay at the address while they wait.",
    low: "Network capacity is low right now. A deposit over what it takes waits for capacity before it is processed.",
    unknown:
      "Network capacity for this address isn't confirmed. A deposit sent to it may wait for capacity before it is processed. The funds stay at the address while they wait.",
  },
  limits: {
    minimum: "Minimum deposit",
    now: "Limit right now",
    fee: "Fee",
    arrival: "Arrival time",
    checking: "Checking…",
    arrivalFew: "A few minutes",
    arrivalMinutes: "~{minutes} minutes",
  },
  swapped:
    "{coin} is swapped to {into} at the market rate, less the fee, on its way to your balance.",
}
