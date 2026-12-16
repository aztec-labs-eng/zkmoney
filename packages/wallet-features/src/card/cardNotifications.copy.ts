/** The bell's words for each card event the Card System reports. Proposed: the kinds are the service's. */
const events: Readonly<Record<string, { title: string; description: string }>> = {
  "purchase.declined": {
    title: "Card purchase declined",
    description: "{merchant}: {reason}",
  },
  "purchase.settled": {
    title: "Card purchase settled",
    description: "{merchant} · {amount}",
  },
  "refund": {
    title: "Card refund",
    description: "{merchant} returned {amount} to your vault.",
  },
  "card.locked": {
    title: "Card locked",
    description: "New purchases on the card ending {last4} are declined.",
  },
  "card.unlocked": {
    title: "Card unlocked",
    description: "The card ending {last4} can spend again.",
  },
  "card.closed": {
    title: "Card closed",
    description: "The provider closed the card ending {last4}. Replace it to keep spending.",
  },
  "fraud.reported": {
    title: "Card locked after your report",
    description: "The card ending {last4} is locked. Replace it to keep spending.",
  },
  "deposit.available": {
    title: "Funds available on your card",
    description: "{amount} is ready to spend.",
  },
  "shortfall": {
    title: "Your card vault owes a purchase",
    description: "Add funds to repay {amount}.",
  },
  "application.approved": {
    title: "Card application approved",
    description: "Finish setting up your card.",
  },
  "application.declined": {
    title: "Card application not approved",
    description: "Open the card tab for details.",
  },
  "default": {
    title: "Card update",
    description: "Open your card to see what changed.",
  },
}

export default { events } as const
