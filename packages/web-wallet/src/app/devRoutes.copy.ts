export default {
  title: {
    deposit: "Deposit mocks",
    withdraw: "Withdraw mocks",
    pay: "Pay mocks",
    home: "Home mocks",
    onboarding: "Sign-up mocks",
  },
  hint: {
    deposit: "Add ?network=base|arbitrum|optimism|ethereum or ?coin=USDT to any link.",
    withdraw: "",
    pay: "A $25 request. Add ?tag=, ?network=base|arbitrum|optimism or ?coin=USDT to a bridge link.",
    home: "Home over a pending registration for @demo.",
  },
  onboardingHint:
    "Open with ?demo=onboarding for links that move in-app. The draft reloads the page, and its Add backup needs VITE_BACKUP_PASSKEY_SIGNUP=true.",
  notSeeded: "Open this page in demo mode (?demo=fresh) to see the mock.",
} as const
