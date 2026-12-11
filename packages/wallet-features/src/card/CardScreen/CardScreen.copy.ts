// Proposed copy for the card screen. Each string is a proposal until product review.
export default {
  title: "Card",
  phase: {
    apply:
      "Get a zk.money card. Check that cards are available where you live, then verify your identity.",
    pending: "We received your application. The card issuer is reviewing it.",
    needsInformation: "The card issuer needs more information from you.",
    declined: "Your card application was not approved.",
    issue: "Your application is approved. Create your card.",
    delayed:
      "Your card is on its way. The card issuer is delayed, and your card appears here when it is ready.",
    vault: "Set up your card funds. This creates your private card vault and adds your card to it.",
    register: "Connect your card vault to the card service, so your card can approve purchases.",
    fund: "Add funds to your card from your zk.money balance.",
    ready: "Your card is ready.",
  },
  figures: {
    deposited: "Card funds",
    cardCredit: "Card credit (purchases only)",
    spendable: "Can spend now",
  },
  actions: {
    checkCountry: "Check availability",
    apply: "Apply",
    issue: "Create card",
    createVault: "Set up card funds",
    register: "Connect vault",
    fund: "Add funds",
    lock: "Lock card",
    unlock: "Unlock card",
    replace: "Replace card",
    withdraw: "Withdraw",
    showDetails: "Show card details",
  },
  lockNote:
    "A lock stops new purchases. Purchases made before the lock, refunds and some merchant charges still go through.",
  pendingTitle: "Pending",
  historyTitle: "Transactions",
  persist: "Keep my card connected after card service restarts",
  withdrawSome: "You can withdraw {amount} now. The rest backs open purchases or arrives soon.",
  unavailable: "The card is not available in this version of zk.money.",
  locked: "Unlock zk.money to see your card.",
  noAccount: "Finish creating your zk.money account to get a card.",
  owed: "Card purchases need {amount} more than your card funds paid. Add funds to use your card again.",
}
