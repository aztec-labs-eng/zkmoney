export default {
  label: "Network capacity",
  title: "Before you share this address",
  gotIt: "Got it!",
  points: {
    loss: {
      title: "Risk of loss",
      body: "Only send {symbol} on Ethereum. Sending anything else requires manual recovery.",
    },
    rotates: {
      title: "This address changes every time",
      body: "A new address is generated each time you open this screen. Don't save it for future use.",
    },
    singleUse: {
      title: "Keep it single use",
      body: "Sending to this address more than once reduces your privacy. Use it only one time.",
    },
  },
} as const
