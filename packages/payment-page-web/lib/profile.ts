// Shape mirrors Revolut.Me's GET /api/web-profile/{username} response.
export interface WebProfile {
  firstName: string
  lastName: string
  country: string
  username: string
  baseCurrency: string
  mobilePaymentTypes: ("apple-pay" | "google-pay")[]
  paymentMethods: ("obsidion" | "card")[]
}

// Hardcoded until this is wired to the paylink backend.
const PROFILES: Record<string, WebProfile> = {
  zkmike: {
    firstName: "Michael",
    lastName: "E",
    country: "AU",
    username: "zkmike",
    baseCurrency: "USD",
    mobilePaymentTypes: ["apple-pay"],
    paymentMethods: ["obsidion", "card"],
  },
}

export function getProfile(username: string): WebProfile | undefined {
  return PROFILES[username.toLowerCase()]
}
