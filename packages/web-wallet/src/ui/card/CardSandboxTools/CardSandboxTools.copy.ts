export default {
  title: "Sandbox tools",
  note: "Test shortcuts of the local sandbox. They act as zkPassport, the card provider and a merchant.",
  skipZkPassport: "Skip zkPassport",
  approve: "Approve as the provider",
  confirm: "Read Rain's decision",
  decline: "Decline as the provider",
  purchase: "Purchase, in dollars",
  authorize: "Authorize a purchase",
  settle: "Settle {amount}",
  refund: "Refund {amount}",
  decided: "The provider answered: {status}",
  confirmed:
    "Rain decided from the applicant's last name: {status}. This button only reads the decision.",
  simulatorNote:
    "Test shortcuts of the dev tier. The card provider is Rain's sandbox: the provider simulator asks it for a purchase, a settlement or a refund, as a merchant would. zkPassport is a fixed test proof.",
  loginNote:
    "The provider simulator asks for its user and password. This page keeps them in memory until it reloads.",
  user: "Simulator user",
  password: "Simulator password",
  login: "Use these credentials",
  simulated: "{amount}: {outcome}",
  badAmount: "Give an amount in dollars, such as 25 or 12.50.",
  // DEMO HACK, only for the December 10 2026 demo.
  attachNote:
    "Rain's sandbox can't issue cards right now. This takes an old test card of the sandbox and attaches it to your approved application.",
  attach: "Attach a test card",
  attached: "Attached test card •••• {last4}",
} as const
