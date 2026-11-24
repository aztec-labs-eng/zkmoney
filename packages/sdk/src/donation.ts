// `@obsidion/sdk/donation`: what a reader of donation links needs, and nothing that pulls an Aztec
// client, barretenberg or the wallet's contract artifacts.

export { DONATION_LOG_WINDOW, donationTotal } from "./oxide/withdrawal/donationTotal.js"
export type { DonationLink } from "./services/paylink/link/donationPayload.js"
export { lookUpDonation } from "./services/paylink/link/donationLookup.js"
export {
  decodeLinkFragment,
  encodeLinkFragment,
  LINK_SEED_BYTES,
  LinkKind,
} from "./services/paylink/link/linkFragment.js"
